import type { ExternalInvocationEntry, ExternalInvocationEntryStore } from "./types.js";

export interface InvocationEntryRecorder {
	append(entry: ExternalInvocationEntry): Promise<void>;
	appendForInvocation(invocationId: string, entry: ExternalInvocationEntry): Promise<void>;
	recordForInvocation(invocationId: string, entry: ExternalInvocationEntry): Promise<void>;
	forgetInvocation(invocationId: string): void;
}

/** 同一 invocation 的账本写入按因果顺序串行化，不让异步持久化阻塞 PTY 进程启动。 */
export function createInvocationEntryRecorder(deps: {
	entries: ExternalInvocationEntryStore;
	onEntryWriteFailed?(error: unknown): void;
}): InvocationEntryRecorder {
	const chains = new Map<string, Promise<void>>();

	async function append(entry: ExternalInvocationEntry): Promise<void> {
		await deps.entries.append(entry);
	}

	function appendForInvocation(invocationId: string, entry: ExternalInvocationEntry): Promise<void> {
		const previous = chains.get(invocationId);
		const run = async (): Promise<void> => {
			await append(entry);
		};
		const next = previous ? previous.then(run, run) : run();
		chains.set(invocationId, next);
		const forget = (): void => {
			if (chains.get(invocationId) === next) chains.delete(invocationId);
		};
		// 不用 finally：它会把拒绝再传给一个没人接的 Promise。
		void next.then(forget, forget);
		return next;
	}

	return {
		append,
		appendForInvocation,
		async recordForInvocation(invocationId, entry) {
			try {
				await appendForInvocation(invocationId, entry);
			} catch (error) {
				deps.onEntryWriteFailed?.(error);
			}
		},
		forgetInvocation(invocationId) {
			chains.delete(invocationId);
		},
	};
}
