/** 会让会话停下来等用户的几类交互；也是等待键的前缀。 */
export type SessionWaitingKind = "question" | "plan-review" | "mcp-elicitation" | "sandbox";

interface WaitingInteraction {
	readonly requestId: string;
	readonly sessionId: string;
}

export interface SessionWaitingPresentationDeps {
	readonly pet: {
		beginWaiting(sessionId: string, key: string): void;
		endWaiting(sessionId: string, key: string): void;
	};
	readonly getSessionPath: (sessionId: string) => string | undefined;
	readonly getSessionCwd: (sessionId: string) => string | undefined;
	/** 侧栏「这条会话在等你」的待办标记。 */
	readonly setPending: (sessionPath: string, key: string, pending: boolean) => void;
	/** 「有问题待确认」系统提醒。 */
	readonly notifyPending: (sessionPath: string, cwd: string) => void;
}

/**
 * 「会话在等用户」的呈现：桌宠进入等待、侧栏待办标记和系统提醒，成对开始与结束。
 *
 * 桌宠和待办标记共用等待键 `${kind}:${requestId}`。会话文件路径只在开始时取一次，结束时用同一路径清标记，
 * 中途运行时不再认得这条会话也不会把标记留下。
 */
export class SessionWaitingPresentation {
	/** 等待键 → 开始时的会话文件路径；会话还没有文件时为 undefined。 */
	private readonly waiting = new Map<string, string | undefined>();

	constructor(private readonly deps: SessionWaitingPresentationDeps) {}

	begin(kind: SessionWaitingKind, interaction: WaitingInteraction): void {
		const key = `${kind}:${interaction.requestId}`;
		const sessionPath = this.deps.getSessionPath(interaction.sessionId);
		this.waiting.set(key, sessionPath);
		this.deps.pet.beginWaiting(interaction.sessionId, key);
		if (!sessionPath) return;
		this.deps.setPending(sessionPath, key, true);
		const cwd = this.deps.getSessionCwd(interaction.sessionId);
		if (cwd) this.deps.notifyPending(sessionPath, cwd);
	}

	/** 没开始过（例如请求没送到渲染端）或已经结束的交互不做任何事。 */
	end(kind: SessionWaitingKind, interaction: WaitingInteraction): void {
		const key = `${kind}:${interaction.requestId}`;
		if (!this.waiting.has(key)) return;
		const sessionPath = this.waiting.get(key);
		this.waiting.delete(key);
		this.deps.pet.endWaiting(interaction.sessionId, key);
		if (sessionPath) this.deps.setPending(sessionPath, key, false);
	}
}
