/**
 * session.ts 四类待处理交互（提问、计划审批、MCP 询问、沙箱授权）、四类插件调用（工具、hook、
 * continuation、system prompt）与窗口广播的测试宿主。
 *
 * 导入即生效：先在 import 边界截断 session.ts 的依赖，再加载它。Electron、runtime、通知与桌宠给最小假实现；
 * 只在这些流程不经过的 handler 里用到的模块换成空壳，不加载 runtime、插件与配置读写的真实模块图，
 * 也碰不到真实状态目录。四个 broker、待办账本、插件运行时 Source、hook 调用入口、插件 handler 调用规则、
 * system prompt 规范化与工作模式注册表保持真实；插件目录换成由用例设置的插件列表与 handler 拒绝原因，
 * 配置写入只记在内存里。runtime 记下还挂着的事件订阅，只读查看器记下还开着的文件，覆盖登记与清理路径。
 */
import type {
	CodingAgentPlanReviewRequest,
	CodingAgentQuestionFunctionRequest,
	CodingAgentSandboxAuthorizationFunctionRequest,
} from "@vetta/coding-agent/function-extensions";
import type { WebContents } from "electron";
import { vi } from "vitest";
import { getDesktopMcpElicitationBroker } from "../conversations/mcp-elicitation-broker.js";
import { getDesktopCodingAgentPluginRuntimeSource } from "../plugins/plugin-runtime-service.js";
import { registerSessionIpc } from "./session.js";

const state = vi.hoisted(() => {
	const sessionPaths = new Map<string, string>();
	const runningListeners = new Set<RunningListener>();
	const subscriptions = new Set<RuntimeSubscription>();
	const disposedSessions: string[] = [];
	const noop = (): undefined => undefined;
	/** 在 runtime 上挂一条会话事件订阅；返回的退订函数把它摘掉。 */
	const subscribe = (method: string, sessionId: string, listener: SessionListener): (() => void) => {
		const subscription = { label: `${method} ${sessionId}`, sessionId, listener };
		subscriptions.add(subscription);
		return () => {
			subscriptions.delete(subscription);
		};
	};
	return {
		SESSION_ID: "sess-1",
		SESSION_PATH: "/sessions/sess-1.jsonl",
		CWD: "/work/project",
		noop,
		handlers: new Map<string, (...args: unknown[]) => unknown>(),
		log: [] as Array<readonly [string, unknown]>,
		pet: [] as string[],
		configWrites: [] as Array<Record<string, unknown>>,
		windows: [] as Array<{ isDestroyed(): boolean; webContents: unknown }>,
		sessionPaths,
		runningListeners,
		mcpTaskListeners: new Set<(event: unknown) => void>(),
		subscriptions,
		viewers: new Set<{ readonly path: string }>(),
		disposedSessions,
		monitoringStopped: [] as string[],
		debug: { mode: false, writes: [] as DebugWrite[] },
		runtime: {
			getSessionPath: (sessionId: string) => sessionPaths.get(sessionId),
			onRunningChanged: (listener: RunningListener) => {
				runningListeners.add(listener);
				return () => {
					runningListeners.delete(listener);
				};
			},
			subscribe: (sessionId: string, listener: SessionListener) => subscribe("subscribe", sessionId, listener),
			attach: (sessionId: string, listener: SessionListener) => ({
				history: [],
				unsubscribe: subscribe("attach", sessionId, listener),
			}),
			getState: () => ({ activeToolNames: [] }),
			invokeSessionExtension: async () => [],
			invokeSessionExtensionSync: () => ({ scenario: "conversation" }),
			disposeSession: async (sessionId: string) => {
				disposedSessions.push(sessionId);
			},
		},
		plugins: [] as FakePlugin[],
		rejections: new Map<string, string>(),
		rejectionKey: (kind: string, pluginId: string, handlerId: string, activationId?: string): string =>
			[kind, pluginId, handlerId, activationId ?? ""].join(" "),
	};
});

/** runtime 报告运行态变化：会话文件、是否在跑、会话 id、结束原因。 */
type RunningListener = (
	sessionPath: string,
	running: boolean,
	sessionId?: string,
	reason?: "agent_end" | "aborted" | "error",
) => void;

type SessionListener = (event: unknown) => void;

/** runtime 上的一条会话事件订阅；label 是「挂订阅的方法 会话 id」。 */
interface RuntimeSubscription {
	readonly label: string;
	readonly sessionId: string;
	readonly listener: SessionListener;
}

/** 调试模式下写出的一条请求记录。 */
interface DebugWrite {
	readonly projectName: string;
	readonly sessionId: string;
	readonly seq: number;
	readonly durationMs: number;
}

/** 插件目录里的插件：插件调用只读 id 与权限。 */
export interface FakePlugin {
	readonly id: string;
	readonly permissions: readonly string[];
	readonly grantedPermissions: readonly string[];
}

vi.mock("electron", () => ({
	BrowserWindow: { getAllWindows: () => state.windows },
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
			// 与 Electron 一致：同一 channel 注册第二个 handler 会抛错。
			if (state.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			state.handlers.set(channel, handler);
		},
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
		readonly handleSessionEvent = state.noop;
		beginWaiting(sessionId: string, key: string): void {
			this.waiting.add(`${sessionId} ${key}`);
			state.pet.push(`begin ${sessionId} ${key}`);
		}
		endWaiting(sessionId: string, key: string): void {
			if (this.waiting.delete(`${sessionId} ${key}`)) state.pet.push(`end ${sessionId} ${key}`);
		}
		forgetSession(sessionId: string): void {
			state.pet.push(`forget ${sessionId}`);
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
// 真实的运行时 Source，只是不接插件目录与内置技能：用例经它的 invoke* 入口发起插件调用。
vi.mock("../plugins/plugin-runtime-service.js", async () => {
	const { DesktopCodingAgentPluginRuntimeSource } = await import("../plugins/coding-agent-plugin-runtime-source.js");
	const source = new DesktopCodingAgentPluginRuntimeSource({
		build: () => undefined,
		additionalSkillPaths: [],
		handlerLeaseProvider: { bindForTurn: () => ({ release: state.noop }) },
	});
	return { getDesktopCodingAgentPluginRuntimeSource: () => source };
});
vi.mock("../plugins/plugin-catalog.js", () => ({
	listPlugins: () => state.plugins,
	pluginAgentContributionService: {
		readHandlerInvocationRejection: (kind: string, pluginId: string, handlerId: string, activationId?: string) =>
			state.rejections.get(state.rejectionKey(kind, pluginId, handlerId, activationId)),
		readHookInvocationRejection: (pluginId: string, handlerId: string, activationId?: string) =>
			state.rejections.get(state.rejectionKey("hook", pluginId, handlerId, activationId)),
	},
}));
vi.mock("../mcp/mcp-task-runtime.js", () => ({
	getDesktopMcpTaskCoordinator: () => ({}),
	getDesktopMcpTaskRegistry: () => ({
		onChanged: (listener: (event: unknown) => void) => {
			state.mcpTaskListeners.add(listener);
			return () => {
				state.mcpTaskListeners.delete(listener);
			};
		},
	}),
}));
vi.mock("../mcp/mcp-app-runtime.js", () => ({ getDesktopMcpAppRegistry: () => ({}) }));
vi.mock("../swarm/swarm-activity.js", () => ({
	getBusySessionPaths: () => [],
	getDesktopSwarmActivity: () => ({ onChanged: () => state.noop }),
}));
// 订阅回放读到的 swarm 视图为空。
vi.mock("./session-swarm.js", () => ({
	registerSessionSwarmIpc: () => state.noop,
	readSwarmViewReplay: async () => null,
}));
vi.mock("@vetta/coding-agent/profile", () => ({}));
vi.mock("@vetta/coding-agent/session-extensions", () => ({
	CODING_AGENT_BACKGROUND_TASKS_READ: "background-tasks.read",
	CODING_AGENT_SESSION_PROFILE_STATE_READ: "session-profile.state.read",
	CODING_AGENT_SUBAGENTS_READ: "subagents.read",
}));
vi.mock("@vetta/runtime-core/session-extensions", () => ({}));
vi.mock("@vetta/runtime-desktop", () => ({ isUnavailableModel: () => false }));
vi.mock("@vetta/runtime-mcp", () => ({}));
vi.mock("../agent-runtime/stop-session-work.js", () => ({}));
vi.mock("../app-monitor/app-monitor-service.js", () => ({
	stopMonitoringRuntimeSession: (sessionId: string) => {
		state.monitoringStopped.push(sessionId);
	},
}));
vi.mock("../config/desktop-config-store.js", () => ({}));
vi.mock("../conversations/desktop-goal-controller.js", () => ({}));
vi.mock("../conversations/desktop-session-commands.js", () => ({}));
vi.mock("../conversations/desktop-session-search.js", () => ({}));
vi.mock("../conversations/externalize-images-for-ipc.js", () => ({
	externalizeHistoryImagesForIpc: async (entries: unknown) => entries,
}));
vi.mock("../conversations/prompt-request-schema.js", () => ({}));
// 只读查看器打开时历史为空，不碰真实文件；关掉后从 state.viewers 里摘掉。
vi.mock("../conversations/session-history-viewer.js", () => ({
	openSessionHistoryViewer: async (path: string) => {
		const viewer = { path };
		state.viewers.add(viewer);
		return {
			initial: { start: 0, entries: [] },
			close: () => {
				state.viewers.delete(viewer);
			},
		};
	},
}));
vi.mock("../conversations/session-paths.js", () => ({}));
vi.mock("../conversations/session-query-service.js", () => ({}));
vi.mock("../conversations/slim-session-event-for-ipc.js", () => ({
	slimSessionEventForIpc: (event: unknown) => event,
}));
vi.mock("../debug-writer.js", () => ({
	writeDebugRequest: async (projectName: string, sessionId: string, data: { durationMs: number }, seq: number) => {
		state.debug.writes.push({ projectName, sessionId, seq, durationMs: data.durationMs });
	},
}));
vi.mock("../external-sessions/desktop-external-session-continue-from-host.js", () => ({}));
vi.mock("../message-annotations/host.js", () => ({}));
vi.mock("../plugins/plugin-runtime-config-builder.js", () => ({}));
vi.mock("../sandbox/capability.js", () => ({}));
vi.mock("../scheduler/session-deletion.js", () => ({}));
// 从空配置起算，记下每次写入后的配置；调试模式由用例经 host.debug.mode 打开。
vi.mock("./fs.js", () => ({
	readConfigSync: () => ({ debugMode: state.debug.mode }),
	updateDesktopConfig: async (update: (current: Record<string, unknown>) => Record<string, unknown>) => {
		const next = update({});
		state.configWrites.push(next);
		return next;
	},
}));
vi.mock("./settings.js", () => ({}));

export const { SESSION_ID, SESSION_PATH, CWD } = state;

/**
 * 主窗口收到的消息与系统提醒（按主进程发出的先后）、桌宠窗口上的等待、runtime 认得的会话文件，
 * 以及写入过的配置；runtime 释放过的会话、停止监控的会话，与调试模式开关和写出的请求记录。
 */
export const host = {
	log: state.log,
	pet: state.pet,
	sessionPaths: state.sessionPaths,
	configWrites: state.configWrites,
	disposedSessions: state.disposedSessions,
	monitoringStopped: state.monitoringStopped,
	debug: state.debug,
};

/** 注册过 handler 的 IPC channel，按注册先后。 */
export function registeredChannels(): string[] {
	return [...state.handlers.keys()];
}

/** runtime 上还挂着的会话事件订阅，按挂上的先后，形如 `subscribe sess-1`、`attach sess-1`。 */
export function liveRuntimeSubscriptions(): string[] {
	return [...state.subscriptions].map((subscription) => subscription.label);
}

/** runtime 把一条事件推给某会话上挂着的全部订阅。 */
export function emitSessionEvent(sessionId: string, event: unknown): void {
	for (const subscription of [...state.subscriptions]) {
		if (subscription.sessionId === sessionId) subscription.listener(event);
	}
}

/** 还开着的只读查看器所看的会话文件，按打开的先后。 */
export function openViewers(): string[] {
	return [...state.viewers].map((viewer) => viewer.path);
}

/** 插件目录：插件列表，与按 rejectionKey 登记的 handler 拒绝原因。openInteractiveSession 会清空两者。 */
export const pluginCatalog = { plugins: state.plugins, rejections: state.rejections };

/** 拒绝原因的登记键；hook 的种类写 "hook"。 */
export const { rejectionKey } = state;

/** Coding Agent 调插件工具、continuation、system prompt 的入口。 */
export const pluginRuntime = getDesktopCodingAgentPluginRuntimeSource();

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

type Listener = (...args: unknown[]) => void;

/** 窗口的 webContents：只保留交互、插件调用与窗口广播用到的面。 */
export class FakeRendererContents {
	destroyed = false;
	/**
	 * 这些 channel 的 send 会抛错，覆盖发送失败的兜底路径。真实的 Electron 37 会自己吞掉
	 * 「Render frame was disposed」并打日志，只有 webContents 已销毁时 send 才抛错（见 send）。
	 */
	readonly failingChannels = new Set<string>();
	private readonly listeners = new Map<string, Listener[]>();

	/** received 记下收到的消息；主窗口记进 host.log，与系统提醒排在同一条流里。 */
	constructor(readonly received: Array<readonly [string, unknown]> = state.log) {}

	isDestroyed(): boolean {
		return this.destroyed;
	}

	send(channel: string, payload: unknown): void {
		// 与 Electron 一致：webContents 销毁后再 send 会抛错。
		if (this.destroyed) throw new Error("Object has been destroyed");
		if (this.failingChannels.has(channel)) {
			throw new Error("Render frame was disposed before WebFrameMain could be accessed");
		}
		this.received.push([channel, payload]);
	}

	/** 插件工具干活期间宿主关掉后台节流：记进同一条消息流，看得出它与请求的先后。 */
	setBackgroundThrottling(allowed: boolean): void {
		this.received.push(["background-throttling", allowed]);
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

	emit(event: string, ...args: unknown[]): void {
		for (const listener of this.listeners.get(event) ?? []) listener(...args);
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
	state.plugins.length = 0;
	state.rejections.clear();
	state.configWrites.length = 0;
	state.subscriptions.clear();
	state.viewers.clear();
	state.disposedSessions.length = 0;
	state.monitoringStopped.length = 0;
	state.debug.mode = false;
	state.debug.writes.length = 0;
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

/** 在窗口列表末尾再开一扇窗，返回它的 webContents；它收到的消息记在自己的 received 里。 */
export function openOtherWindow(): FakeRendererContents {
	const contents = new FakeRendererContents([]);
	state.windows.push({ isDestroyed: () => false, webContents: contents });
	return contents;
}

/** runtime 报告某个会话开始或停止运行。 */
export function emitRunningChanged(sessionPath: string, running: boolean, sessionId?: string): void {
	for (const listener of state.runningListeners) listener(sessionPath, running, sessionId);
}

/** MCP 任务注册表报告任务列表变化。 */
export function emitMcpTasksChanged(event: unknown): void {
	for (const listener of state.mcpTaskListeners) listener(event);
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
