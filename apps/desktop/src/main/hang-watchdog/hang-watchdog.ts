import { randomUUID } from "node:crypto";
import { type IntervalHistogram, monitorEventLoopDelay } from "node:perf_hooks";
import {
	clearActiveSessionMarker,
	HANG_REPORTS_DIR,
	type HangEventLoopSnapshot,
	type HangIncidentRecord,
	type HangMemorySnapshot,
	readActiveSessionMarker,
	writeActiveSessionMarker,
	writeHangReport,
} from "./hang-store.js";

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 1_000;
export const DEFAULT_STALL_THRESHOLD_MS = 2_500;
export const DEFAULT_SEVERE_STALL_THRESHOLD_MS = 8_000;
export const DEFAULT_RESUME_GRACE_MS = 15_000;
export const DEFAULT_MARKER_FLUSH_INTERVAL_MS = 10_000;

export interface HangWatchdogLogger {
	warn(message: string, ...args: unknown[]): void;
	error(message: string, ...args: unknown[]): void;
}

export interface WatchableWindow {
	on(event: "unresponsive" | "responsive" | "closed", listener: () => void): unknown;
	removeListener(event: "unresponsive" | "responsive" | "closed", listener: () => void): unknown;
	readonly webContents: {
		getURL(): string;
		on(
			event: "render-process-gone",
			listener: (_event: unknown, details: { reason: string; exitCode: number }) => void,
		): unknown;
		removeListener(
			event: "render-process-gone",
			listener: (_event: unknown, details: { reason: string; exitCode: number }) => void,
		): unknown;
	};
}

export interface HangWatchdogOptions {
	readonly reportsDir?: string;
	readonly appVersion?: string;
	readonly pid?: number;
	readonly platform?: NodeJS.Platform;
	readonly arch?: string;
	readonly now?: () => number;
	readonly uptimeSec?: () => number;
	readonly memoryUsage?: () => NodeJS.MemoryUsage;
	readonly logger?: HangWatchdogLogger;
	readonly heartbeatIntervalMs?: number;
	readonly stallThresholdMs?: number;
	readonly severeStallThresholdMs?: number;
	readonly resumeGraceMs?: number;
	readonly markerFlushIntervalMs?: number;
	readonly maxReports?: number;
	readonly enableEventLoopHistogram?: boolean;
	readonly onIncident?: (record: HangIncidentRecord) => void;
}

export class HangWatchdog {
	private readonly reportsDir: string;
	private readonly appVersion: string;
	private readonly pid: number;
	private readonly platform: NodeJS.Platform;
	private readonly arch: string;
	private readonly now: () => number;
	private readonly uptimeSec: () => number;
	private readonly memoryUsage: () => NodeJS.MemoryUsage;
	private readonly logger: HangWatchdogLogger | undefined;
	private readonly heartbeatIntervalMs: number;
	private readonly stallThresholdMs: number;
	private readonly severeStallThresholdMs: number;
	private readonly resumeGraceMs: number;
	private readonly markerFlushIntervalMs: number;
	private readonly maxReports: number;
	private readonly enableEventLoopHistogram: boolean;
	private readonly onIncident: ((record: HangIncidentRecord) => void) | undefined;

	private readonly sessionId = randomUUID();
	private startedAt = 0;
	private lastTickAt = 0;
	private lastMarkerFlushAt = 0;
	private suspended = false;
	private suppressUntilAt = 0;
	private timer: ReturnType<typeof setInterval> | null = null;
	private histogram: IntervalHistogram | null = null;
	private readonly windowCleanups = new Set<() => void>();

	constructor(options: HangWatchdogOptions = {}) {
		this.reportsDir = options.reportsDir ?? HANG_REPORTS_DIR;
		this.appVersion = options.appVersion ?? "unknown";
		this.pid = options.pid ?? process.pid;
		this.platform = options.platform ?? process.platform;
		this.arch = options.arch ?? process.arch;
		this.now = options.now ?? Date.now;
		this.uptimeSec = options.uptimeSec ?? (() => Math.round(process.uptime()));
		this.memoryUsage = options.memoryUsage ?? (() => process.memoryUsage());
		this.logger = options.logger;
		this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
		this.stallThresholdMs = options.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;
		this.severeStallThresholdMs = options.severeStallThresholdMs ?? DEFAULT_SEVERE_STALL_THRESHOLD_MS;
		this.resumeGraceMs = options.resumeGraceMs ?? DEFAULT_RESUME_GRACE_MS;
		this.markerFlushIntervalMs = options.markerFlushIntervalMs ?? DEFAULT_MARKER_FLUSH_INTERVAL_MS;
		this.maxReports = options.maxReports ?? 20;
		this.enableEventLoopHistogram = options.enableEventLoopHistogram ?? true;
		this.onIncident = options.onIncident;
	}

	start(options: { readonly scheduleTimer?: boolean } = {}): HangIncidentRecord | null {
		if (this.startedAt > 0) return null;
		const current = this.now();
		this.startedAt = current;
		this.lastTickAt = current;
		this.lastMarkerFlushAt = current;

		const recovered = this.recoverPreviousSession(current);
		this.flushMarker(current);

		if (this.enableEventLoopHistogram) {
			try {
				this.histogram = monitorEventLoopDelay({ resolution: 20 });
				this.histogram.enable();
			} catch {
				this.histogram = null;
			}
		}

		if (options.scheduleTimer !== false) {
			this.timer = setInterval(() => this.tick(), this.heartbeatIntervalMs);
			this.timer.unref?.();
		}
		return recovered;
	}

	onPowerSuspend(): void {
		this.suspended = true;
	}

	onPowerResume(): void {
		const current = this.now();
		this.suspended = false;
		this.lastTickAt = current;
		this.suppressUntilAt = current + this.resumeGraceMs;
		this.histogram?.reset();
	}

	/** 供定时器调用，也可在单测里以可控时钟直接推进。 */
	tick(): HangIncidentRecord | null {
		if (this.startedAt === 0) return null;
		const current = this.now();
		const elapsedMs = current - this.lastTickAt;
		this.lastTickAt = current;

		let recorded: HangIncidentRecord | null = null;
		const lagMs = elapsedMs - this.heartbeatIntervalMs;
		if (!this.suspended && current >= this.suppressUntilAt && lagMs >= this.stallThresholdMs) {
			recorded = this.recordIncident({
				kind: "main-event-loop-stall",
				severity: lagMs >= this.severeStallThresholdMs ? "severe" : "warn",
				detectedAt: current,
				durationMs: Math.round(lagMs),
				eventLoopDelay: this.snapshotEventLoopDelay(),
			});
			this.histogram?.reset();
		}

		if (current - this.lastMarkerFlushAt >= this.markerFlushIntervalMs) {
			this.flushMarker(current);
		}
		return recorded;
	}

	attachWindow(win: WatchableWindow): () => void {
		let unresponsiveSince: number | null = null;
		let unresponsiveUrl = "";

		const onUnresponsive = (): void => {
			if (this.suspended || this.now() < this.suppressUntilAt) return;
			unresponsiveSince = this.now();
			unresponsiveUrl = safeReadUrl(win);
			this.logger?.warn("[hang-watchdog] renderer window became unresponsive", { url: unresponsiveUrl });
		};

		const onResponsive = (): void => {
			if (unresponsiveSince === null) return;
			const endedAt = this.now();
			const durationMs = Math.max(0, endedAt - unresponsiveSince);
			const url = unresponsiveUrl;
			unresponsiveSince = null;
			unresponsiveUrl = "";
			this.recordIncident({
				kind: "renderer-unresponsive",
				severity: durationMs >= this.severeStallThresholdMs ? "severe" : "warn",
				detectedAt: endedAt,
				durationMs,
				...(url ? { url } : {}),
			});
		};

		const onRenderProcessGone = (_event: unknown, details: { reason: string; exitCode: number }): void => {
			const endedAt = this.now();
			const durationMs = unresponsiveSince !== null ? Math.max(0, endedAt - unresponsiveSince) : null;
			const url = unresponsiveUrl || safeReadUrl(win);
			unresponsiveSince = null;
			unresponsiveUrl = "";
			this.recordIncident({
				kind: "renderer-gone",
				severity: "severe",
				detectedAt: endedAt,
				durationMs,
				reason: details.reason,
				exitCode: details.exitCode,
				...(url ? { url } : {}),
			});
		};

		const cleanup = (): void => {
			win.removeListener("unresponsive", onUnresponsive);
			win.removeListener("responsive", onResponsive);
			win.removeListener("closed", cleanup);
			win.webContents.removeListener("render-process-gone", onRenderProcessGone);
			this.windowCleanups.delete(cleanup);
		};

		win.on("unresponsive", onUnresponsive);
		win.on("responsive", onResponsive);
		win.on("closed", cleanup);
		win.webContents.on("render-process-gone", onRenderProcessGone);
		this.windowCleanups.add(cleanup);
		return cleanup;
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		if (this.histogram) {
			this.histogram.disable();
			this.histogram = null;
		}
		for (const cleanup of [...this.windowCleanups]) cleanup();
		this.windowCleanups.clear();
		if (this.startedAt > 0) {
			clearActiveSessionMarker(this.reportsDir);
			this.startedAt = 0;
		}
	}

	private recoverPreviousSession(current: number): HangIncidentRecord | null {
		const previous = readActiveSessionMarker(this.reportsDir);
		if (!previous || previous.sessionId === this.sessionId) return null;
		return this.recordIncident({
			kind: "unrecovered-main-stall",
			severity: "severe",
			detectedAt: current,
			durationMs: Math.max(0, current - previous.lastHeartbeatAt),
			reason: `previous session (pid=${previous.pid}, version=${previous.appVersion}) exited without graceful shutdown`,
		});
	}

	private flushMarker(current: number): void {
		this.lastMarkerFlushAt = current;
		try {
			writeActiveSessionMarker(this.reportsDir, {
				sessionId: this.sessionId,
				pid: this.pid,
				appVersion: this.appVersion,
				startedAt: this.startedAt,
				lastHeartbeatAt: current,
			});
		} catch {
			// Best-effort marker update; never disrupt main process execution.
		}
	}

	private snapshotEventLoopDelay(): HangEventLoopSnapshot | undefined {
		if (!this.histogram) return undefined;
		const toMs = (ns: number) => Math.max(0, Math.round(ns / 1e6));
		return {
			p95Ms: toMs(this.histogram.percentile(95)),
			p99Ms: toMs(this.histogram.percentile(99)),
			maxMs: toMs(this.histogram.max),
		};
	}

	private snapshotMemory(): HangMemorySnapshot {
		const mem = this.memoryUsage();
		return {
			rssBytes: mem.rss,
			heapUsedBytes: mem.heapUsed,
			heapTotalBytes: mem.heapTotal,
		};
	}

	private recordIncident(
		input: Omit<HangIncidentRecord, "id" | "pid" | "appVersion" | "platform" | "arch" | "uptimeSec" | "memory">,
	): HangIncidentRecord {
		const record: HangIncidentRecord = {
			id: randomUUID().slice(0, 12),
			pid: this.pid,
			appVersion: this.appVersion,
			platform: this.platform,
			arch: this.arch,
			uptimeSec: this.uptimeSec(),
			memory: this.snapshotMemory(),
			...input,
		};
		try {
			writeHangReport(this.reportsDir, record, this.maxReports);
		} catch (error) {
			this.logger?.error("[hang-watchdog] failed to persist hang incident report", error);
		}
		this.logger?.warn("[hang-watchdog] recorded hang incident", {
			kind: record.kind,
			severity: record.severity,
			durationMs: record.durationMs,
			reason: record.reason,
		});
		this.onIncident?.(record);
		return record;
	}
}

function safeReadUrl(win: WatchableWindow): string {
	try {
		const raw = win.webContents.getURL();
		if (!raw) return "";
		const parsed = new URL(raw);
		// 只保留不含查询参数与敏感 token 的路径/路由摘要
		return `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.hash.split("?")[0] ?? ""}`;
	} catch {
		return "";
	}
}
