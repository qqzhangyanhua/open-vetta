import type {
	AppMonitorImageExtremum,
	AppMonitorImageFormatStats,
	AppMonitorInputActionStats,
	AppMonitorInputActionUsageStats,
	AppMonitorPromptRefStats,
	AppMonitorResourceKindStats,
	AppMonitorResourceStats,
	AppMonitorSettingsScopeStats,
	AppMonitorSettingsUsageStats,
	AppMonitorToolStats,
} from "./app-monitor-types.js";

const RESOURCE_KINDS = ["skill", "plugin", "mcp"] as const;

export function normalizeCount(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function normalizeAmount(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

export function normalizeDayKey(value: unknown): string {
	return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function normalizeSafeIdentifier(value: unknown): string {
	if (typeof value !== "string") return "";
	const trimmed = value.trim();
	if (trimmed === "" || trimmed === "__proto__" || trimmed === "prototype" || trimmed === "constructor") return "";
	return trimmed.slice(0, 128);
}

function normalizeMetricKey(value: unknown): string {
	if (typeof value !== "string") return "";
	const trimmed = value.trim().toLowerCase();
	if (trimmed === "" || trimmed === "__proto__" || trimmed === "prototype" || trimmed === "constructor") return "";
	return trimmed.slice(0, 64);
}

function normalizeToolStats(value: unknown): AppMonitorToolStats {
	const stats = asRecord(value);
	return {
		started: normalizeCount(stats.started),
		completed: normalizeCount(stats.completed),
		failed: normalizeCount(stats.failed),
		totalDurationMs: normalizeCount(stats.totalDurationMs),
	};
}

export function normalizeToolStatsByName(value: unknown): Record<string, AppMonitorToolStats> {
	const statsByName: Record<string, AppMonitorToolStats> = {};
	for (const [rawName, rawStats] of Object.entries(asRecord(value))) {
		const toolName = normalizeSafeIdentifier(rawName);
		if (toolName === "") continue;
		statsByName[toolName] = normalizeToolStats(rawStats);
	}
	return statsByName;
}

export function normalizeCountRecord(value: unknown): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const [rawKey, rawCount] of Object.entries(asRecord(value))) {
		const key = normalizeMetricKey(rawKey);
		if (key === "") continue;
		counts[key] = normalizeCount(rawCount);
	}
	return counts;
}

function normalizeImageFormatStats(value: unknown): AppMonitorImageFormatStats {
	const stats = asRecord(value);
	return {
		count: normalizeCount(stats.count),
		totalSizeBytes: normalizeCount(stats.totalSizeBytes),
	};
}

export function normalizeImageFormatStatsByFormat(value: unknown): Record<string, AppMonitorImageFormatStats> {
	const statsByFormat: Record<string, AppMonitorImageFormatStats> = {};
	for (const [rawFormat, rawStats] of Object.entries(asRecord(value))) {
		const format = normalizeMetricKey(rawFormat);
		if (format === "") continue;
		statsByFormat[format] = normalizeImageFormatStats(rawStats);
	}
	return statsByFormat;
}

export function normalizeImageExtremum(value: unknown): AppMonitorImageExtremum | null {
	const extremum = asRecord(value);
	const format = normalizeMetricKey(extremum.format);
	const sizeBytes = normalizeCount(extremum.sizeBytes);
	const width = normalizeCount(extremum.width);
	const height = normalizeCount(extremum.height);
	const pixels = normalizeCount(extremum.pixels);
	if (format === "" || (sizeBytes === 0 && width === 0 && height === 0 && pixels === 0)) return null;
	return { format, sizeBytes, width, height, pixels };
}

function normalizeInputActionStats(value: unknown): AppMonitorInputActionStats {
	const stats = asRecord(value);
	return {
		toggles: normalizeCount(stats.toggles),
		activated: normalizeCount(stats.activated),
		deactivated: normalizeCount(stats.deactivated),
	};
}

export function normalizeInputActionStatsRecord(value: unknown): Record<string, AppMonitorInputActionStats> {
	const statsByKey: Record<string, AppMonitorInputActionStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeSafeIdentifier(rawKey);
		if (key === "") continue;
		statsByKey[key] = normalizeInputActionStats(rawStats);
	}
	return statsByKey;
}

function normalizeInputActionUsageStats(value: unknown): AppMonitorInputActionUsageStats {
	const stats = asRecord(value);
	return {
		used: normalizeCount(stats.used),
	};
}

export function normalizeInputActionUsageStatsRecord(value: unknown): Record<string, AppMonitorInputActionUsageStats> {
	const statsByKey: Record<string, AppMonitorInputActionUsageStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeSafeIdentifier(rawKey);
		if (key === "") continue;
		statsByKey[key] = normalizeInputActionUsageStats(rawStats);
	}
	return statsByKey;
}

export function normalizePromptRefStats(value: unknown): AppMonitorPromptRefStats | null {
	const stats = asRecord(value);
	const kind = normalizeMetricKey(stats.kind);
	const name = normalizeMetricKey(stats.name);
	const used = normalizeCount(stats.used);
	const lastUsedAt = normalizeCount(stats.lastUsedAt);
	if (kind !== "skill" || name === "" || used === 0) return null;
	return {
		kind,
		name,
		used,
		lastUsedAt,
	};
}

export function normalizePromptRefStatsRecord(value: unknown): Record<string, AppMonitorPromptRefStats> {
	const statsByKey: Record<string, AppMonitorPromptRefStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeSafeIdentifier(rawKey);
		const stats = normalizePromptRefStats(rawStats);
		if (key === "" || !stats) continue;
		statsByKey[key] = stats;
	}
	return statsByKey;
}

function normalizeResourceKindStats(value: unknown): AppMonitorResourceKindStats {
	const stats = asRecord(value);
	return {
		events: normalizeCount(stats.events),
		installed: normalizeCount(stats.installed),
		updated: normalizeCount(stats.updated),
		imported: normalizeCount(stats.imported),
		uninstalled: normalizeCount(stats.uninstalled),
		enabled: normalizeCount(stats.enabled),
		disabled: normalizeCount(stats.disabled),
		reloaded: normalizeCount(stats.reloaded),
		permissionGrants: normalizeCount(stats.permissionGrants),
		permissionRevokes: normalizeCount(stats.permissionRevokes),
		commandGrants: normalizeCount(stats.commandGrants),
		commandRevokes: normalizeCount(stats.commandRevokes),
		permissionsChanged: normalizeCount(stats.permissionsChanged),
		commandsChanged: normalizeCount(stats.commandsChanged),
	};
}

export function normalizeResourceKindStatsRecord(value: unknown): Record<string, AppMonitorResourceKindStats> {
	const statsByKey: Record<string, AppMonitorResourceKindStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeMetricKey(rawKey);
		if (key === "") continue;
		statsByKey[key] = normalizeResourceKindStats(rawStats);
	}
	return statsByKey;
}

function normalizeResourceStats(value: unknown): AppMonitorResourceStats | null {
	const stats = asRecord(value);
	const kind = normalizeMetricKey(stats.kind);
	const id = normalizeSafeIdentifier(stats.id);
	const lastOperation = normalizeMetricKey(stats.lastOperation);
	const source = normalizeMetricKey(stats.source);
	const base = normalizeResourceKindStats(stats);
	if ((kind !== "skill" && kind !== "plugin" && kind !== "mcp") || id === "" || base.events === 0) return null;
	return {
		...base,
		kind,
		id,
		lastOperation,
		lastOperationAt: normalizeCount(stats.lastOperationAt),
		...(source === "" ? {} : { source }),
		system: stats.system === true,
	};
}

export function normalizeResourceStatsRecord(value: unknown): Record<string, AppMonitorResourceStats> {
	const statsByKey: Record<string, AppMonitorResourceStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeSafeIdentifier(rawKey);
		const stats = normalizeResourceStats(rawStats);
		if (key === "" || !stats) continue;
		statsByKey[key] = stats;
	}
	return statsByKey;
}

export function normalizeResourceStatsSnapshot(value: unknown): AppMonitorResourceStats | null {
	const stats = normalizeResourceStats(value);
	return stats ? { ...stats } : null;
}

export function normalizeResourceStatsSnapshotRecord(value: unknown): Record<string, AppMonitorResourceStats> {
	const statsByKey: Record<string, AppMonitorResourceStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeMetricKey(rawKey);
		const stats = normalizeResourceStats(rawStats);
		if (key === "" || !stats) continue;
		statsByKey[key] = stats;
	}
	return statsByKey;
}

function normalizeSettingsScopeStats(value: unknown): AppMonitorSettingsScopeStats {
	const stats = asRecord(value);
	return {
		events: normalizeCount(stats.events),
		byAction: normalizeCountRecord(stats.byAction),
		byTarget: normalizeCountRecord(stats.byTarget),
		byValue: normalizeCountRecord(stats.byValue),
	};
}

export function normalizeSettingsScopeStatsRecord(value: unknown): Record<string, AppMonitorSettingsScopeStats> {
	const statsByKey: Record<string, AppMonitorSettingsScopeStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeMetricKey(rawKey);
		if (key === "") continue;
		statsByKey[key] = normalizeSettingsScopeStats(rawStats);
	}
	return statsByKey;
}

export function normalizeSettingsUsageStats(value: unknown): AppMonitorSettingsUsageStats | null {
	const stats = asRecord(value);
	const tab = normalizeMetricKey(stats.tab);
	const action = normalizeMetricKey(stats.action);
	const target = normalizeMetricKey(stats.target);
	const valueKey = normalizeMetricKey(stats.value);
	const used = normalizeCount(stats.used);
	if (tab === "" || action === "" || target === "" || used === 0) return null;
	return {
		tab,
		action,
		target,
		...(valueKey === "" ? {} : { value: valueKey }),
		used,
		lastUsedAt: normalizeCount(stats.lastUsedAt),
	};
}

export function normalizeSettingsUsageStatsRecord(value: unknown): Record<string, AppMonitorSettingsUsageStats> {
	const statsByKey: Record<string, AppMonitorSettingsUsageStats> = {};
	for (const [rawKey, rawStats] of Object.entries(asRecord(value))) {
		const key = normalizeSafeIdentifier(rawKey);
		const stats = normalizeSettingsUsageStats(rawStats);
		if (key === "" || !stats) continue;
		statsByKey[key] = stats;
	}
	return statsByKey;
}

export function findMostUsedPromptRef(
	statsByKey: Record<string, AppMonitorPromptRefStats>,
	kind?: string,
): AppMonitorPromptRefStats | null {
	let selected: AppMonitorPromptRefStats | null = null;
	for (const stats of Object.values(statsByKey)) {
		if (kind && stats.kind !== kind) continue;
		if (
			!selected ||
			stats.used > selected.used ||
			(stats.used === selected.used && stats.lastUsedAt > selected.lastUsedAt)
		) {
			selected = stats;
		}
	}
	return selected ? { ...selected } : null;
}

export function findRecentPromptRef(
	statsByKey: Record<string, AppMonitorPromptRefStats>,
	kind?: string,
): AppMonitorPromptRefStats | null {
	let selected: AppMonitorPromptRefStats | null = null;
	for (const stats of Object.values(statsByKey)) {
		if (kind && stats.kind !== kind) continue;
		if (!selected || stats.lastUsedAt > selected.lastUsedAt) {
			selected = stats;
		}
	}
	return selected ? { ...selected } : null;
}

export function findMostOperatedResource(
	statsByKey: Record<string, AppMonitorResourceStats>,
	kind?: string,
): AppMonitorResourceStats | null {
	let selected: AppMonitorResourceStats | null = null;
	for (const stats of Object.values(statsByKey)) {
		if (kind && stats.kind !== kind) continue;
		if (
			!selected ||
			stats.events > selected.events ||
			(stats.events === selected.events && stats.lastOperationAt > selected.lastOperationAt)
		) {
			selected = stats;
		}
	}
	return selected ? { ...selected } : null;
}

export function findRecentResource(
	statsByKey: Record<string, AppMonitorResourceStats>,
	kind?: string,
): AppMonitorResourceStats | null {
	let selected: AppMonitorResourceStats | null = null;
	for (const stats of Object.values(statsByKey)) {
		if (kind && stats.kind !== kind) continue;
		if (!selected || stats.lastOperationAt > selected.lastOperationAt) {
			selected = stats;
		}
	}
	return selected ? { ...selected } : null;
}

export function findMostOperatedResourcesByKind(
	statsByKey: Record<string, AppMonitorResourceStats>,
): Record<string, AppMonitorResourceStats> {
	const result: Record<string, AppMonitorResourceStats> = {};
	for (const kind of RESOURCE_KINDS) {
		const stats = findMostOperatedResource(statsByKey, kind);
		if (stats) result[kind] = stats;
	}
	return result;
}

export function findRecentResourcesByKind(
	statsByKey: Record<string, AppMonitorResourceStats>,
): Record<string, AppMonitorResourceStats> {
	const result: Record<string, AppMonitorResourceStats> = {};
	for (const kind of RESOURCE_KINDS) {
		const stats = findRecentResource(statsByKey, kind);
		if (stats) result[kind] = stats;
	}
	return result;
}

export function findMostUsedSettingsEntry(
	statsByKey: Record<string, AppMonitorSettingsUsageStats>,
): AppMonitorSettingsUsageStats | null {
	let selected: AppMonitorSettingsUsageStats | null = null;
	for (const stats of Object.values(statsByKey)) {
		if (
			!selected ||
			stats.used > selected.used ||
			(stats.used === selected.used && stats.lastUsedAt > selected.lastUsedAt)
		) {
			selected = stats;
		}
	}
	return selected ? { ...selected } : null;
}

export function findRecentSettingsEntry(
	statsByKey: Record<string, AppMonitorSettingsUsageStats>,
): AppMonitorSettingsUsageStats | null {
	let selected: AppMonitorSettingsUsageStats | null = null;
	for (const stats of Object.values(statsByKey)) {
		if (!selected || stats.lastUsedAt > selected.lastUsedAt) selected = stats;
	}
	return selected ? { ...selected } : null;
}
