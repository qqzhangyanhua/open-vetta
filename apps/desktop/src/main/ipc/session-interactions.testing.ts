/**
 * session.ts 四类待处理交互（提问、计划审批、MCP 询问、沙箱授权）的测试宿主。
 *
 * 导入即生效：先在 import 边界截断 session.ts 的依赖，再加载它。Electron、runtime、通知与桌宠给最小假实现；
 * 只在交互流程不经过的 handler 里用到的模块换成空壳，不加载 runtime、插件与配置读写的真实模块图，
 * 也碰不到真实状态目录。四个 broker 与待办账本保持真实。
 */
import type {
	CodingAgentPlanReviewRequest,
	CodingAgentQuestionFunctionRequest,
	CodingAgentSandboxAuthorizationFunctionRequest,
} from "@vetta/coding-agent/function-extensions";
import type { WebContents } from "electron";
import { vi } from "vitest";
import { getDesktopMcpElicitationBroker } from "../conversations/mcp-elicitation-broker.js";
import { registerSessionIpc } from "./session.js";

const state = vi.hoisted(() => {
	const sessionPaths = new Map<string, string>();
	const noop = (): undefined => undefined;
	return {
		SESSION_ID: "sess-1",
		SESSION_PATH: "/sessions/sess-1.jsonl",
		CWD: "/work/project",
		noop,
		handlers: new Map<string, (...args: unknown[]) => unknown>(),
		log: [] as Array<readonly [string, unknown]>,
		pet: [] as string[],
		windows: [] as Array<{ isDestroyed(): boolean; webContents: unknown }>,
		sessionPaths,
		runtime: {
			getSessionPath: (sessionId: string) => sessionPaths.get(sessionId),
			onRunningChanged: () => noop,
			subscribe: () => noop,
		},
	};
});

vi.mock("electron", () => ({
	BrowserWindow: { getAllWindows: () => state.windows },
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));
vi.mock("../runtime.js", () => ({ getSharedRuntime: () => state.runtime, peekSharedRuntime: () => state.runtime }));
vi.mock("../notifications/index.js", () => ({
	notify: async (notification: unknown) => {
		state.log.push(["notify", notification]);
	},
}));
// 桌宠控制器的合同：同一等待键开始过才会结束，dispose 后不再有等待；呈现节流由它自己的测试覆盖。
vi.mock("../pet/pet-session-presentation-controller.js", () => ({
	PetSessionPresentationController: class {
		private readonly waiting = new Set<string>();
		beginWaiting(sessionId: string, key: string): void {
			this.waiting.add(`${sessionId} ${key}`);
			state.pet.push(`begin ${sessionId} ${key}`);
		}
		endWaiting(sessionId: string, key: string): void {
			if (this.waiting.delete(`${sessionId} ${key}`)) state.pet.push(`end ${sessionId} ${key}`);
		}
		dispose(): void {
			this.waiting.clear();
			state.pet.push("dispose");
		}
	},
}));
vi.mock("../pet-window.js", () => ({ sendPetCommandToWindow: state.noop }));
vi.mock("../conversations/desktop-conversation-service.js", () => ({
	getDesktopConversationService: () => ({
		createSession: async () => ({ sessionId: state.SESSION_ID, sessionPath: state.SESSION_PATH, cwd: state.CWD }),
	}),
}));
vi.mock("../logger.js", () => ({
	getAppLogger: () => ({ debug: state.noop, info: state.noop, warn: state.noop, error: state.noop }),
}));
vi.mock("../plugins/plugin-runtime-service.js", () => ({
	getDesktopCodingAgentPluginRuntimeSource: () => ({
		setToolInvoker: state.noop,
		setContinuationInvoker: state.noop,
		setSystemPromptInvoker: state.noop,
	}),
}));
vi.mock("../plugins/coding-agent-hook-invocation.js", () => ({ setDesktopPluginHookInvoker: state.noop }));
vi.mock("../mcp/mcp-task-runtime.js", () => ({
	getDesktopMcpTaskCoordinator: () => ({}),
	getDesktopMcpTaskRegistry: () => ({ onChanged: () => state.noop }),
}));
vi.mock("../mcp/mcp-app-runtime.js", () => ({ getDesktopMcpAppRegistry: () => ({}) }));
vi.mock("../swarm/swarm-activity.js", () => ({
	getBusySessionPaths: () => [],
	getDesktopSwarmActivity: () => ({ onChanged: () => state.noop }),
}));
vi.mock("./session-swarm.js", () => ({ registerSessionSwarmIpc: () => state.noop }));
vi.mock("@vetta/coding-agent/profile", () => ({}));
vi.mock("@vetta/coding-agent/session-extensions", () => ({}));
vi.mock("@vetta/runtime-core/session-extensions", () => ({}));
vi.mock("@vetta/runtime-desktop", () => ({}));
vi.mock("@vetta/runtime-mcp", () => ({}));
vi.mock("../agent-modes/index.js", () => ({}));
vi.mock("../agent-runtime/stop-session-work.js", () => ({}));
vi.mock("../app-monitor/app-monitor-service.js", () => ({}));
vi.mock("../config/desktop-config-store.js", () => ({}));
vi.mock("../conversations/desktop-goal-controller.js", () => ({}));
vi.mock("../conversations/desktop-session-commands.js", () => ({}));
vi.mock("../conversations/desktop-session-search.js", () => ({}));
vi.mock("../conversations/externalize-images-for-ipc.js", () => ({}));
vi.mock("../conversations/prompt-request-schema.js", () => ({}));
vi.mock("../conversations/session-history-viewer.js", () => ({}));
vi.mock("../conversations/session-paths.js", () => ({}));
vi.mock("../conversations/session-query-service.js", () => ({}));
vi.mock("../conversations/slim-session-event-for-ipc.js", () => ({}));
vi.mock("../debug-writer.js", () => ({}));
vi.mock("../external-sessions/desktop-external-session-continue-from-host.js", () => ({}));
vi.mock("../message-annotations/host.js", () => ({}));
vi.mock("../plugins/plugin-catalog.js", () => ({}));
vi.mock("../plugins/plugin-runtime-config-builder.js", () => ({}));
vi.mock("../plugins/system-prompt-operations.js", () => ({}));
vi.mock("../sandbox/capability.js", () => ({}));
vi.mock("../scheduler/session-deletion.js", () => ({}));
vi.mock("./fs.js", () => ({}));
vi.mock("./settings.js", () => ({}));

export const { SESSION_ID, SESSION_PATH, CWD } = state;

/** 主窗口收到的消息与系统提醒（按主进程发出的先后）、桌宠窗口上的等待，以及 runtime 认得的会话文件。 */
export const host = { log: state.log, pet: state.pet, sessionPaths: state.sessionPaths };

export const CHANNEL = {
	pendingChanged: "vetta:session:pending-question-changed",
	pendingList: "vetta:session:pending-question-list",
	questionRequest: "vetta:session:question-request",
	questionResolved: "vetta:session:question-resolved",
	questionResponse: "vetta:session:question-response",
	questionListPending: "vetta:session:question-list-pending",
	planRequest: "vetta:session:plan-review-request",
	planResolved: "vetta:session:plan-review-resolved",
	planResponse: "vetta:session:plan-review-response",
	planListPending: "vetta:session:plan-review-list-pending",
	elicitationRequest: "vetta:session:mcp-elicitation-request",
	elicitationResolved: "vetta:session:mcp-elicitation-resolved",
	elicitationResponse: "vetta:session:mcp-elicitation-response",
	elicitationListPending: "vetta:session:mcp-elicitation-list-pending",
	sandboxRequest: "vetta:session:sandbox-grant-request",
	sandboxResolved: "vetta:session:sandbox-grant-resolved",
	sandboxResponse: "vetta:session:sandbox-grant-response",
	sandboxListPending: "vetta:session:sandbox-grant-list-pending",
} as const;

export const CANCELLED_QUESTION = { cancelled: true, answers: [] };

type Listener = () => void;

/** 主窗口的 webContents：只保留交互流程用到的面。 */
export class FakeRendererContents {
	destroyed = false;
	/** 这些 channel 的 send 会抛错，模拟 render-process-gone 到重载之间的窗口。 */
	readonly failingChannels = new Set<string>();
	private readonly listeners = new Map<string, Listener[]>();

	isDestroyed(): boolean {
		return this.destroyed;
	}

	send(channel: string, payload: unknown): void {
		if (this.failingChannels.has(channel)) {
			throw new Error("Render frame was disposed before WebFrameMain could be accessed");
		}
		state.log.push([channel, payload]);
	}

	on(event: string, listener: Listener): this {
		this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
		return this;
	}

	removeListener(event: string, listener: Listener): this {
		this.listeners.set(
			event,
			(this.listeners.get(event) ?? []).filter((candidate) => candidate !== listener),
		);
		return this;
	}

	emit(event: string): void {
		for (const listener of this.listeners.get(event) ?? []) listener();
	}
}

export interface InteractiveSession {
	readonly contents: FakeRendererContents;
	invoke(channel: string, ...args: unknown[]): Promise<unknown>;
	/** 可重复调用；只拆一次。 */
	teardown(): void;
}

/** 注册 session IPC，经 CREATE 建一个带 cwd 的交互式会话（待答提醒要用 cwd），返回前清空记录。 */
export async function openInteractiveSession(): Promise<InteractiveSession> {
	state.handlers.clear();
	state.sessionPaths.clear();
	state.sessionPaths.set(SESSION_ID, SESSION_PATH);
	const contents = new FakeRendererContents();
	state.windows.splice(0, state.windows.length, { isDestroyed: () => false, webContents: contents });
	const handle = registerSessionIpc(contents as unknown as WebContents);
	const invoke = async (channel: string, ...args: unknown[]): Promise<unknown> => {
		const handler = state.handlers.get(channel);
		if (!handler) throw new Error(`${channel} is not registered`);
		return await handler({ sender: contents }, ...args);
	};
	await invoke("vetta:session:create", { cwd: CWD }, "conversation");
	state.log.length = 0;
	state.pet.length = 0;
	let tornDown = false;
	return {
		contents,
		invoke,
		teardown: () => {
			if (tornDown) return;
			tornDown = true;
			handle.teardown();
		},
	};
}

export function pendingChanged(count: number, sessionPath = SESSION_PATH): readonly [string, unknown] {
	return [CHANNEL.pendingChanged, { sessionPath, hasPendingQuestion: count > 0, count }];
}

export const pendingNotice: readonly [string, unknown] = [
	"notify",
	{ type: "agent-question-pending", sessionPath: SESSION_PATH, cwd: CWD },
];

export function resolvedEvent(requestId: string): { requestId: string; sessionId: string } {
	return { requestId, sessionId: SESSION_ID };
}

export function question(requestId: string, sessionId = SESSION_ID): CodingAgentQuestionFunctionRequest {
	return {
		requestId,
		sessionId,
		questions: [{ question: "Deploy now?", header: "Deploy", options: [{ label: "Yes", description: "Ship it" }] }],
	};
}

export function planReview(requestId: string): CodingAgentPlanReviewRequest {
	return { requestId, sessionId: SESSION_ID, plan: "1. Ship it" };
}

export function sandboxGrant(requestId: string): CodingAgentSandboxAuthorizationFunctionRequest {
	return {
		requestId,
		sessionId: SESSION_ID,
		title: "Sandbox",
		message: "Write outside the project",
		toolName: "write",
		capability: "file.write",
		target: "../notes.txt",
		resolvedTarget: "/work/notes.txt",
		sensitive: false,
	};
}

/** 以 URL 模式发起一次 MCP 询问；requestId 由 broker 生成，用 pendingElicitationId 取回。 */
export function elicit(signal?: AbortSignal) {
	return getDesktopMcpElicitationBroker().handle(
		{ mode: "url", message: "Sign in to Docs", url: "https://docs.example.com/login" },
		{ serverName: "docs", method: "elicitation/create", round: 1, sessionId: SESSION_ID, signal },
	);
}

export function pendingElicitationId(): string {
	const [request] = getDesktopMcpElicitationBroker().listPending();
	if (!request) throw new Error("no pending elicitation");
	return request.requestId;
}
