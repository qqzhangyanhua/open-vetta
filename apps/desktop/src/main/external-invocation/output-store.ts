import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EXTERNAL_INVOCATION_OUTPUT_LIMIT_BYTES, ExternalInvocationOutputCapture } from "./output-capture.js";
import type { ExternalInvocationEvent } from "./types.js";

const DEFAULT_OUTPUT_FLUSH_DEBOUNCE_MS = 250;
const MAX_SAVED_OUTPUT_ENTRIES = 8;
const MAX_SAVED_OUTPUT_BYTES = 16 * 1024 * 1024;

interface ActiveCaptureState {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly outputPath: string;
	readonly capture: ExternalInvocationOutputCapture;
	dirty: boolean;
	deleted: boolean;
	timer: ReturnType<typeof setTimeout> | undefined;
	writing: Promise<void> | undefined;
}

export interface SavedExternalInvocationOutput {
	readonly head: string;
	readonly tail: string;
	readonly discardedBytes: number;
}

export interface ActiveOutputHandle {
	push(chunk: string): void;
	finishOnExit(): { readonly discardedBytes: number };
}

export interface ExternalInvocationOutputStore {
	beginCapture(input: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly outputPath: string;
	}): ActiveOutputHandle;
	flushAndClose(invocationId: string): void;
	flushAllSync(): void;
	discardForSessionDeletion(invocationId: string): Promise<void> | undefined;
	deleteSaved(invocationId: string): void;
	read(sessionId: string, invocationId: string): SavedExternalInvocationOutput | null;
	replaySession(sessionId: string, listener: (event: ExternalInvocationEvent) => void): void;
}

function replayParts(
	sessionId: string,
	invocationId: string,
	parts: SavedExternalInvocationOutput,
	listener: (event: ExternalInvocationEvent) => void,
): void {
	if (parts.head.length > 0) {
		listener({ type: "output", sessionId, invocationId, chunk: parts.head });
	}
	if (parts.discardedBytes > 0) {
		listener({ type: "truncated", sessionId, invocationId, discardedBytes: parts.discardedBytes });
	}
	if (parts.tail.length > 0) {
		listener({ type: "output", sessionId, invocationId, chunk: parts.tail });
	}
}

/** 管理活跃 PTY 输出的异步防抖落盘、近期内存 LRU 缓存以及磁盘回读。 */
export function createExternalInvocationOutputStore(deps: {
	artifactDirectory(sessionId: string): string;
	outputLimitBytes?: number;
	outputFlushDebounceMs?: number;
}): ExternalInvocationOutputStore {
	const flushDebounceMs = deps.outputFlushDebounceMs ?? DEFAULT_OUTPUT_FLUSH_DEBOUNCE_MS;
	const outputLimitBytes = deps.outputLimitBytes ?? EXTERNAL_INVOCATION_OUTPUT_LIMIT_BYTES;
	const activeCaptures = new Map<string, ActiveCaptureState>();
	const savedOutput = new Map<
		string,
		{ sessionId: string; invocationId: string; head: string; tail: string; discardedBytes: number; bytes: number }
	>();
	let savedOutputBytes = 0;

	function deleteSaved(invocationId: string): void {
		const existing = savedOutput.get(invocationId);
		if (!existing) return;
		savedOutput.delete(invocationId);
		savedOutputBytes = Math.max(0, savedOutputBytes - existing.bytes);
	}

	function recordSaved(entry: {
		sessionId: string;
		invocationId: string;
		head: string;
		tail: string;
		discardedBytes: number;
	}): void {
		deleteSaved(entry.invocationId);
		const bytes = entry.head.length + entry.tail.length;
		savedOutput.set(entry.invocationId, { ...entry, bytes });
		savedOutputBytes += bytes;
		while (
			savedOutput.size > MAX_SAVED_OUTPUT_ENTRIES ||
			(savedOutput.size > 1 && savedOutputBytes > MAX_SAVED_OUTPUT_BYTES)
		) {
			const oldest = savedOutput.keys().next().value as string | undefined;
			if (!oldest) break;
			deleteSaved(oldest);
		}
	}

	function flushAsync(active: ActiveCaptureState): Promise<void> {
		if (active.timer !== undefined) {
			clearTimeout(active.timer);
			active.timer = undefined;
		}
		if (active.deleted || !active.dirty) return active.writing ?? Promise.resolve();
		const run = async (): Promise<void> => {
			while (active.dirty && !active.deleted) {
				active.dirty = false;
				const snapshot = active.capture.snapshot();
				const stats = active.capture.stats();
				try {
					await writeFile(active.outputPath, snapshot.body);
					if (active.deleted) return;
					await writeFile(
						`${active.outputPath}.meta.json`,
						JSON.stringify({ discardedBytes: stats.discardedBytes, headBytes: stats.headBytes }),
					);
				} catch {
					return;
				}
			}
		};
		const next = (active.writing ?? Promise.resolve()).then(run, run);
		active.writing = next;
		void next.finally(() => {
			if (active.writing === next) active.writing = undefined;
		});
		return next;
	}

	function scheduleFlush(active: ActiveCaptureState): void {
		if (active.deleted || active.timer !== undefined) return;
		if (flushDebounceMs <= 0) {
			void flushAsync(active);
			return;
		}
		active.timer = setTimeout(() => {
			active.timer = undefined;
			void flushAsync(active);
		}, flushDebounceMs);
		active.timer.unref?.();
	}

	function flushSync(active: ActiveCaptureState): void {
		if (active.timer !== undefined) {
			clearTimeout(active.timer);
			active.timer = undefined;
		}
		const parts = active.capture.parts();
		recordSaved({
			sessionId: active.sessionId,
			invocationId: active.invocationId,
			...parts,
		});
		if (active.deleted || !active.dirty) return;
		active.dirty = false;
		try {
			const snapshot = active.capture.snapshot();
			writeFileSync(active.outputPath, snapshot.body);
			writeFileSync(
				`${active.outputPath}.meta.json`,
				JSON.stringify({ discardedBytes: parts.discardedBytes, headBytes: parts.headBytes }),
			);
		} catch {
			// Directory may already have been deleted during teardown.
		}
	}

	return {
		beginCapture({ sessionId, invocationId, outputPath }) {
			const capture = new ExternalInvocationOutputCapture(outputLimitBytes);
			const active: ActiveCaptureState = {
				sessionId,
				invocationId,
				outputPath,
				capture,
				dirty: false,
				deleted: false,
				timer: undefined,
				writing: undefined,
			};
			activeCaptures.set(invocationId, active);
			return {
				push(chunk) {
					capture.push(chunk);
					active.dirty = true;
					scheduleFlush(active);
				},
				finishOnExit() {
					const snapshot = capture.snapshot();
					// 若进程退出前仍有未落盘的尾部输出，在终态落盘一次（热路径 onData 全程走异步防抖）。
					if (!active.dirty && !existsSync(active.outputPath)) active.dirty = true;
					flushSync(active);
					if (activeCaptures.get(invocationId) === active) activeCaptures.delete(invocationId);
					return { discardedBytes: snapshot.discardedBytes };
				},
			};
		},

		flushAndClose(invocationId) {
			const active = activeCaptures.get(invocationId);
			if (!active) return;
			flushSync(active);
			activeCaptures.delete(invocationId);
		},

		flushAllSync() {
			for (const active of activeCaptures.values()) {
				flushSync(active);
			}
			activeCaptures.clear();
		},

		discardForSessionDeletion(invocationId) {
			const active = activeCaptures.get(invocationId);
			if (!active) return undefined;
			active.deleted = true;
			active.dirty = false;
			if (active.timer !== undefined) {
				clearTimeout(active.timer);
				active.timer = undefined;
			}
			activeCaptures.delete(invocationId);
			return active.writing;
		},

		deleteSaved,

		read(sessionId, invocationId) {
			const active = activeCaptures.get(invocationId);
			if (active && active.sessionId === sessionId) {
				const parts = active.capture.parts();
				return { head: parts.head, tail: parts.tail, discardedBytes: parts.discardedBytes };
			}
			const saved = savedOutput.get(invocationId);
			if (saved && saved.sessionId === sessionId) {
				return { head: saved.head, tail: saved.tail, discardedBytes: saved.discardedBytes };
			}
			const file = join(deps.artifactDirectory(sessionId), `${invocationId}.pty`);
			if (!existsSync(file)) return null;
			const body = readFileSync(file);
			const metaPath = `${file}.meta.json`;
			const meta = existsSync(metaPath)
				? (JSON.parse(readFileSync(metaPath, "utf8")) as { discardedBytes?: number; headBytes?: number })
				: {};
			const discardedBytes = meta.discardedBytes ?? 0;
			const headBytes = meta.headBytes ?? body.length;
			if (discardedBytes <= 0) return { head: body.toString("utf8"), tail: "", discardedBytes: 0 };
			return {
				head: body.subarray(0, headBytes).toString("utf8"),
				tail: body.subarray(headBytes).toString("utf8"),
				discardedBytes,
			};
		},

		replaySession(sessionId, listener) {
			const replayed = new Set<string>();
			for (const active of activeCaptures.values()) {
				if (active.sessionId !== sessionId) continue;
				replayed.add(active.invocationId);
				replayParts(sessionId, active.invocationId, active.capture.parts(), listener);
			}
			for (const saved of savedOutput.values()) {
				if (saved.sessionId !== sessionId || replayed.has(saved.invocationId)) continue;
				replayParts(sessionId, saved.invocationId, saved, listener);
			}
		},
	};
}
