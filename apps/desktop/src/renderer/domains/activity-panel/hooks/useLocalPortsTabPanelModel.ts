import type { LocalAdvertisedUrl, LocalListeningPort } from "@preload/api-types/local-ports";
import {
	backgroundTasksBySessionAtom,
	getBackgroundTasksForSession,
	openUrlInActivityWorkspaceAtom,
} from "@shared/store/atoms";
import { parseProjectLocation } from "@vetta/ssh-transport/project-uri";
import type { PortScanState } from "@vetta-org/theme-ui/activity";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
	LocalPortRowViewItem,
	LocalPortsTabPanelViewLabels,
	LocalPortsTabPanelViewProps,
} from "../components/LocalPortsTabPanelView";
import { useActivityRuntimeIds, useActivityWorkspace } from "../registry/context";
import { detectPortsInOutput } from "../services/detect-ports-in-output";
import { isLocalCwdInside } from "../services/local-path-scope";
import { collectRuntimeItems } from "../services/runtime-scope";
import { useLocalAdvertisedUrls, useLocalProjectCwd } from "./useLocalAdvertisedUrls";
import { displayProcessName } from "./usePortsTabPanelModel";

const COPIED_FEEDBACK_MS = 1_500;
const RELATIVE_TIME_TICK_MS = 30_000;
const EPHEMERAL_PORT_FLOOR = 32768;
const PUBLIC_BIND_ADDRESSES = new Set(["*", "0.0.0.0", "::", "[::]"]);

function formatStartedAgo(startedAt: number, now: number, locale: string | undefined, justNow: string): string {
	const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
	if (seconds < 60) return justNow;
	const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" });
	if (seconds < 3600) return format.format(-Math.floor(seconds / 60), "minute");
	if (seconds < 86_400) return format.format(-Math.floor(seconds / 3600), "hour");
	return format.format(-Math.floor(seconds / 86_400), "day");
}

function formatOpenUrl(port: LocalListeningPort, advertised?: LocalAdvertisedUrl): string {
	if (advertised?.url) return advertised.url;
	if (port.advertisedUrl) return port.advertisedUrl;
	const protocol = port.protocol === "https" ? "https" : "http";
	const host = port.connectHost.includes(":") ? `[${port.connectHost}]` : port.connectHost;
	const omitPort = (protocol === "http" && port.port === 80) || (protocol === "https" && port.port === 443);
	return `${protocol}://${host}${omitPort ? "" : `:${port.port}`}`;
}

function formatDisplayAddress(openUrl: string): string {
	return openUrl.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

/**
 * 本机项目 / Worktree 端口面板连接层。
 * 融合三路信号：跨平台系统端口扫描（含 cwd/命令行归属）、主进程终端/外部智能体 URL 嗅探，以及后台任务输出。
 */
export function useLocalPortsTabPanelModel(): LocalPortsTabPanelViewProps {
	const { t, i18n } = useTranslation(["chat", "common"]);
	const workspace = useActivityWorkspace();
	const localCwd = useLocalProjectCwd(workspace.cwd);
	const advertisedUrls = useLocalAdvertisedUrls(localCwd);
	const runtimeIds = useActivityRuntimeIds();
	const backgroundTasksMap = useAtomValue(backgroundTasksBySessionAtom);
	const openUrlInWorkspace = useSetAtom(openUrlInActivityWorkspaceAtom);

	const [listeners, setListeners] = useState<readonly LocalListeningPort[]>([]);
	const [scanState, setScanState] = useState<PortScanState>("loading");
	const [scanError, setScanError] = useState<string | undefined>(undefined);
	const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
	const [copiedPort, setCopiedPort] = useState<number | undefined>(undefined);
	const [terminatingPort, setTerminatingPort] = useState<number | undefined>(undefined);
	const [stubbornPids, setStubbornPids] = useState<ReadonlySet<number>>(() => new Set());
	const [now, setNow] = useState(() => Date.now());
	const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scanGeneration = useRef(0);

	const runScan = useCallback(async () => {
		const api = window.vetta?.localPorts;
		if (!localCwd || !api) {
			setListeners([]);
			setScanState("ready");
			return;
		}
		const generation = ++scanGeneration.current;
		setScanState("loading");
		try {
			const scan = await api.scan(localCwd);
			if (generation !== scanGeneration.current) return;
			setListeners(scan.ports);
			setScanState(scan.tool === "none" ? "unsupported" : "ready");
			setScanError(undefined);
		} catch (error) {
			if (generation !== scanGeneration.current) return;
			setListeners([]);
			setScanState("failed");
			setScanError(error instanceof Error ? error.message : String(error));
		}
	}, [localCwd]);

	// 首次进入和工作区切换时扫描；当终端嗅探列表变化时也顺带重扫以补全进程名与 PID。
	useEffect(() => {
		void runScan();
		const api = window.vetta?.localPorts;
		if (!localCwd || !api) return;
		return api.onAdvertisedUrlsChanged(() => {
			void runScan();
		});
	}, [localCwd, runScan]);

	useEffect(() => () => clearTimeout(copiedTimer.current), []);

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), RELATIVE_TIME_TICK_MS);
		return () => clearInterval(timer);
	}, []);

	/** 本机后台任务输出中识别到的端口（与当前项目/Worktree 归属匹配）。 */
	const taskPorts = useMemo(() => {
		if (!localCwd) return new Map<number, number>();
		const tasks = collectRuntimeItems(runtimeIds, (runtimeId) =>
			getBackgroundTasksForSession(backgroundTasksMap, runtimeId),
		);
		const detected = new Map<number, number>();
		for (const task of tasks) {
			const location = parseProjectLocation(task.cwd);
			if (location.kind !== "local" || !isLocalCwdInside(location.path, localCwd)) continue;
			for (const port of detectPortsInOutput(task.tail)) {
				if (!detected.has(port)) detected.set(port, task.startedAt);
			}
		}
		return detected;
	}, [backgroundTasksMap, localCwd, runtimeIds]);

	const rows = useMemo((): LocalPortRowViewItem[] => {
		const advertisedByPort = new Map<number, LocalAdvertisedUrl>();
		for (const item of advertisedUrls) {
			if (!advertisedByPort.has(item.port)) advertisedByPort.set(item.port, item);
		}

		const byPort = new Map<number, LocalPortRowViewItem>();
		const sourceLabelFor = (
			kind: LocalListeningPort["advertisedSourceKind"] | undefined,
			label: string | undefined,
			attribution: LocalListeningPort["attribution"],
			fromTask: boolean,
		): string | undefined => {
			if (kind === "external-invocation") return label || t("activityPanel.ports.sourceExternalFallback");
			if (kind === "terminal") return t("activityPanel.ports.sourceTerminal");
			if (fromTask) return t("activityPanel.ports.fromOutput");
			if (attribution === "command") return t("activityPanel.ports.sourceCommand");
			return undefined;
		};

		for (const listener of listeners) {
			const advertised = advertisedByPort.get(listener.port);
			const taskStartedAt = taskPorts.get(listener.port);
			const fromOutput =
				advertised !== undefined || listener.advertisedUrl !== undefined || taskStartedAt !== undefined;
			const inWorkspace = listener.attribution !== "other" || fromOutput;
			const openUrl = formatOpenUrl(listener, advertised);
			const name = displayProcessName(listener.processName, listener.command);
			const startedAt = listener.startedAt ?? advertised?.lastSeenAt ?? taskStartedAt;
			const sensitive = listener.sensitive === true;
			const pid = listener.pid;
			const sourceBadge = sourceLabelFor(
				advertised?.sourceKind ?? listener.advertisedSourceKind,
				advertised?.sourceLabel ?? listener.advertisedSourceLabel,
				listener.attribution,
				taskStartedAt !== undefined,
			);
			byPort.set(listener.port, {
				port: listener.port,
				openUrl,
				displayAddress: formatDisplayAddress(openUrl),
				processName: name,
				command: listener.command === name ? undefined : listener.command,
				pid,
				startedLabel:
					startedAt === undefined
						? undefined
						: formatStartedAgo(startedAt, now, i18n?.language, t("activityPanel.ports.justNow")),
				startedTitle: startedAt === undefined ? undefined : new Date(startedAt).toLocaleString(i18n?.language),
				publicBind: PUBLIC_BIND_ADDRESSES.has(listener.address),
				inWorkspace,
				fromOutput,
				sourceBadge,
				sensitive,
				ephemeral: !fromOutput && !inWorkspace && listener.port >= EPHEMERAL_PORT_FLOOR,
				killable: pid !== undefined && !sensitive,
				needsForceKill: pid !== undefined && stubbornPids.has(pid),
			});
		}

		// 系统扫描尚未返回或未包含的终端嗅探 URL 与后台任务端口，立即补入主列表。
		for (const advertised of advertisedByPort.values()) {
			if (byPort.has(advertised.port)) continue;
			const sensitive = advertised.port < 1024;
			byPort.set(advertised.port, {
				port: advertised.port,
				openUrl: advertised.url,
				displayAddress: formatDisplayAddress(advertised.url),
				startedLabel: formatStartedAgo(
					advertised.lastSeenAt,
					now,
					i18n?.language,
					t("activityPanel.ports.justNow"),
				),
				startedTitle: new Date(advertised.lastSeenAt).toLocaleString(i18n?.language),
				publicBind: false,
				inWorkspace: true,
				fromOutput: true,
				sourceBadge:
					advertised.sourceKind === "external-invocation"
						? advertised.sourceLabel || t("activityPanel.ports.sourceExternalFallback")
						: t("activityPanel.ports.sourceTerminal"),
				sensitive,
				ephemeral: false,
				killable: false,
				needsForceKill: false,
			});
		}

		for (const [port, startedAt] of taskPorts) {
			if (byPort.has(port)) continue;
			const openUrl = `http://localhost:${port}`;
			byPort.set(port, {
				port,
				openUrl,
				displayAddress: `localhost:${port}`,
				startedLabel: formatStartedAgo(startedAt, now, i18n?.language, t("activityPanel.ports.justNow")),
				startedTitle: new Date(startedAt).toLocaleString(i18n?.language),
				publicBind: false,
				inWorkspace: true,
				fromOutput: true,
				sourceBadge: t("activityPanel.ports.fromOutput"),
				sensitive: port < 1024,
				ephemeral: false,
				killable: false,
				needsForceKill: false,
			});
		}

		return [...byPort.values()];
	}, [advertisedUrls, i18n?.language, listeners, now, stubbornPids, t, taskPorts]);

	const onPreview = useCallback(
		(url: string) => {
			openUrlInWorkspace({ workspaceId: workspace.id, url });
		},
		[openUrlInWorkspace, workspace.id],
	);

	const onOpenExternal = useCallback((url: string) => {
		void window.vetta?.shell?.openExternal(url);
	}, []);

	const onCopyAddress = useCallback((port: number, url: string) => {
		void navigator.clipboard.writeText(url);
		setCopiedPort(port);
		clearTimeout(copiedTimer.current);
		copiedTimer.current = setTimeout(() => setCopiedPort(undefined), COPIED_FEEDBACK_MS);
	}, []);

	const onTerminate = useCallback(
		async (port: number) => {
			const api = window.vetta?.localPorts;
			const listener = listeners.find((candidate) => candidate.port === port);
			const pid = listener?.pid;
			if (!api || pid === undefined) return;
			setErrorMessage(undefined);
			setTerminatingPort(port);
			const name = listener?.processName ?? String(port);
			try {
				const result = await api.terminateProcess({ pid, force: stubbornPids.has(pid) });
				if (!result.exited) {
					setStubbornPids((previous) => new Set(previous).add(pid));
					setErrorMessage(t("activityPanel.ports.terminateStubborn", { name }));
					return;
				}
				setStubbornPids((previous) => {
					if (!previous.has(pid)) return previous;
					const next = new Set(previous);
					next.delete(pid);
					return next;
				});
				await runScan();
			} catch (error) {
				setErrorMessage(
					t("activityPanel.ports.terminateFailed", {
						name,
						reason: error instanceof Error ? error.message : String(error),
					}),
				);
			} finally {
				setTerminatingPort(undefined);
			}
		},
		[listeners, runScan, stubbornPids, t],
	);

	const labels = useMemo(
		(): LocalPortsTabPanelViewLabels => ({
			heading: t("activityPanel.ports.localHeading"),
			workspaceStat: (count: number) => t("activityPanel.ports.localWorkspaceStat", { count }),
			otherStat: (count: number) => t("activityPanel.ports.localOtherStat", { count }),
			sectionWorkspace: t("activityPanel.ports.sectionWorkspace"),
			empty: t("activityPanel.ports.localEmpty"),
			emptyHint: t("activityPanel.ports.localEmptyHint"),
			preview: t("activityPanel.ports.preview"),
			openExternal: t("activityPanel.ports.openExternal"),
			copyAddress: t("activityPanel.ports.copyAddress"),
			copied: t("activityPanel.ports.copied"),
			refresh: t("activityPanel.ports.refresh"),
			scanUnsupported: t("activityPanel.ports.localScanUnsupported"),
			scanFailed: t("activityPanel.ports.localScanFailed"),
			publicBind: t("activityPanel.ports.localPublicBind"),
			terminate: t("activityPanel.ports.terminate"),
			forceTerminate: t("activityPanel.ports.forceTerminate"),
			terminateConfirm: (name: string) => t("activityPanel.ports.terminateConfirm", { name }),
			cancel: t("common:actions.cancel"),
			otherLocalToggle: (count: number) => t("activityPanel.ports.otherLocalToggle", { count }),
			otherLocalHint: t("activityPanel.ports.otherLocalHint"),
			ephemeralToggle: (count: number) => t("activityPanel.ports.ephemeralToggle", { count }),
			sensitiveToggle: (count: number) => t("activityPanel.ports.sensitiveToggle", { count }),
			sensitiveHint: t("activityPanel.ports.localSensitiveHint"),
		}),
		[t],
	);

	return {
		rows,
		scanState,
		scanError,
		errorMessage,
		copiedPort,
		terminatingPort,
		labels,
		onPreview,
		onOpenExternal,
		onCopyAddress,
		onTerminate: (port) => void onTerminate(port),
		onRefresh: () => void runScan(),
	};
}
