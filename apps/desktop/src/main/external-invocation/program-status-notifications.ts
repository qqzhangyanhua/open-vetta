import type { ProgramStatusFacet, ProgramStatusKind } from "../../shared/program-status/index.js";

export interface ExternalInvocationProgramStatusNotice {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId: string;
	readonly agentLabel: string;
	readonly cwd: string;
	readonly previous: ProgramStatusFacet | null;
	readonly current: ProgramStatusFacet | null;
}

export interface ExternalInvocationProgramStatusNotifierDeps {
	getSessionPath(sessionId: string): string | null | undefined;
	notifyBlocked(input: {
		readonly sessionPath: string;
		readonly cwd: string;
		readonly agentLabel: string;
		readonly kind?: ProgramStatusKind;
		readonly message?: string;
	}): void;
	notifyTurnComplete(input: {
		readonly sessionPath: string;
		readonly cwd: string;
		readonly agentLabel: string;
		readonly outcome: "completed" | "error";
		readonly message?: string;
	}): void;
}

export interface ExternalInvocationProgramStatusNotifier {
	handle(notice: ExternalInvocationProgramStatusNotice): void;
	forgetSession(sessionId: string): void;
	dispose(): void;
}

function blockedSignature(facet: ProgramStatusFacet): string {
	return `${facet.kind ?? ""}\0${facet.message ?? ""}`;
}

/**
 * 将外部 CLI 的 OSC 7501 状态跃迁映射为桌面通知与 Dock 注意力提醒：
 * - 新进入 `blocked`（或阻塞原因/提示变更）时触发待处理通知，同签名不重复刷屏；
 * - 从活跃态（`working` / `blocked`）自然落到 `done` / `error` 时触发本轮完成/出错提醒；
 * - 进程退出或会话删除时清空去重状态。
 */
export function createExternalInvocationProgramStatusNotifier(
	deps: ExternalInvocationProgramStatusNotifierDeps,
): ExternalInvocationProgramStatusNotifier {
	const lastBlockedByInvocation = new Map<string, { readonly sessionId: string; readonly key: string }>();

	return {
		handle(notice) {
			const { sessionId, invocationId, agentLabel, cwd, previous, current } = notice;
			if (!current) {
				lastBlockedByInvocation.delete(invocationId);
				return;
			}
			if (current.state === "blocked") {
				const key = blockedSignature(current);
				if (lastBlockedByInvocation.get(invocationId)?.key === key) return;
				lastBlockedByInvocation.set(invocationId, { sessionId, key });
				const sessionPath = deps.getSessionPath(sessionId);
				if (!sessionPath) return;
				deps.notifyBlocked({
					sessionPath,
					cwd,
					agentLabel,
					...(current.kind !== undefined ? { kind: current.kind } : {}),
					...(current.message !== undefined ? { message: current.message } : {}),
				});
				return;
			}

			lastBlockedByInvocation.delete(invocationId);

			const wasActive = previous?.state === "working" || previous?.state === "blocked";
			if (wasActive && (current.state === "done" || current.state === "error")) {
				const sessionPath = deps.getSessionPath(sessionId);
				if (!sessionPath) return;
				deps.notifyTurnComplete({
					sessionPath,
					cwd,
					agentLabel,
					outcome: current.state === "error" ? "error" : "completed",
					...(current.message !== undefined ? { message: current.message } : {}),
				});
			}
		},
		forgetSession(sessionId) {
			for (const [invocationId, entry] of [...lastBlockedByInvocation]) {
				if (entry.sessionId === sessionId) lastBlockedByInvocation.delete(invocationId);
			}
		},
		dispose() {
			lastBlockedByInvocation.clear();
		},
	};
}
