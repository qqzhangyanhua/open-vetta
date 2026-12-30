import type { DesktopExternalInvocationEvent, DesktopExternalInvocationsApi } from "@preload/api";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { isWindowResizing, onWindowResizeEnd } from "../../../shared/lib/window-resize";
import { detectWebgl2Support, selectTerminalRenderer } from "../terminal/select-terminal-renderer";
import {
	bindTerminalLinkProviders,
	createTerminalOscLinkHandler,
	type TerminalLinkActivateHandler,
} from "../terminal/terminal-links";
import { buildTerminalTheme, createDocumentCssVariableReader } from "../terminal/terminal-theme";

const SCROLLBACK = 5000;
export const DEFAULT_MAX_EXTERNAL_TERMINALS = 6;

export interface ExternalInvocationTerminalInstance {
	readonly cols: number;
	readonly rows: number;
	cursorBlink: boolean;
	setTheme(theme: ReturnType<typeof buildTerminalTheme>): void;
	open(container: HTMLElement): void;
	fit(): void;
	write(data: string): void;
	writeln(data: string): void;
	clear(): void;
	focus(): void;
	onData(listener: (data: string) => void): { dispose(): void };
	dispose(): void;
}

export interface ExternalInvocationTerminalAttachOptions {
	readonly tabId: string;
	readonly sessionId: string;
	readonly invocationId: string;
	readonly externalSessionId?: string | null;
	readonly status: "running" | "finished";
	readonly active: boolean;
	readonly container: HTMLElement;
	readonly api: DesktopExternalInvocationsApi;
	readonly formatSeparator: (ordinal: number, startedAt: string) => string;
	readonly formatTruncated: (discardedBytes: number) => string;
	readonly onOutputChange?: (hasOutput: boolean) => void;
	readonly onActivateLink?: TerminalLinkActivateHandler;
}

export interface AttachedExternalInvocationTerminal {
	refit(): void;
	focus(): void;
	clear(): void;
	update(patch: {
		readonly invocationId?: string;
		readonly externalSessionId?: string | null;
		readonly status?: "running" | "finished";
		readonly active?: boolean;
		readonly onActivateLink?: TerminalLinkActivateHandler;
	}): void;
	detach(): void;
}

export interface ExternalInvocationTerminalPoolDeps {
	readonly maxCached?: number;
	readonly createTerminal?: (
		container: HTMLElement,
		running: boolean,
		active: boolean,
		onActivateLink?: TerminalLinkActivateHandler,
	) => ExternalInvocationTerminalInstance;
}

interface PooledEntry {
	readonly tabId: string;
	readonly sessionId: string;
	readonly host: HTMLDivElement;
	readonly terminal: ExternalInvocationTerminalInstance;
	readonly api: DesktopExternalInvocationsApi;
	readonly seenInvocations: Set<string>;
	invocationId: string;
	externalSessionId: string | null | undefined;
	status: "running" | "finished";
	active: boolean;
	hasOutput: boolean;
	attachedContainer: HTMLElement | null;
	lastCols: number;
	lastRows: number;
	fitFrame: number | null;
	pendingFitAfterWindowResize: boolean;
	resizeObserver: ResizeObserver | null;
	unsubscribeWindowResizeEnd: (() => void) | null;
	formatSeparator: (ordinal: number, startedAt: string) => string;
	formatTruncated: (discardedBytes: number) => string;
	onOutputChange?: (hasOutput: boolean) => void;
	readonly linkHandlerRef: { current?: TerminalLinkActivateHandler };
	readonly disposeBase: () => void;
}

/** 去除 readOutput 快照末尾与排队 live 事件头部可能重叠的片段，防止并发窗口内重复写入。 */
function trimOverlapWithSaved(saved: string, queuedChunk: string): string {
	if (!saved || !queuedChunk) return queuedChunk;
	if (saved.endsWith(queuedChunk)) return "";
	const maxCheck = Math.min(saved.length, queuedChunk.length);
	for (let length = maxCheck; length > 0; length -= 1) {
		if (saved.endsWith(queuedChunk.slice(0, length))) {
			return queuedChunk.slice(length);
		}
	}
	return queuedChunk;
}

function createXtermInstance(
	container: HTMLElement,
	running: boolean,
	active: boolean,
	onActivateLink?: TerminalLinkActivateHandler,
): ExternalInvocationTerminalInstance {
	let terminalRef: Terminal | null = null;
	const terminal = new Terminal({
		allowProposedApi: true,
		cursorBlink: running,
		fontSize: 12,
		fontFamily: getComputedStyle(container).getPropertyValue("--font-mono") || "monospace",
		lineHeight: 1.2,
		macOptionIsMeta: true,
		scrollback: SCROLLBACK,
		convertEol: true,
		theme: buildTerminalTheme(createDocumentCssVariableReader(document.documentElement)),
		linkHandler: createTerminalOscLinkHandler(
			() => onActivateLink,
			() => terminalRef?.hasSelection() ?? false,
		),
	});
	terminalRef = terminal;
	const fit = new FitAddon();
	terminal.loadAddon(fit);
	const linksDisposable = bindTerminalLinkProviders(terminal, () => onActivateLink);
	const unicode = new Unicode11Addon();
	terminal.loadAddon(unicode);
	terminal.unicode.activeVersion = "11";

	let webgl: WebglAddon | null = null;
	const loadWebglIfSupported = (): void => {
		const renderer = selectTerminalRenderer({
			hasWebgl2: detectWebgl2Support(),
			hardwareAccelerated: true,
			isActiveLeaf: active,
		});
		if (renderer !== "webgl") return;
		try {
			webgl = new WebglAddon();
			webgl.onContextLoss(() => {
				webgl?.dispose();
				webgl = null;
			});
			terminal.loadAddon(webgl);
		} catch {
			webgl = null;
		}
	};

	return {
		get cols() {
			return terminal.cols;
		},
		get rows() {
			return terminal.rows;
		},
		get cursorBlink() {
			return Boolean(terminal.options.cursorBlink);
		},
		set cursorBlink(value: boolean) {
			terminal.options.cursorBlink = value;
		},
		setTheme(theme) {
			terminal.options.theme = theme;
		},
		open(host) {
			terminal.open(host);
			loadWebglIfSupported();
		},
		fit() {
			fit.fit();
		},
		write(data) {
			terminal.write(data);
		},
		writeln(data) {
			terminal.writeln(data);
		},
		clear() {
			terminal.clear();
		},
		focus() {
			terminal.focus();
		},
		onData(listener) {
			return terminal.onData(listener);
		},
		dispose() {
			linksDisposable.dispose();
			webgl?.dispose();
			webgl = null;
			terminal.dispose();
		},
	};
}

/**
 * 外部智能体终端的跨会话保活池（参考 Orca 的 Decoupled Pane Lifecycle）：
 *
 * 切到别的会话时只从 DOM 摘下并暂停布局观察，不销毁 xterm 实例和后台事件订阅；
 * 切回来直接把原宿主节点挂回容器并 refit，实现零重建、零闪烁、不丢光标与滚动缓冲。
 * 运行中的外部调用永不淘汰；仅在显式关闭 tab 或超出上限时回收最久未用的已结束终端。
 */
export function createExternalInvocationTerminalPool(deps: ExternalInvocationTerminalPoolDeps = {}) {
	const maxCached = deps.maxCached ?? DEFAULT_MAX_EXTERNAL_TERMINALS;
	const createTerminal = deps.createTerminal ?? createXtermInstance;
	const entries = new Map<string, PooledEntry>();

	function touch(tabId: string, entry: PooledEntry): void {
		entries.delete(tabId);
		entries.set(tabId, entry);
	}

	function teardownMountListeners(entry: PooledEntry): void {
		entry.resizeObserver?.disconnect();
		entry.resizeObserver = null;
		entry.unsubscribeWindowResizeEnd?.();
		entry.unsubscribeWindowResizeEnd = null;
		if (entry.fitFrame !== null) {
			cancelAnimationFrame(entry.fitFrame);
			entry.fitFrame = null;
		}
		entry.pendingFitAfterWindowResize = false;
	}

	function disposeEntry(tabId: string): void {
		const entry = entries.get(tabId);
		if (!entry) return;
		entries.delete(tabId);
		teardownMountListeners(entry);
		entry.attachedContainer = null;
		entry.host.remove();
		entry.disposeBase();
	}

	function evictOverflow(): void {
		if (entries.size <= maxCached) return;
		for (const [tabId, entry] of entries) {
			if (entries.size <= maxCached) break;
			if (entry.attachedContainer !== null || entry.status === "running") continue;
			disposeEntry(tabId);
		}
	}

	function applyFit(entry: PooledEntry): void {
		const container = entry.attachedContainer;
		if (!container || !entry.host.isConnected) return;
		const rect = container.getBoundingClientRect();
		if (rect.width < 8 || rect.height < 8) return;
		try {
			entry.terminal.fit();
		} catch {
			return;
		}
		const cols = entry.terminal.cols;
		const rows = entry.terminal.rows;
		if (cols === entry.lastCols && rows === entry.lastRows) return;
		entry.lastCols = cols;
		entry.lastRows = rows;
		if (entry.invocationId) void entry.api.resize(entry.invocationId, cols, rows);
	}

	function scheduleFit(entry: PooledEntry): void {
		if (isWindowResizing()) {
			entry.pendingFitAfterWindowResize = true;
			return;
		}
		if (entry.fitFrame !== null) return;
		entry.fitFrame = requestAnimationFrame(() => {
			entry.fitFrame = null;
			applyFit(entry);
		});
	}

	function createEntry(options: ExternalInvocationTerminalAttachOptions): PooledEntry {
		const host = document.createElement("div");
		host.className = "h-full w-full";
		options.container.appendChild(host);
		const linkHandlerRef: { current?: TerminalLinkActivateHandler } = { current: options.onActivateLink };
		const terminal = createTerminal(
			options.container,
			options.status === "running",
			options.active,
			(target, event) => linkHandlerRef.current?.(target, event),
		);
		terminal.open(host);

		const seenInvocations = new Set<string>([options.invocationId]);
		let disposed = false;
		let replayed = false;
		const bufferedLiveEvents: DesktopExternalInvocationEvent[] = [];

		const themeObserver =
			typeof MutationObserver !== "undefined"
				? new MutationObserver(() => {
						terminal.setTheme(buildTerminalTheme(createDocumentCssVariableReader(document.documentElement)));
					})
				: null;
		themeObserver?.observe(document.documentElement, { attributeFilter: ["data-mode", "data-theme"] });

		const entry: PooledEntry = {
			tabId: options.tabId,
			sessionId: options.sessionId,
			host,
			terminal,
			api: options.api,
			seenInvocations,
			invocationId: options.invocationId,
			externalSessionId: options.externalSessionId,
			status: options.status,
			active: options.active,
			hasOutput: false,
			attachedContainer: options.container,
			lastCols: 0,
			lastRows: 0,
			fitFrame: null,
			pendingFitAfterWindowResize: false,
			resizeObserver: null,
			unsubscribeWindowResizeEnd: null,
			formatSeparator: options.formatSeparator,
			formatTruncated: options.formatTruncated,
			onOutputChange: options.onOutputChange,
			linkHandlerRef,
			disposeBase: () => {
				disposed = true;
				linkHandlerRef.current = undefined;
				themeObserver?.disconnect();
				inputSubscription.dispose();
				unsubscribe();
				terminal.dispose();
			},
		};

		const markHasOutput = (value: boolean): void => {
			if (entry.hasOutput === value) return;
			entry.hasOutput = value;
			entry.onOutputChange?.(value);
		};

		const applyLiveEvent = (event: DesktopExternalInvocationEvent): void => {
			if (disposed) return;
			const sameSession = Boolean(event.externalSessionId) && event.externalSessionId === entry.externalSessionId;
			if (event.invocationId !== entry.invocationId && !sameSession) return;
			if (event.externalSessionId) entry.externalSessionId = event.externalSessionId;
			if (event.type === "running") {
				entry.status = "running";
				entry.terminal.cursorBlink = true;
				if (event.invocationId !== entry.invocationId) {
					entry.invocationId = event.invocationId;
					entry.lastCols = 0;
					entry.lastRows = 0;
				}
				if (!entry.seenInvocations.has(event.invocationId)) {
					entry.seenInvocations.add(event.invocationId);
					entry.terminal.writeln(`\r\n${entry.formatSeparator(event.ordinal ?? 1, event.startedAt ?? "")}`);
				}
				return;
			}
			if (event.type === "completed" || event.type === "failed" || event.type === "interrupted") {
				entry.status = "finished";
				entry.terminal.cursorBlink = false;
				return;
			}
			if (event.type === "output" && event.chunk) {
				entry.terminal.write(event.chunk);
				markHasOutput(true);
				return;
			}
			if (event.type === "truncated") {
				entry.terminal.writeln(`\r\n${entry.formatTruncated(event.discardedBytes ?? 0)}`);
				markHasOutput(true);
			}
		};

		const unsubscribe = options.api.subscribe(options.sessionId, (event) => {
			if (disposed) return;
			if (!replayed) {
				// 回放尚未完成期间到达的实时事件先排队，避免丢帧或乱序。
				bufferedLiveEvents.push(event);
				return;
			}
			applyLiveEvent(event);
		});

		void options.api
			.readOutput(options.sessionId, options.invocationId)
			.then((saved) => {
				if (disposed) return;
				let savedTail = "";
				if (saved) {
					if (saved.head) {
						terminal.write(saved.head);
						markHasOutput(true);
					}
					if (saved.discardedBytes > 0) {
						terminal.writeln(`\r\n${entry.formatTruncated(saved.discardedBytes)}`);
						markHasOutput(true);
					}
					if (saved.tail) {
						terminal.write(saved.tail);
						markHasOutput(true);
					}
					savedTail = saved.tail || saved.head;
				}
				replayed = true;
				const queued = bufferedLiveEvents.splice(0);
				let dedupPending = savedTail.length > 0;
				for (const event of queued) {
					if (
						dedupPending &&
						event.type === "output" &&
						event.chunk &&
						event.invocationId === entry.invocationId
					) {
						const trimmed = trimOverlapWithSaved(savedTail, event.chunk);
						dedupPending = false;
						if (trimmed.length === 0) continue;
						applyLiveEvent({ ...event, chunk: trimmed });
						continue;
					}
					applyLiveEvent(event);
				}
			})
			.catch(() => {
				if (disposed) return;
				replayed = true;
				const queued = bufferedLiveEvents.splice(0);
				for (const event of queued) applyLiveEvent(event);
			});

		const inputSubscription = terminal.onData((data) => {
			if (disposed || entry.status !== "running" || !entry.invocationId) return;
			void options.api.writeInput(entry.invocationId, data);
		});

		return entry;
	}

	function attach(options: ExternalInvocationTerminalAttachOptions): AttachedExternalInvocationTerminal {
		let entry = entries.get(options.tabId);
		if (entry && entry.sessionId !== options.sessionId) {
			disposeEntry(options.tabId);
			entry = undefined;
		}
		if (!entry) {
			entry = createEntry(options);
		} else {
			teardownMountListeners(entry);
			const invocationChanged = entry.invocationId !== options.invocationId;
			entry.invocationId = options.invocationId;
			entry.externalSessionId = options.externalSessionId;
			entry.status = options.status;
			entry.active = options.active;
			entry.formatSeparator = options.formatSeparator;
			entry.formatTruncated = options.formatTruncated;
			entry.onOutputChange = options.onOutputChange;
			entry.linkHandlerRef.current = options.onActivateLink;
			if (invocationChanged) {
				entry.lastCols = 0;
				entry.lastRows = 0;
			}
			entry.terminal.cursorBlink = options.status === "running";
			entry.attachedContainer = options.container;
			if (entry.host.parentElement !== options.container) {
				options.container.appendChild(entry.host);
			}
		}
		touch(options.tabId, entry);
		entry.onOutputChange?.(entry.hasOutput);

		const boundEntry = entry;
		if (typeof ResizeObserver !== "undefined") {
			const observer = new ResizeObserver(() => scheduleFit(boundEntry));
			observer.observe(options.container);
			boundEntry.resizeObserver = observer;
		}
		boundEntry.unsubscribeWindowResizeEnd = onWindowResizeEnd(() => {
			if (!boundEntry.pendingFitAfterWindowResize) return;
			boundEntry.pendingFitAfterWindowResize = false;
			scheduleFit(boundEntry);
		});
		applyFit(boundEntry);
		evictOverflow();

		return {
			refit() {
				applyFit(boundEntry);
			},
			focus() {
				boundEntry.terminal.focus();
			},
			clear() {
				boundEntry.terminal.clear();
				if (boundEntry.hasOutput) {
					boundEntry.hasOutput = false;
					boundEntry.onOutputChange?.(false);
				}
			},
			update(patch) {
				const invocationChanged =
					patch.invocationId !== undefined && patch.invocationId !== boundEntry.invocationId;
				if (patch.invocationId !== undefined) boundEntry.invocationId = patch.invocationId;
				if (patch.externalSessionId !== undefined) boundEntry.externalSessionId = patch.externalSessionId;
				if (patch.status !== undefined) {
					boundEntry.status = patch.status;
					boundEntry.terminal.cursorBlink = patch.status === "running";
				}
				if (patch.active !== undefined) boundEntry.active = patch.active;
				if (patch.onActivateLink !== undefined) boundEntry.linkHandlerRef.current = patch.onActivateLink;
				if (invocationChanged) {
					boundEntry.lastCols = 0;
					boundEntry.lastRows = 0;
					if (boundEntry.status === "running" && boundEntry.hasOutput) {
						boundEntry.hasOutput = false;
						boundEntry.onOutputChange?.(false);
					}
					applyFit(boundEntry);
				}
			},
			detach() {
				if (boundEntry.attachedContainer !== options.container) return;
				teardownMountListeners(boundEntry);
				boundEntry.attachedContainer = null;
				boundEntry.onOutputChange = undefined;
				boundEntry.linkHandlerRef.current = undefined;
				boundEntry.host.remove();
				evictOverflow();
			},
		};
	}

	return {
		attach,
		release(tabId: string): void {
			disposeEntry(tabId);
		},
		clear(): void {
			for (const tabId of [...entries.keys()]) disposeEntry(tabId);
		},
		size(): number {
			return entries.size;
		},
		has(tabId: string): boolean {
			return entries.has(tabId);
		},
	};
}

const sharedExternalInvocationTerminalPool = createExternalInvocationTerminalPool();

export function attachExternalInvocationTerminal(
	options: ExternalInvocationTerminalAttachOptions,
): AttachedExternalInvocationTerminal {
	return sharedExternalInvocationTerminalPool.attach(options);
}

export function releaseExternalInvocationTerminal(tabId: string): void {
	sharedExternalInvocationTerminalPool.release(tabId);
}

export function clearExternalInvocationTerminalPool(): void {
	sharedExternalInvocationTerminalPool.clear();
}
