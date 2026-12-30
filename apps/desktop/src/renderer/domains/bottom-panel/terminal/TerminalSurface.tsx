import { FitAddon } from "@xterm/addon-fit";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { pathBasename } from "@shared/lib/utils";
import { useAtom } from "jotai";
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	TERMINAL_APPEARANCE_DEFAULTS,
	type TerminalAppearanceSettings,
} from "../../../../shared/terminal-appearance";
import type { TerminalEventEnvelope } from "../../../../shared/terminal-ipc";
import { isWindowResizing, onWindowResizeEnd } from "../../../shared/lib/window-resize";
import { bottomPanelFocusRequestAtom } from "../registry/instance-atoms";
import { useBottomPanelInstance, useBottomPanelWorkspaceId } from "../registry/instance-context";
import { detectWebgl2Support, selectTerminalRenderer } from "./select-terminal-renderer";
import { claimTerminalLaunch, readTerminalLaunchPayload } from "./terminal-launch";
import { bindTerminalLinkProviders, createTerminalOscLinkHandler } from "./terminal-links";
import { buildTerminalTheme, createDocumentCssVariableReader } from "./terminal-theme";
import { TerminalQuickCommandsPopover } from "./TerminalQuickCommandsPopover";
import { useTerminalLinkAction } from "./useTerminalLinkAction";

/** xterm 自己的回滚历史；主进程那份尾部缓冲只负责补断连期间的输出，不是历史。 */
const SCROLLBACK = 5000;

/** 快照写盘的防抖窗口。输出一停就存，不跟着每一帧走。 */
const SNAPSHOT_DEBOUNCE_MS = 2000;

/** 快照只留最近这么多行：再多也没人翻，只是让每次写盘更贵。 */
const SNAPSHOT_SCROLLBACK = 1000;

type Status = "starting" | "running" | "exited" | "unavailable";

/**
 * 终端面板的内容组件。
 *
 * 这里是整个功能里唯一持有 xterm 实例的地方，因此不拆「连接层 / 展示层」：
 * xterm 是命令式 DOM 对象，它的生命周期、尺寸测量和 IPC 接线是同一件事，
 * 拆开只会让「谁在什么时候 fit」这个真正易错的点散到两个文件里。
 */
export function TerminalSurface(): JSX.Element {
	const { t } = useTranslation("chat");
	const handle = useBottomPanelInstance();
	const containerRef = useRef<HTMLDivElement | null>(null);
	const [status, setStatus] = useState<Status>("starting");
	const [message, setMessage] = useState<string | null>(null);
	const [degradedNoResize, setDegradedNoResize] = useState(false);
	const [reattached, setReattached] = useState(false);

	const { tabId, active } = handle;
	const workspaceId = useBottomPanelWorkspaceId();
	// 插件替用户开的终端带着要敲的命令和子目录；普通终端没有载荷，落在会话 cwd。
	const launch = useMemo(() => readTerminalLaunchPayload(handle.payload, handle.cwd), [handle.payload, handle.cwd]);
	const cwd = launch?.cwd ?? handle.cwd;
	const launchLabel = launch?.label;
	const onActivateLink = useTerminalLinkAction({
		cwd,
		workspaceCwd: handle.cwd,
		workspaceId,
	});
	const onActivateLinkRef = useRef(onActivateLink);
	onActivateLinkRef.current = onActivateLink;
	// effect 里要用到最新的 handle 方法，但不希望它们变化就重建终端。
	const handleRef = useRef(handle);
	handleRef.current = handle;
	const launchRef = useRef(launch);
	launchRef.current = launch;
	const activeRef = useRef(active);
	activeRef.current = active;
	/** 由建终端的 effect 填上；折叠期间跳过的尺寸变化靠它在展开后补一次。 */
	const refitRef = useRef<(() => void) | null>(null);
	const terminalRef = useRef<Terminal | null>(null);
	const activeTerminalIdRef = useRef<string | null>(null);
	const [focusRequest, setFocusRequest] = useAtom(bottomPanelFocusRequestAtom);

	useEffect(() => {
		const container = containerRef.current;
		if (!container || !cwd) return;

		let disposed = false;
		let terminalId: string | null = null;
		const cleanups: Array<() => void> = [];

		let terminalInstance: Terminal | null = null;
		const terminal = new Terminal({
			allowProposedApi: true,
			cursorBlink: true,
			fontSize: 12,
			fontFamily: getComputedStyle(container).getPropertyValue("--font-mono") || "monospace",
			lineHeight: 1.2,
			macOptionIsMeta: true,
			scrollback: SCROLLBACK,
			theme: buildTerminalTheme(createDocumentCssVariableReader(document.documentElement)),
			linkHandler: createTerminalOscLinkHandler(
				() => onActivateLinkRef.current,
				() => terminalInstance?.hasSelection() ?? false,
			),
		});
		terminalInstance = terminal;
		const fit = new FitAddon();
		terminal.loadAddon(fit);
		const serialize = new SerializeAddon();
		terminal.loadAddon(serialize);
		const linksDisposable = bindTerminalLinkProviders(terminal, () => onActivateLinkRef.current);
		cleanups.push(() => linksDisposable.dispose());
		const unicode = new Unicode11Addon();
		terminal.loadAddon(unicode);
		// 不开 unicode11 的话 CJK 宽度按 1 算，中文一多光标位置就全错。
		terminal.unicode.activeVersion = "11";
		terminal.open(container);
		terminalRef.current = terminal;
		cleanups.push(() => {
			if (terminalRef.current === terminal) terminalRef.current = null;
		});

		const renderer = selectTerminalRenderer({
			hasWebgl2: detectWebgl2Support(),
			hardwareAccelerated: true,
			isActiveLeaf: activeRef.current,
		});
		if (renderer === "webgl") {
			const webgl = new WebglAddon();
			// 丢上下文不处理的话整个终端永久黑屏，必须当场降级。
			// 释放 addon 时 xterm 自己会回到内置 DOM 渲染器，不必再补 canvas 渲染器。
			webgl.onContextLoss(() => webgl.dispose());
			terminal.loadAddon(webgl);
		}

		/** 只有容器有真实尺寸时才 fit：折叠时容器高度是 0，fit 会算出 0 行并抛。 */
		const fitIfMeasurable = (): { cols: number; rows: number } | null => {
			const rect = container.getBoundingClientRect();
			if (rect.width < 8 || rect.height < 8) return null;
			fit.fit();
			return { cols: terminal.cols, rows: terminal.rows };
		};

		let currentAppearance: TerminalAppearanceSettings = {};
		const defaultFontFamily = getComputedStyle(container).getPropertyValue("--font-mono") || "monospace";
		const applyAppearance = (settings: TerminalAppearanceSettings): void => {
			currentAppearance = settings;
			terminal.options.fontFamily = settings.fontFamily
				? `${settings.fontFamily}, ${defaultFontFamily}`
				: defaultFontFamily;
			terminal.options.fontSize = settings.fontSize ?? TERMINAL_APPEARANCE_DEFAULTS.fontSize;
			terminal.options.lineHeight = settings.lineHeight ?? TERMINAL_APPEARANCE_DEFAULTS.lineHeight;
			terminal.options.cursorBlink = settings.cursorBlink ?? TERMINAL_APPEARANCE_DEFAULTS.cursorBlink;
			terminal.options.theme = buildTerminalTheme(
				createDocumentCssVariableReader(document.documentElement),
				settings.palette,
			);
			refitRef.current?.();
		};

		const themeObserver = new MutationObserver(() => {
			terminal.options.theme = buildTerminalTheme(
				createDocumentCssVariableReader(document.documentElement),
				currentAppearance.palette,
			);
		});
		themeObserver.observe(document.documentElement, { attributeFilter: ["data-mode", "data-theme"] });
		cleanups.push(() => themeObserver.disconnect());

		const getAppearanceApi = window.vetta?.terminal?.getAppearance;
		if (getAppearanceApi) {
			void getAppearanceApi()
				.then((settings) => {
					if (!disposed) applyAppearance(settings);
				})
				.catch(() => undefined);
		}
		const onAppearanceChanged = window.vetta?.terminal?.onAppearanceChanged;
		if (onAppearanceChanged) {
			cleanups.push(
				onAppearanceChanged((settings) => {
					if (!disposed) applyAppearance(settings);
				}),
			);
		}

		let snapshotTimer: number | undefined;
		const flushSnapshot = (): void => {
			if (snapshotTimer !== undefined) {
				window.clearTimeout(snapshotTimer);
				snapshotTimer = undefined;
			}
			try {
				void window.vetta.terminal.saveSnapshot(tabId, serialize.serialize({ scrollback: SNAPSHOT_SCROLLBACK }));
			} catch {
				// 快照是尽力而为的：存不上只是下次回来终端是空的，不该影响使用。
			}
		};
		const scheduleSnapshot = (): void => {
			if (snapshotTimer !== undefined) window.clearTimeout(snapshotTimer);
			snapshotTimer = window.setTimeout(flushSnapshot, SNAPSHOT_DEBOUNCE_MS);
		};
		// 卸载与页面关闭都要补一次：防抖窗口内卸载会把最后一段输出丢掉。
		window.addEventListener("beforeunload", flushSnapshot);
		cleanups.push(() => {
			window.removeEventListener("beforeunload", flushSnapshot);
			flushSnapshot();
		});

		void (async () => {
			try {
				const size = fitIfMeasurable() ?? { cols: terminal.cols, rows: terminal.rows };
				const result = await window.vetta.terminal.open({
					cwd,
					cols: size.cols,
					rows: size.rows,
					sessionKey: tabId,
				});
				if (disposed) {
					if (window.vetta.terminal.detach) void window.vetta.terminal.detach(result.terminalId);
					else void window.vetta.terminal.close(result.terminalId);
					return;
				}
				terminalId = result.terminalId;
				activeTerminalIdRef.current = result.terminalId;
				setReattached(result.reattached === true);

				// 仅在新建 shell 时回放上次静态磁盘快照；无损接管守护进程里的活 PTY 时直接用 4 MiB 实时缓冲。
				if (!result.reattached) {
					const snapshot = await window.vetta.terminal.loadSnapshot(tabId);
					if (disposed) return;
					if (snapshot) {
						terminal.write(snapshot);
						terminal.writeln(`\r\n${t("bottomPanel.terminal.previousOutput")}`);
					}
				}
				if (result.replayTruncated) terminal.writeln(t("bottomPanel.terminal.replayTruncated"));
				if (result.replay) terminal.write(result.replay);
				if (result.degraded?.noResize) setDegradedNoResize(true);
				if (result.exited) {
					setStatus("exited");
					handleRef.current.setMeta({ status: "idle" });
					terminal.writeln(`\r\n${t("bottomPanel.terminal.exited", { code: result.exitCode ?? 0 })}`);
					flushSnapshot();
					return;
				}
				setStatus("running");

				cleanups.push(
					window.vetta.terminal.onEvent((envelope: TerminalEventEnvelope) => {
						if (envelope.terminalId !== terminalId) return;
						const event = envelope.event;
						if (event.kind === "data") {
							terminal.write(event.data);
							scheduleSnapshot();
							return;
						}
						if (event.kind === "state") {
							handleRef.current.setMeta({ status: event.busy ? "active" : "idle" });
							return;
						}
						if (event.kind === "exit") {
							setStatus("exited");
							handleRef.current.setMeta({ status: "idle" });
							handleRef.current.setCloseGuard(null);
							terminal.writeln(`\r\n${t("bottomPanel.terminal.exited", { code: event.exitCode ?? 0 })}`);
							flushSnapshot();
							return;
						}
						setMessage(event.message);
					}),
				);

				const inputSubscription = terminal.onData((data) => {
					if (terminalId) void window.vetta.terminal.write(terminalId, data);
				});
				cleanups.push(() => inputSubscription.dispose());

				const claimed = claimTerminalLaunch(launchRef.current);
				if (claimed) {
					handleRef.current.setPayload(claimed.payload);
					void window.vetta.terminal.write(result.terminalId, claimed.input);
				}

				// 有活进程时关闭要先确认；空闲时把守卫撤掉，免得每次关都问一遍。
				handleRef.current.setCloseGuard(async () => {
					if (!terminalId) return true;
					const foreground = await window.vetta.terminal.foregroundProcess(terminalId);
					if (!foreground) return true;
					return {
						title: t("bottomPanel.terminal.closeConfirm.title"),
						message: t("bottomPanel.terminal.closeConfirm.message", { process: foreground }),
						confirmLabel: t("bottomPanel.terminal.closeConfirm.confirm"),
						destructive: true,
					};
				});
			} catch (error) {
				if (disposed) return;
				setStatus("unavailable");
				setMessage(error instanceof Error ? error.message : String(error));
			}
		})();

		let lastCols = 0;
		let lastRows = 0;
		let fitFrame: number | null = null;
		const applyFit = (): void => {
			const size = fitIfMeasurable();
			if (!size || !terminalId) return;
			if (size.cols === lastCols && size.rows === lastRows) return;
			lastCols = size.cols;
			lastRows = size.rows;
			void window.vetta.terminal.resize(terminalId, size.cols, size.rows);
		};
		let pendingFitAfterWindowResize = false;
		const scheduleFit = (): void => {
			if (isWindowResizing()) {
				pendingFitAfterWindowResize = true;
				return;
			}
			if (fitFrame !== null) return;
			fitFrame = requestAnimationFrame(() => {
				fitFrame = null;
				applyFit();
			});
		};
		const unsubscribeWindowResizeEnd = onWindowResizeEnd(() => {
			if (!pendingFitAfterWindowResize) return;
			pendingFitAfterWindowResize = false;
			scheduleFit();
		});
		refitRef.current = applyFit;
		cleanups.push(() => {
			unsubscribeWindowResizeEnd();
			if (fitFrame !== null) {
				cancelAnimationFrame(fitFrame);
				fitFrame = null;
			}
			if (refitRef.current === applyFit) refitRef.current = null;
		});

		const observer = new ResizeObserver(scheduleFit);
		observer.observe(container);
		cleanups.push(() => observer.disconnect());

		return () => {
			disposed = true;
			for (const cleanup of cleanups) cleanup();
			if (terminalId && activeTerminalIdRef.current === terminalId) activeTerminalIdRef.current = null;
			// 卸载（切换会话、窗口重载、应用重启）走 detach 保留守护进程 PTY；显式关标签由 commitCloseTabs 调 closeBySessionKey 终止。
			if (terminalId) {
				if (window.vetta.terminal.detach) void window.vetta.terminal.detach(terminalId);
				else void window.vetta.terminal.close(terminalId);
			}
			terminal.dispose();
		};
	}, [cwd, tabId, t]);

	// 名字随 cwd 走：同一会话里开多个终端时，按目录区分比都叫「终端」有用。插件开的终端用它给的名字。
	useEffect(() => {
		const label = launchLabel ?? (cwd ? pathBasename(cwd) : "");
		handleRef.current.setMeta({ label: label || t("bottomPanel.terminal.title") });
	}, [cwd, launchLabel, tabId, t]);

	// 重新成为活动格时补一次 fit：折叠期间容器高度是 0，那段时间的尺寸变化都被跳过了。
	useEffect(() => {
		if (!active) return;
		const frame = requestAnimationFrame(() => refitRef.current?.());
		return () => cancelAnimationFrame(frame);
	}, [active]);

	// 头部终端入口点过来的：等自己真正可见（面板展开、是所在格子的活动 tab）再接焦点。
	// effect 在提交之后跑，此时 `hidden` 已经摘掉，可以同步 focus；不等 PTY——xterm 实例一建好就能接焦点。
	useEffect(() => {
		if (focusRequest !== tabId || !active) return;
		terminalRef.current?.focus();
		setFocusRequest(null);
	}, [focusRequest, tabId, active, setFocusRequest]);

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			{status === "running" ? (
				<div className="pointer-events-auto absolute right-2 top-1.5 z-10 flex items-center gap-1.5">
					{reattached ? (
						<span
							className="rounded-md border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-500 backdrop-blur-xs"
							title={t("bottomPanel.terminal.reattachedHint")}
						>
							{t("bottomPanel.terminal.reattachedBadge")}
						</span>
					) : null}
					<TerminalQuickCommandsPopover
						cwd={cwd}
						onSend={(payload) => {
							const id = activeTerminalIdRef.current;
							if (id) void window.vetta.terminal.write(id, payload);
						}}
						onAfterSend={() => terminalRef.current?.focus()}
					/>
				</div>
			) : null}
			{/* 内边距放在终端容器自己身上，而不是外面包一层留白：xterm 按容器尺寸算行列，
			    外边距会让面板底色在终端四周露出一圈，看着像终端没铺满。 */}
			<div ref={containerRef} className="min-h-0 flex-1 px-2 py-1.5" data-terminal-surface={tabId} />
			{status === "unavailable" ? (
				<p className="px-3 pb-2 text-[12px] text-destructive">
					{message ?? t("bottomPanel.terminal.unavailable")}
				</p>
			) : null}
			{degradedNoResize ? (
				<p className="px-3 pb-2 text-[11px] text-muted-foreground">{t("bottomPanel.terminal.noResize")}</p>
			) : null}
		</div>
	);
}
