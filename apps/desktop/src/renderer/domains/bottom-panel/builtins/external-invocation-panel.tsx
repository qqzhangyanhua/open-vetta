import { ExternalAgentMark } from "@shared/components/external-agent-mark/ExternalAgentMark";
import { Button } from "@shared/components/ui/button";
import { SegmentedControl } from "@shared/components/ui/segmented-control";
import { formatProgramStatusLabel, useProgramStatusLabels } from "@shared/lib/program-status-presentation";
import { cn } from "@shared/lib/utils";
import "@xterm/xterm/css/xterm.css";
import {
	bottomPanelStateAtomFamily,
	defaultConversationCwdAtom,
	dispatchBottomPanelAtomFamily,
	estimateExternalTerminalSize,
	EXTERNAL_INVOCATION_COMPONENT_ID,
	type ExternalInvocationPanelPayload,
	externalInvocationProgramStatusByInvocationAtom,
	findBottomPanelTab,
	formatExternalProjectLabel,
	isOpaqueSessionDirName,
	showToast,
} from "@shared/store/atoms";
import { getDefaultStore, useAtomValue, useSetAtom } from "jotai";
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalInvocationConversation } from "../../conversation/components/external-invocation/ExternalInvocationConversation";
import {
	useBottomPanelCompactHeaderActions,
	useBottomPanelFill,
	useBottomPanelInstance,
	useBottomPanelScopeKey,
	useBottomPanelWorkspaceId,
} from "../registry/instance-context";
import { TerminalQuickCommandsPopover } from "../terminal/TerminalQuickCommandsPopover";
import { useTerminalLinkAction } from "../terminal/useTerminalLinkAction";
import {
	type AttachedExternalInvocationTerminal,
	attachExternalInvocationTerminal,
} from "./external-invocation-terminal-pool";
import type { BottomPanelBuiltin } from "./types";

export const EXTERNAL_INVOCATION_PANEL_ID = EXTERNAL_INVOCATION_COMPONENT_ID;

/** 看原始终端，还是看对方会话记录整理成的对话（ADR-0201）。 */
type ExternalInvocationView = "terminal" | "conversation";

function readPayload(payload: unknown): ExternalInvocationPanelPayload | null {
	if (typeof payload !== "object" || payload === null || !("invocationId" in payload) || !("status" in payload)) {
		return null;
	}
	return payload as ExternalInvocationPanelPayload;
}

export function ExternalInvocationSurface(): JSX.Element {
	const { t } = useTranslation("chat");
	const programStatusLabels = useProgramStatusLabels();
	const handle = useBottomPanelInstance();
	const fill = useBottomPanelFill();
	const compactHeaderActions = useBottomPanelCompactHeaderActions();
	const scopeKey = useBottomPanelScopeKey();
	const workspaceId = useBottomPanelWorkspaceId();
	const onActivateLink = useTerminalLinkAction({
		cwd: handle.cwd,
		workspaceCwd: handle.cwd,
		workspaceId,
	});
	const onActivateLinkRef = useRef(onActivateLink);
	onActivateLinkRef.current = onActivateLink;
	const layout = useAtomValue(bottomPanelStateAtomFamily(scopeKey));
	const dispatchBottomPanel = useSetAtom(dispatchBottomPanelAtomFamily(scopeKey));
	const defaultConversationCwd = useAtomValue(defaultConversationCwdAtom);
	const programStatusesByInvocation = useAtomValue(externalInvocationProgramStatusByInvocationAtom);
	const payload = readPayload(findBottomPanelTab(layout.root, handle.tabId)?.tab.payload);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const attachedRef = useRef<AttachedExternalInvocationTerminal | null>(null);
	const handleRef = useRef(handle);
	handleRef.current = handle;
	const status = payload?.status ?? "finished";
	const invocationId = payload?.invocationId;
	const sessionId = payload?.sessionId;
	const externalSessionId = payload?.externalSessionId;
	const agentId = payload?.agentId;
	const agentLabel = payload?.agentLabel || t("externalInvocation.panel");
	const programStatus = status === "running" && invocationId ? programStatusesByInvocation.get(invocationId) : undefined;
	const [hasOutput, setHasOutput] = useState(status !== "running");
	const [restarting, setRestarting] = useState(false);
	const [view, setView] = useState<ExternalInvocationView>("terminal");
	const client = window.vetta?.externalInvocations;

	// 兼容旧持久化数据里的 UUID 子目录名：展示为可读项目名或省略原始 UUID。
	const projectLabel = useMemo(() => {
		const raw = payload?.projectLabel?.trim() ?? "";
		if (raw && !isOpaqueSessionDirName(raw)) return raw;
		if (handle.cwd) return formatExternalProjectLabel(handle.cwd, defaultConversationCwd);
		return "";
	}, [defaultConversationCwd, handle.cwd, payload?.projectLabel]);

	useEffect(() => {
		handleRef.current.setMeta({
			label: projectLabel ? `${agentLabel} · ${projectLabel}` : agentLabel,
			icon: agentId ? <ExternalAgentMark agentId={agentId} /> : undefined,
			status: status === "running" ? "active" : "idle",
		});
	}, [agentId, agentLabel, projectLabel, status]);

	useEffect(() => {
		if (status !== "running" || !invocationId) {
			handleRef.current.setCloseGuard(null);
			return;
		}
		handleRef.current.setCloseGuard(() => ({
			title: t("externalInvocation.closeConfirm.title"),
			message: t("externalInvocation.closeConfirm.message"),
			confirmLabel: t("externalInvocation.closeConfirm.confirm"),
			destructive: true,
		}));
		return () => handleRef.current.setCloseGuard(null);
	}, [invocationId, status, t]);

	useEffect(() => {
		const container = containerRef.current;
		const api = window.vetta?.externalInvocations;
		if (!container || !invocationId || !sessionId || !api) return;
		const attached = attachExternalInvocationTerminal({
			tabId: handle.tabId,
			sessionId,
			invocationId,
			externalSessionId,
			status,
			active: handle.active,
			container,
			api,
			formatSeparator: (ordinal, startedAt) =>
				t("externalInvocation.separator", {
					n: ordinal,
					time: startedAt,
					status: t("externalInvocation.status.running"),
				}),
			formatTruncated: (discardedBytes) => t("externalInvocation.truncated", { bytes: discardedBytes }),
			onOutputChange: setHasOutput,
			onActivateLink: (target, event) => onActivateLinkRef.current(target, event),
		});
		attachedRef.current = attached;
		return () => {
			if (attachedRef.current === attached) attachedRef.current = null;
			attached.detach();
		};
	}, [handle.tabId, sessionId, t]);

	useEffect(() => {
		attachedRef.current?.update({
			invocationId,
			externalSessionId,
			status,
			active: handle.active,
		});
	}, [externalSessionId, handle.active, invocationId, status]);

	useEffect(() => {
		if (!handle.active || view !== "terminal") return;
		const frame = requestAnimationFrame(() => {
			attachedRef.current?.refit();
			if (fill && status === "running") attachedRef.current?.focus();
		});
		return () => cancelAnimationFrame(frame);
	}, [fill, handle.active, status, view]);

	const handleRestart = (): void => {
		const api = window.vetta?.externalInvocations;
		const cwd = handle.cwd;
		if (!api || !sessionId || !cwd || !agentId || restarting || status === "running") return;
		setRestarting(true);
		const size = estimateExternalTerminalSize();
		const resumeId = externalSessionId ?? null;
		void api
			.start({
				sessionId,
				cwd,
				prompt: "",
				agentId,
				externalSessionId: resumeId,
				newSession: !resumeId,
				...(size ? { cols: size.cols, rows: size.rows } : {}),
			})
			.then(({ invocationId: nextInvocationId }) => {
				// running 事件可能早于 start() 返回先到达，并已为新 invocationId 创建或复用标签：
				// 若已另开新标签，直接激活新标签并关掉当前旧死标签，避免同一进程挂出两个重复标签。
				const latestRoot = getDefaultStore().get(bottomPanelStateAtomFamily(scopeKey)).root;
				const openedElsewhere = findBottomPanelTab(latestRoot, nextInvocationId);
				if (openedElsewhere && openedElsewhere.tab.tabId !== handleRef.current.tabId) {
					dispatchBottomPanel({ type: "activate-tab", tabId: openedElsewhere.tab.tabId });
					dispatchBottomPanel({ type: "close-tab", tabId: handleRef.current.tabId });
					return;
				}
				if (!resumeId) attachedRef.current?.clear();
				setHasOutput(false);
				handleRef.current.setPayload({
					...(payload ?? { invocationId: nextInvocationId, status: "running" }),
					invocationId: nextInvocationId,
					status: "running",
					agentId,
					agentLabel,
					projectLabel,
					sessionId,
					externalSessionId: resumeId,
					exitCode: null,
					failed: false,
					failureReason: null,
				});
			})
			.catch(() => {
				showToast({
					variant: "error",
					message: t("externalInvocation.startFailed", { agent: agentLabel }),
				});
			})
			.finally(() => {
				setRestarting(false);
			});
	};

	const failed = status !== "running" && (payload?.failed === true || (payload?.exitCode ?? 0) !== 0);
	const statusBadgeText =
		status === "running"
			? programStatus
				? formatProgramStatusLabel(programStatus, programStatusLabels)
				: hasOutput
					? t("externalInvocation.status.running")
					: t("externalInvocation.status.starting")
			: failed
				? payload?.exitCode !== null && payload?.exitCode !== undefined
					? `${t("externalInvocation.status.failed")} · ${t("externalInvocation.exitCode", { code: payload.exitCode })}`
					: t("externalInvocation.status.failed")
				: t("externalInvocation.status.completed");

	const statusBadgeClass =
		status === "running"
			? programStatus
				? programStatus.state === "blocked"
					? "bg-amber-500/15 text-amber-400"
					: programStatus.state === "working"
						? "bg-emerald-500/15 text-emerald-400"
						: programStatus.state === "error"
							? "bg-destructive/15 text-destructive"
							: "bg-muted text-muted-foreground"
				: hasOutput
					? "bg-emerald-500/15 text-emerald-400"
					: "bg-amber-500/15 text-amber-400"
			: failed
				? "bg-destructive/15 text-destructive"
				: "bg-muted text-muted-foreground";

	const liveStatusMessage = status === "running" ? programStatus?.message : undefined;
	const canRestart = status !== "running" && Boolean(agentId && sessionId && handle.cwd);

	const showSeparateAgentLabel = !compactHeaderActions || !projectLabel;

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div
				data-external-compact-bar={compactHeaderActions ? "true" : undefined}
				className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-card/30 px-2.5 text-[11px]"
			>
				<div className="flex min-w-0 items-center gap-2">
					{agentId ? <ExternalAgentMark agentId={agentId} /> : null}
					{showSeparateAgentLabel ? <span className="truncate font-medium text-foreground">{agentLabel}</span> : null}
					{projectLabel ? (
						<span className={cn("truncate", showSeparateAgentLabel ? "text-muted-foreground" : "font-medium text-foreground")}>
							{projectLabel}
						</span>
					) : null}
					<span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium", statusBadgeClass)}>
						{statusBadgeText}
					</span>
					{liveStatusMessage ? (
						<span className="min-w-0 truncate text-muted-foreground" title={liveStatusMessage}>
							{liveStatusMessage}
						</span>
					) : null}
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<SegmentedControl
						items={[
							{
								key: "terminal",
								label: t("externalInvocation.conversation.showTerminal"),
								icon: "icon-[solar--monitor-linear]",
							},
							{
								key: "conversation",
								label: t("externalInvocation.conversation.showConversation"),
								icon: "icon-[solar--chat-round-line-linear]",
							},
						]}
						value={view}
						onChange={setView}
					/>
					{view === "terminal" ? (
						status === "running" && invocationId ? (
							<TerminalQuickCommandsPopover
								cwd={handle.cwd}
								compact
								onSend={(data) => {
									void window.vetta?.externalInvocations?.writeInput(invocationId, data);
								}}
								onAfterSend={() => attachedRef.current?.focus()}
							/>
						) : (
							<>
								{canRestart ? (
									<Button variant="ghost" size="xs" disabled={restarting} onClick={handleRestart}>
										<span
											aria-hidden
											className={cn(
												"h-3.5 w-3.5",
												restarting
													? "icon-[solar--refresh-linear] animate-spin"
													: "icon-[solar--restart-linear]",
											)}
										/>
										{externalSessionId ? t("externalInvocation.resumeRun") : t("externalInvocation.restart")}
									</Button>
								) : null}
								<Button variant="ghost" size="xs" onClick={() => attachedRef.current?.clear()}>
									<span aria-hidden className="icon-[solar--trash-bin-minimalistic-linear] h-3.5 w-3.5" />
									{t("externalInvocation.clear")}
								</Button>
							</>
						)
					) : null}
					{compactHeaderActions ? (
						<>
							<span aria-hidden className="mx-0.5 h-3.5 w-px bg-border/60" />
							<div className="flex shrink-0 items-center gap-0.5">{compactHeaderActions}</div>
						</>
					) : null}
				</div>
			</div>
			<div className="relative flex min-h-0 flex-1 flex-col">
				{/* 切到对话时终端只是藏起来：对方还在里面跑，切回来接着看。 */}
				<div ref={containerRef} className={cn("min-h-0 flex-1 px-2.5 py-1.5", view !== "terminal" && "hidden")} />
				{view === "conversation" && client && sessionId && invocationId ? (
					<ExternalInvocationConversation
						key={invocationId}
						client={client}
						sessionId={sessionId}
						invocationId={invocationId}
						agentLabel={agentLabel}
						cwd={handle.cwd}
					/>
				) : null}
				{view === "terminal" && status === "running" && !hasOutput ? (
					<div
						role="status"
						aria-live="polite"
						className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-[12px] text-muted-foreground"
					>
						<span aria-hidden className="icon-[solar--refresh-linear] h-4 w-4 animate-spin" />
						<span>{t("externalInvocation.starting", { agent: agentLabel })}</span>
					</div>
				) : null}
			</div>
		</div>
	);
}

export const externalInvocationPanelBuiltin: BottomPanelBuiltin = {
	id: EXTERNAL_INVOCATION_PANEL_ID,
	order: 1,
	icon: "icon-[solar--monitor-linear]",
	labelKey: "externalInvocation.panel",
	omitFromAddMenu: true,
	component: ExternalInvocationSurface,
};
