import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getVettaHomePath } from "@vetta/action-rpc";

export const HANG_REPORTS_DIR = join(getVettaHomePath(), "desktop-app", "hang-reports");

const ACTIVE_SESSION_FILE = "active-session.json";
const REPORT_FILE_PREFIX = "hang-";
const DEFAULT_MAX_REPORTS = 20;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export type HangIncidentKind =
	| "main-event-loop-stall"
	| "unrecovered-main-stall"
	| "renderer-unresponsive"
	| "renderer-gone";

export type HangIncidentSeverity = "warn" | "severe";

export interface HangEventLoopSnapshot {
	readonly p95Ms: number;
	readonly p99Ms: number;
	readonly maxMs: number;
}

export interface HangMemorySnapshot {
	readonly rssBytes: number;
	readonly heapUsedBytes: number;
	readonly heapTotalBytes: number;
}

export interface HangIncidentRecord {
	readonly id: string;
	readonly kind: HangIncidentKind;
	readonly severity: HangIncidentSeverity;
	readonly detectedAt: number;
	readonly durationMs: number | null;
	readonly pid: number;
	readonly appVersion: string;
	readonly platform: NodeJS.Platform;
	readonly arch: string;
	readonly uptimeSec: number;
	readonly url?: string;
	readonly reason?: string;
	readonly exitCode?: number;
	readonly eventLoopDelay?: HangEventLoopSnapshot;
	readonly memory?: HangMemorySnapshot;
}

export interface ActiveSessionMarker {
	readonly sessionId: string;
	readonly pid: number;
	readonly appVersion: string;
	readonly startedAt: number;
	readonly lastHeartbeatAt: number;
}

export interface HangReportFile {
	readonly path: string;
	readonly size: number;
	readonly mtimeMs: number;
}

export interface RecentHangSummary {
	readonly count: number;
	readonly worstDurationMs: number | null;
	readonly latestAt: number | null;
	readonly latestKind: HangIncidentKind | null;
}

function ensureDir(dir: string): void {
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

export function writeHangReport(dir: string, record: HangIncidentRecord, maxReports = DEFAULT_MAX_REPORTS): string {
	ensureDir(dir);
	const stamp = new Date(record.detectedAt).toISOString().replace(/[:.]/g, "-");
	const safeId = record.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "incident";
	const filePath = join(dir, `${REPORT_FILE_PREFIX}${stamp}-${safeId}.json`);
	writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
	pruneHangReports(dir, maxReports);
	return filePath;
}

export function pruneHangReports(dir: string, maxReports = DEFAULT_MAX_REPORTS): void {
	const files = listRecentHangReportFiles(dir, Number.MAX_SAFE_INTEGER);
	if (files.length <= maxReports) return;
	for (const extra of files.slice(maxReports)) {
		try {
			rmSync(extra.path, { force: true });
		} catch {
			// Best-effort pruning; ignore vanished files.
		}
	}
}

export function listRecentHangReportFiles(dir: string, limit = DEFAULT_MAX_REPORTS): HangReportFile[] {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	const files: HangReportFile[] = [];
	for (const name of entries) {
		if (!name.startsWith(REPORT_FILE_PREFIX) || !name.endsWith(".json")) continue;
		const path = join(dir, name);
		try {
			const info = statSync(path);
			if (info.isFile()) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
		} catch {
			// Skip vanished entries.
		}
	}
	return files.sort((left, right) => right.mtimeMs - left.mtimeMs).slice(0, limit);
}

export function readRecentHangReports(
	dir: string,
	options: { readonly limit?: number; readonly windowMs?: number; readonly now?: number } = {},
): HangIncidentRecord[] {
	const now = options.now ?? Date.now();
	const windowMs = options.windowMs ?? SEVEN_DAYS_MS;
	const cutoff = now - windowMs;
	const limit = options.limit ?? DEFAULT_MAX_REPORTS;
	const files = listRecentHangReportFiles(dir, limit);
	const records: HangIncidentRecord[] = [];
	for (const file of files) {
		try {
			const parsed: unknown = JSON.parse(readFileSync(file.path, "utf8"));
			if (!isHangIncidentRecord(parsed)) continue;
			if (parsed.detectedAt < cutoff) continue;
			records.push(parsed);
		} catch {
			// Ignore malformed report files.
		}
	}
	return records.sort((left, right) => right.detectedAt - left.detectedAt);
}

export function readRecentHangSummary(
	dir: string,
	options: { readonly windowMs?: number; readonly now?: number } = {},
): RecentHangSummary {
	const records = readRecentHangReports(dir, options);
	if (records.length === 0) {
		return { count: 0, worstDurationMs: null, latestAt: null, latestKind: null };
	}
	let worstDurationMs: number | null = null;
	for (const item of records) {
		if (typeof item.durationMs === "number" && Number.isFinite(item.durationMs)) {
			worstDurationMs = worstDurationMs === null ? item.durationMs : Math.max(worstDurationMs, item.durationMs);
		}
	}
	const latest = records[0];
	return {
		count: records.length,
		worstDurationMs,
		latestAt: latest?.detectedAt ?? null,
		latestKind: latest?.kind ?? null,
	};
}

export function writeActiveSessionMarker(dir: string, marker: ActiveSessionMarker): void {
	ensureDir(dir);
	writeFileSync(join(dir, ACTIVE_SESSION_FILE), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
}

export function readActiveSessionMarker(dir: string): ActiveSessionMarker | null {
	try {
		const raw = readFileSync(join(dir, ACTIVE_SESSION_FILE), "utf8");
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		const rec = parsed as Record<string, unknown>;
		if (
			typeof rec.sessionId !== "string" ||
			typeof rec.pid !== "number" ||
			typeof rec.appVersion !== "string" ||
			typeof rec.startedAt !== "number" ||
			typeof rec.lastHeartbeatAt !== "number"
		) {
			return null;
		}
		return {
			sessionId: rec.sessionId,
			pid: rec.pid,
			appVersion: rec.appVersion,
			startedAt: rec.startedAt,
			lastHeartbeatAt: rec.lastHeartbeatAt,
		};
	} catch {
		return null;
	}
}

export function clearActiveSessionMarker(dir: string): void {
	try {
		rmSync(join(dir, ACTIVE_SESSION_FILE), { force: true });
	} catch {
		// Best-effort cleanup.
	}
}

function isHangIncidentRecord(value: unknown): value is HangIncidentRecord {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const rec = value as Record<string, unknown>;
	return (
		typeof rec.id === "string" &&
		(rec.kind === "main-event-loop-stall" ||
			rec.kind === "unrecovered-main-stall" ||
			rec.kind === "renderer-unresponsive" ||
			rec.kind === "renderer-gone") &&
		(rec.severity === "warn" || rec.severity === "severe") &&
		typeof rec.detectedAt === "number"
	);
}
