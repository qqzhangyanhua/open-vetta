import type {
	CodingAgentQuestionFunctionRequest,
	CodingAgentQuestionResult,
	CodingAgentSandboxAuthorizationDecision,
	CodingAgentSandboxAuthorizationFunctionRequest,
} from "@vetta/coding-agent/function-extensions";
import type { RuntimeHost } from "@vetta/runtime-core";
import { ipcMain, type WebContents } from "electron";
import type { DesktopMcpElicitationRequest, DesktopMcpElicitationResponse } from "../../shared/mcp-interaction.js";
import { getDesktopMcpElicitationBroker } from "../conversations/mcp-elicitation-broker.js";
import { PendingInteractions } from "../conversations/pending-interactions.js";
import { getDesktopPlanReviewBroker } from "../conversations/plan-review-broker.js";
import { RendererInteractionRequests, sendToRenderer } from "../conversations/renderer-interaction-requests.js";
import { getDesktopSandboxAuthorizationBroker } from "../conversations/sandbox-authorization-broker.js";
import {
	SessionWaitingPresentation,
	type SessionWaitingPresentationDeps,
} from "../conversations/session-waiting-presentation.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import { notify } from "../notifications/index.js";
import { broadcastToAllWindows } from "./session-broadcast.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { assertNonEmptyString, normalizeMcpElicitationResponse, normalizeQuestionResult } from "./session-guards.js";

/**
 * 所有窗口共享的「这条会话在等用户」账本（模块级，跨 `registerSessionIpc` 调用存活）。
 * 账本本身只管记账，广播在下面这个包装里统一发。
 */
const pendingInteractions = new PendingInteractions();

/**
 * `sessionPath` 上某个交互请求开始/结束等待，并把最新计数广播给所有窗口。
 * 广播字段沿用 `hasPendingQuestion`，兼容既有订阅。
 */
function setPendingInteraction(sessionPath: string, requestId: string, pending: boolean): void {
	const changed = pending
		? pendingInteractions.begin(sessionPath, requestId)
		: pendingInteractions.end(sessionPath, requestId);
	if (!changed) return;
	const count = pendingInteractions.countOf(sessionPath);
	broadcastToAllWindows(CHANNELS.PENDING_QUESTION_CHANGED, { sessionPath, hasPendingQuestion: count > 0, count });
}

/** 当前仍在等用户处理的会话快照；增量事件在窗口重载期间会丢，靠它收敛。 */
function listPendingInteractions(): { sessionPath: string; count: number }[] {
	return pendingInteractions.list();
}

export interface SessionInteractionsIpcContext {
	readonly webContents: WebContents;
	readonly getRuntime: () => RuntimeHost;
	readonly sessionCwdMap: ReadonlyMap<string, string>;
	readonly petPresentationController: SessionWaitingPresentationDeps["pet"];
}

/** 本窗口接上的待处理交互：提问、计划审批、MCP 询问、沙箱授权。 */
export interface SessionInteractionsIpc {
	/** 按提问、计划审批、MCP 询问、沙箱授权的顺序取消还在等渲染端应答的请求。 */
	readonly cancelAll: () => void;
	/** 从各 broker 摘掉本窗口登记的 handler 与监听。 */
	readonly unregister: () => void;
}

export function registerSessionInteractionsIpc({
	webContents,
	getRuntime,
	sessionCwdMap,
	petPresentationController,
}: SessionInteractionsIpcContext): SessionInteractionsIpc {
	const questionBroker = getDesktopUserQuestionBroker();
	const mcpElicitationBroker = getDesktopMcpElicitationBroker();
	const sandboxAuthorizationBroker = getDesktopSandboxAuthorizationBroker();

	// 提问、计划审批、MCP 询问、沙箱授权都会让会话停下来等用户，共用同一套等待呈现：桌宠进入等待、
	// 侧栏待办标记，以及「有问题待确认」系统提醒（点击跳转该 session；前台看着该 session 时自动抑制）。
	const waiting = new SessionWaitingPresentation({
		pet: petPresentationController,
		getSessionPath: (sessionId) => getRuntime().getSessionPath(sessionId),
		getSessionCwd: (sessionId) => sessionCwdMap.get(sessionId),
		setPending: setPendingInteraction,
		notifyPending: (sessionPath, cwd) => {
			void notify({ type: "agent-question-pending", sessionPath, cwd });
		},
	});

	// ask_user_question 后端：把请求送到渲染端「问答面板」，阻塞等用户提交/取消；中断、窗口销毁一律视为取消。
	const questions = new RendererInteractionRequests<CodingAgentQuestionFunctionRequest, CodingAgentQuestionResult>({
		target: webContents,
		channel: CHANNELS.QUESTION_REQUEST,
		cancelled: { cancelled: true, answers: [] },
		onPresented: (request) => waiting.begin("question", request),
		onSettled: (request) => waiting.end("question", request),
	});
	// 提问用户面板不再是用户开关：问答 handler 恒注入（能力始终在）。是否向 agent 暴露
	// ask_user_question 改由该工具的 scope_use（仅 conversation/project 场景）决定。
	const unregisterInteractiveQuestionHandler = questionBroker.setInteractiveHandler(questions.request);
	const unregisterQuestionResolved = questionBroker.onQuestionResolved((event) => {
		sendToRenderer(webContents, CHANNELS.QUESTION_RESOLVED, event);
	});

	// exit_plan_mode 后端：审批的挂起与应答由 broker 拥有，这里只把它接到本窗口。
	// 计划等待审批与「有问题待回答」对用户是同一件事——会话在等你，复用同一个待办标记与通知。
	const planReviewBroker = getDesktopPlanReviewBroker();
	const unregisterPlanReviewPresenter = planReviewBroker.setPresenter({
		present: (request) => {
			if (!sendToRenderer(webContents, CHANNELS.PLAN_REVIEW_REQUEST, request)) {
				planReviewBroker.respond(request.requestId, undefined);
				return;
			}
			waiting.begin("plan-review", request);
		},
		resolved: (event) => {
			waiting.end("plan-review", event);
			sendToRenderer(webContents, CHANNELS.PLAN_REVIEW_RESOLVED, event);
		},
	});

	const mcpElicitations = new RendererInteractionRequests<DesktopMcpElicitationRequest, DesktopMcpElicitationResponse>(
		{
			target: webContents,
			channel: CHANNELS.MCP_ELICITATION_REQUEST,
			cancelled: { action: "cancel" },
			onPresented: (request) => waiting.begin("mcp-elicitation", request),
			onSettled: (request) => waiting.end("mcp-elicitation", request),
		},
	);
	const unregisterMcpElicitationHandler = mcpElicitationBroker.setInteractiveHandler(mcpElicitations.request);
	const unregisterMcpElicitationResolved = mcpElicitationBroker.onResolved((event) => {
		sendToRenderer(webContents, CHANNELS.MCP_ELICITATION_RESOLVED, event);
	});

	const sandboxGrants = new RendererInteractionRequests<
		CodingAgentSandboxAuthorizationFunctionRequest,
		CodingAgentSandboxAuthorizationDecision
	>({
		target: webContents,
		channel: CHANNELS.SANDBOX_GRANT_REQUEST,
		cancelled: "deny",
		onPresented: (request) => waiting.begin("sandbox", request),
		onSettled: (request) => {
			waiting.end("sandbox", request);
			sendToRenderer(webContents, CHANNELS.SANDBOX_GRANT_RESOLVED, {
				requestId: request.requestId,
				sessionId: request.sessionId,
			});
		},
	});
	const unregisterSandboxAuthorizationHandler = sandboxAuthorizationBroker.setInteractiveHandler(
		sandboxGrants.request,
	);

	ipcMain.handle(CHANNELS.QUESTION_LIST_PENDING, () => questionBroker.listPendingQuestions());
	ipcMain.handle(CHANNELS.MCP_ELICITATION_LIST_PENDING, () => mcpElicitationBroker.listPending());
	// 侧栏「这条会话在等你」的集合快照：事件只带增量，窗口重载后靠它收敛。
	ipcMain.handle(CHANNELS.PENDING_QUESTION_LIST, () => listPendingInteractions());

	ipcMain.handle(CHANNELS.QUESTION_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		questions.respond(requestId, normalizeQuestionResult(result));
	});

	ipcMain.handle(CHANNELS.PLAN_REVIEW_LIST_PENDING, () => planReviewBroker.listPending());
	ipcMain.handle(CHANNELS.PLAN_REVIEW_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		planReviewBroker.respond(requestId, result);
	});

	ipcMain.handle(CHANNELS.MCP_ELICITATION_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		mcpElicitations.respond(requestId, normalizeMcpElicitationResponse(result));
	});

	ipcMain.handle(CHANNELS.SANDBOX_GRANT_LIST_PENDING, () => sandboxGrants.listRequests());
	ipcMain.handle(CHANNELS.SANDBOX_GRANT_RESPONSE, (_event, requestId: unknown, decision: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		const value: CodingAgentSandboxAuthorizationDecision =
			decision === "allow_once" || decision === "allow_session" ? decision : "deny";
		sandboxGrants.respond(requestId, value);
	});

	return {
		cancelAll: () => {
			questions.cancelAll();
			planReviewBroker.cancelAll();
			mcpElicitations.cancelAll();
			sandboxGrants.cancelAll();
		},
		unregister: () => {
			unregisterInteractiveQuestionHandler();
			unregisterPlanReviewPresenter();
			unregisterQuestionResolved();
			unregisterMcpElicitationHandler();
			unregisterMcpElicitationResolved();
			unregisterSandboxAuthorizationHandler();
		},
	};
}
