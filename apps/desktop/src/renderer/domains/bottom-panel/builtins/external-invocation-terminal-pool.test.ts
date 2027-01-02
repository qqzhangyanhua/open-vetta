// @vitest-environment jsdom

import type { DesktopExternalInvocationEvent, DesktopExternalInvocationsApi } from "@preload/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalLinkActivateHandler } from "../terminal/terminal-links";
import {
	createExternalInvocationTerminalPool,
	type ExternalInvocationTerminalInstance,
} from "./external-invocation-terminal-pool";

class FakeTerminal implements ExternalInvocationTerminalInstance {
	cols = 80;
	rows = 24;
	cursorBlink: boolean;
	readonly writes: string[] = [];
	readonly lines: string[] = [];
	openedHost: HTMLElement | null = null;
	disposed = false;
	cleared = 0;
	focused = 0;
	fitCalls = 0;
	private dataListeners: Array<(data: string) => void> = [];

	constructor(running: boolean) {
		this.cursorBlink = running;
	}

	setTheme(): void {}

	open(container: HTMLElement): void {
		this.openedHost = container;
	}

	fit(): void {
		this.fitCalls += 1;
	}

	write(data: string): void {
		this.writes.push(data);
	}

	writeln(data: string): void {
		this.lines.push(data);
	}

	clear(): void {
		this.cleared += 1;
	}

	focus(): void {
		this.focused += 1;
	}

	onData(listener: (data: string) => void): { dispose(): void } {
		this.dataListeners.push(listener);
		return {
			dispose: () => {
				this.dataListeners = this.dataListeners.filter((item) => item !== listener);
			},
		};
	}

	emitUserInput(data: string): void {
		for (const listener of this.dataListeners) listener(data);
	}

	dispose(): void {
		this.disposed = true;
	}
}

function makeMeasurableContainer(): HTMLDivElement {
	const element = document.createElement("div");
	element.getBoundingClientRect = () =>
		({
			width: 640,
			height: 360,
			top: 0,
			left: 0,
			right: 640,
			bottom: 360,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		}) as DOMRect;
	document.body.appendChild(element);
	return element;
}

function createFakeApi(options?: {
	readOutput?: (
		sessionId: string,
		invocationId: string,
	) => Promise<{ head: string; tail: string; discardedBytes: number } | null>;
}) {
	const listeners = new Map<string, Set<(event: DesktopExternalInvocationEvent) => void>>();
	const readRequests: Array<{ sessionId: string; invocationId: string }> = [];
	const resizeRequests: Array<{ invocationId: string; cols: number; rows: number }> = [];
	const inputWrites: Array<{ invocationId: string; data: string }> = [];

	const api: DesktopExternalInvocationsApi = {
		listAgents: async () => [],
		start: async () => ({ invocationId: "inv-1" }),
		subscribe: (sessionId: string, listener: (event: DesktopExternalInvocationEvent) => void) => {
			const set = listeners.get(sessionId) ?? new Set();
			set.add(listener);
			listeners.set(sessionId, set);
			return () => {
				set.delete(listener);
			};
		},
		subscribeRunning: () => () => undefined,
		writeInput: async (invocationId: string, data: string) => {
			inputWrites.push({ invocationId, data });
		},
		resize: async (invocationId: string, cols: number, rows: number) => {
			resizeRequests.push({ invocationId, cols, rows });
		},
		stop: async () => undefined,
		readOutput: async (sessionId: string, invocationId: string) => {
			readRequests.push({ sessionId, invocationId });
			if (options?.readOutput) return await options.readOutput(sessionId, invocationId);
			return { head: "saved:", tail: "", discardedBytes: 0 };
		},
		recordedDirectoryExists: async () => true,
		origins: async () => [],
		sessionAgents: async () => [],
		reviewWorkingCopy: async () => ({ state: "gone" }),
		landWorkingCopy: async () => ({ status: "landed", files: [] }),
		discardWorkingCopy: async () => undefined,
		restoreWorkingCopy: async () => undefined,
		transcript: async () => ({ state: "unavailable" }),
	};

	const emit = (sessionId: string, event: DesktopExternalInvocationEvent): void => {
		for (const listener of listeners.get(sessionId) ?? []) listener(event);
	};

	return { api, emit, readRequests, resizeRequests, inputWrites };
}

afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

describe("createExternalInvocationTerminalPool", () => {
	it("reuses the exact terminal and DOM host across session switches without re-reading output", async () => {
		const created: FakeTerminal[] = [];
		const pool = createExternalInvocationTerminalPool({
			createTerminal: (_container, running) => {
				const term = new FakeTerminal(running);
				created.push(term);
				return term;
			},
		});
		const { api, emit, readRequests } = createFakeApi();
		const firstContainer = makeMeasurableContainer();

		const firstAttach = pool.attach({
			tabId: "tab-claude",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container: firstContainer,
			api,
			formatSeparator: (n) => `--- #${n} ---`,
			formatTruncated: (bytes) => `[truncated ${bytes}]`,
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(created).toHaveLength(1);
		expect(readRequests).toEqual([{ sessionId: "session-a", invocationId: "inv-1" }]);
		expect(created[0]?.writes).toEqual(["saved:"]);

		// Switch away to another session: detaches from DOM, keeps terminal and live buffer warm.
		firstAttach.detach();
		expect(created[0]?.disposed).toBe(false);
		expect(firstContainer.childElementCount).toBe(0);

		// Background output continues flowing while user is on another conversation.
		emit("session-a", { sessionId: "session-a", type: "output", invocationId: "inv-1", chunk: "away-output" });
		expect(created[0]?.writes).toEqual(["saved:", "away-output"]);

		// Switch back: re-attaches the exact host node with zero terminal rebuild or readOutput IPC.
		const secondContainer = makeMeasurableContainer();
		pool.attach({
			tabId: "tab-claude",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container: secondContainer,
			api,
			formatSeparator: (n) => `--- #${n} ---`,
			formatTruncated: (bytes) => `[truncated ${bytes}]`,
		});
		expect(created).toHaveLength(1);
		expect(readRequests).toHaveLength(1);
		expect(secondContainer.firstElementChild).toBe(created[0]?.openedHost);

		pool.clear();
	});

	it("buffers live chunks arriving while readOutput is pending so nothing is dropped", async () => {
		let resolveRead: ((value: { head: string; tail: string; discardedBytes: number } | null) => void) | undefined;
		const created: FakeTerminal[] = [];
		const pool = createExternalInvocationTerminalPool({
			createTerminal: (_container, running) => {
				const term = new FakeTerminal(running);
				created.push(term);
				return term;
			},
		});
		const { api, emit } = createFakeApi({
			readOutput: () =>
				new Promise((resolve) => {
					resolveRead = resolve;
				}),
		});
		const container = makeMeasurableContainer();

		pool.attach({
			tabId: "tab-codex",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container,
			api,
			formatSeparator: (n) => `--- #${n} ---`,
			formatTruncated: (bytes) => `[truncated ${bytes}]`,
		});

		// Live output arrives BEFORE readOutput settles — must be queued, not dropped!
		emit("session-a", { sessionId: "session-a", type: "output", invocationId: "inv-1", chunk: "live-1" });
		emit("session-a", { sessionId: "session-a", type: "output", invocationId: "inv-1", chunk: "live-2" });
		expect(created[0]?.writes).toEqual([]);

		resolveRead?.({ head: "history:", tail: "", discardedBytes: 0 });
		await Promise.resolve();
		await Promise.resolve();

		expect(created[0]?.writes).toEqual(["history:", "live-1", "live-2"]);
		pool.clear();
	});

	it("never evicts running detached terminals and evicts the oldest finished detached terminal beyond capacity", async () => {
		const terminals = new Map<string, FakeTerminal>();
		let nextIndex = 0;
		const keys = ["running-1", "finished-1", "finished-2"];
		const pool = createExternalInvocationTerminalPool({
			maxCached: 2,
			createTerminal: (_container, running) => {
				const term = new FakeTerminal(running);
				terminals.set(keys[nextIndex++]!, term);
				return term;
			},
		});
		const { api } = createFakeApi();

		const runningHandle = pool.attach({
			tabId: "running-1",
			sessionId: "s1",
			invocationId: "inv-r1",
			status: "running",
			active: true,
			container: makeMeasurableContainer(),
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
		});
		runningHandle.detach();

		const finished1Handle = pool.attach({
			tabId: "finished-1",
			sessionId: "s2",
			invocationId: "inv-f1",
			status: "finished",
			active: true,
			container: makeMeasurableContainer(),
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
		});
		finished1Handle.detach();

		const finished2Handle = pool.attach({
			tabId: "finished-2",
			sessionId: "s3",
			invocationId: "inv-f2",
			status: "finished",
			active: true,
			container: makeMeasurableContainer(),
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
		});
		finished2Handle.detach();

		// Max capacity is 2: running-1 stays alive, finished-1 is evicted, finished-2 stays warm.
		expect(pool.has("running-1")).toBe(true);
		expect(terminals.get("running-1")?.disposed).toBe(false);
		expect(pool.has("finished-1")).toBe(false);
		expect(terminals.get("finished-1")?.disposed).toBe(true);
		expect(pool.has("finished-2")).toBe(true);

		pool.release("running-1");
		expect(terminals.get("running-1")?.disposed).toBe(true);
		pool.clear();
	});

	it("deduplicates identical resize dimensions and forwards keyboard input only while running", async () => {
		const created: FakeTerminal[] = [];
		const pool = createExternalInvocationTerminalPool({
			createTerminal: (_container, running) => {
				const term = new FakeTerminal(running);
				created.push(term);
				return term;
			},
		});
		const { api, resizeRequests, inputWrites } = createFakeApi();
		const container = makeMeasurableContainer();

		const handle = pool.attach({
			tabId: "tab-1",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container,
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
		});

		expect(resizeRequests).toEqual([{ invocationId: "inv-1", cols: 80, rows: 24 }]);

		// Same cols/rows does not send duplicate IPC resize.
		handle.refit();
		expect(resizeRequests).toHaveLength(1);

		// Changed dimensions trigger one resize.
		created[0]!.cols = 120;
		created[0]!.rows = 40;
		handle.refit();
		expect(resizeRequests).toEqual([
			{ invocationId: "inv-1", cols: 80, rows: 24 },
			{ invocationId: "inv-1", cols: 120, rows: 40 },
		]);

		created[0]?.emitUserInput("ls\r");
		expect(inputWrites).toEqual([{ invocationId: "inv-1", data: "ls\r" }]);

		handle.update({ status: "finished" });
		created[0]?.emitUserInput("ignored");
		expect(inputWrites).toEqual([{ invocationId: "inv-1", data: "ls\r" }]);

		pool.clear();
	});

	it("deduplicates overlapping suffix between readOutput snapshot and queued live chunk and reports output activity", async () => {
		let resolveRead: ((value: { head: string; tail: string; discardedBytes: number } | null) => void) | undefined;
		const created: FakeTerminal[] = [];
		const pool = createExternalInvocationTerminalPool({
			createTerminal: (_container, running) => {
				const term = new FakeTerminal(running);
				created.push(term);
				return term;
			},
		});
		const { api, emit } = createFakeApi({
			readOutput: () =>
				new Promise((resolve) => {
					resolveRead = resolve;
				}),
		});
		const outputStates: boolean[] = [];
		const container = makeMeasurableContainer();

		const handle = pool.attach({
			tabId: "tab-dedup",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container,
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
			onOutputChange: (hasOutput) => outputStates.push(hasOutput),
		});

		expect(outputStates).toEqual([false]);
		// 并发窗口内收到与快照尾部重叠的实时块 + 新增量块。
		emit("session-a", { sessionId: "session-a", type: "output", invocationId: "inv-1", chunk: "booting...ready" });
		emit("session-a", { sessionId: "session-a", type: "output", invocationId: "inv-1", chunk: "\nprompt>" });

		resolveRead?.({ head: "booting...", tail: "", discardedBytes: 0 });
		await Promise.resolve();
		await Promise.resolve();

		expect(created[0]?.writes).toEqual(["booting...", "ready", "\nprompt>"]);
		expect(outputStates).toEqual([false, true]);

		// 切走再切回：立即回报已有输出，避免重现「启动中…」遮罩。
		handle.detach();
		const reattachStates: boolean[] = [];
		pool.attach({
			tabId: "tab-dedup",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container: makeMeasurableContainer(),
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
			onOutputChange: (hasOutput) => reattachStates.push(hasOutput),
		});
		expect(reattachStates).toEqual([true]);
		pool.clear();
	});

	it("forwards terminal link activation to the current attach callback across detach and reattach without stale closures", () => {
		let capturedLinkHandler: TerminalLinkActivateHandler | undefined;
		const pool = createExternalInvocationTerminalPool({
			createTerminal: (_container, running, _active, onActivateLink) => {
				capturedLinkHandler = onActivateLink;
				return new FakeTerminal(running);
			},
		});
		const { api } = createFakeApi();
		const firstEvents: string[] = [];
		const secondEvents: string[] = [];

		const firstHandle = pool.attach({
			tabId: "tab-links",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container: makeMeasurableContainer(),
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
			onActivateLink: (target) => {
				firstEvents.push(target.kind === "file" ? target.path : target.url);
			},
		});

		capturedLinkHandler?.({ kind: "file", path: "README.md" }, {});
		expect(firstEvents).toEqual(["README.md"]);

		// 切走会话后，挂起期间不触发已卸载组件的回调。
		firstHandle.detach();
		capturedLinkHandler?.({ kind: "file", path: "ignored.md" }, {});
		expect(firstEvents).toEqual(["README.md"]);

		// 切回会话后，走最新挂载组件传入的回调，不再触发旧闭包。
		pool.attach({
			tabId: "tab-links",
			sessionId: "session-a",
			invocationId: "inv-1",
			status: "running",
			active: true,
			container: makeMeasurableContainer(),
			api,
			formatSeparator: () => "",
			formatTruncated: () => "",
			onActivateLink: (target) => {
				secondEvents.push(target.kind === "file" ? target.path : target.url);
			},
		});

		capturedLinkHandler?.({ kind: "file", path: "docs/plugins.md" }, {});
		expect(firstEvents).toEqual(["README.md"]);
		expect(secondEvents).toEqual(["docs/plugins.md"]);
		pool.clear();
	});
});
