import type { AppMonitorEvent, AppMonitorInputImageAttachment } from "../../preload/api-types/app-monitor.js";
import type { AppMonitorData } from "./app-monitor-data.js";

/** 将监控事件归并到聚合数据结构（纯内存计数，不触发任何 I/O）。 */
export function applyAppMonitorEvent(data: AppMonitorData, event: AppMonitorEvent, timestamp: number): void {
	switch (event.type) {
		case "input.attachments.added":
			recordInputAttachmentsAdded(data, event);
			break;
		case "input.action.toggled":
			recordInputActionToggled(data, event);
			break;
		case "input.action.used":
			recordInputActionUsed(data, event);
			break;
		case "input.context.used":
			recordInputContextUsed(data, event, timestamp);
			break;
		case "resource.lifecycle":
			recordResourceLifecycle(data, event, timestamp);
			break;
		case "settings.changed":
			recordSettingsChanged(data, event, timestamp);
			break;
	}
}

export function normalizeSafeIdentifier(value: string): string {
	const trimmed = value.trim();
	if (trimmed === "" || trimmed === "__proto__" || trimmed === "prototype" || trimmed === "constructor") return "";
	return trimmed.slice(0, 128);
}

export function normalizeDelta(value: number): number {
	return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function normalizeAmountDelta(value: number): number {
	return Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizeMetricKey(value: string): string {
	const trimmed = value.trim().toLowerCase();
	if (trimmed === "" || trimmed === "__proto__" || trimmed === "prototype" || trimmed === "constructor") {
		return "unknown";
	}
	return trimmed.slice(0, 64);
}

function minPositive(current: number, next: number): number {
	if (next <= 0) return current;
	return current === 0 ? next : Math.min(current, next);
}

type ImageBucketStats = Omit<AppMonitorData["inputAttachments"]["images"], "added">;

function accumulateImageBucket(target: ImageBucketStats, image: AppMonitorInputImageAttachment): void {
	const format = normalizeMetricKey(image.format);
	const sizeBytes = normalizeDelta(image.sizeBytes ?? 0);
	const width = normalizeDelta(image.width ?? 0);
	const height = normalizeDelta(image.height ?? 0);
	const pixels = width > 0 && height > 0 ? width * height : 0;
	target.totalSizeBytes += sizeBytes;
	if (!target.byFormat[format]) {
		target.byFormat[format] = {
			count: 0,
			totalSizeBytes: 0,
		};
	}
	const formatStats = target.byFormat[format];
	formatStats.count += 1;
	formatStats.totalSizeBytes += sizeBytes;
	target.maxWidth = Math.max(target.maxWidth, width);
	target.maxHeight = Math.max(target.maxHeight, height);
	target.maxPixels = Math.max(target.maxPixels, pixels);
	target.minWidth = minPositive(target.minWidth, width);
	target.minHeight = minPositive(target.minHeight, height);
	target.minPixels = minPositive(target.minPixels, pixels);
	if (image.sizeBytes !== undefined) {
		const value = { format, sizeBytes, width, height, pixels };
		if (!target.largest || sizeBytes > target.largest.sizeBytes) {
			target.largest = value;
		}
		if (!target.smallest || sizeBytes < target.smallest.sizeBytes) {
			target.smallest = value;
		}
	}
}

function recordInputAttachmentsAdded(
	data: AppMonitorData,
	event: Extract<AppMonitorEvent, { type: "input.attachments.added" }>,
): void {
	const files = event.files ?? [];
	const images = event.images ?? [];
	if (files.length === 0 && images.length === 0) return;
	data.inputAttachments.events += 1;
	data.inputAttachments.bySource[event.source] = (data.inputAttachments.bySource[event.source] ?? 0) + 1;
	for (const file of files) {
		data.inputAttachments.files.added += 1;
		if (file.isDirectory) data.inputAttachments.files.directories += 1;
		const extension = normalizeMetricKey(file.extension);
		data.inputAttachments.files.byExtension[extension] =
			(data.inputAttachments.files.byExtension[extension] ?? 0) + 1;
		data.inputAttachments.files.totalSizeBytes += normalizeDelta(file.sizeBytes ?? 0);
	}
	for (const image of images) {
		data.inputAttachments.images.added += 1;
		accumulateImageBucket(data.inputAttachments.images, image);
	}
}

function recordInputActionToggled(
	data: AppMonitorData,
	event: Extract<AppMonitorEvent, { type: "input.action.toggled" }>,
): void {
	const actionId = normalizeSafeIdentifier(event.actionId);
	if (actionId === "") return;
	data.inputActions.events += 1;
	if (event.active) data.inputActions.activated += 1;
	else data.inputActions.deactivated += 1;
	updateInputActionStats(data.inputActions.byKind, event.actionKind, event.active);
	updateInputActionStats(data.inputActions.byAction, actionId, event.active);
}

function updateInputActionStats(
	statsByKey: AppMonitorData["inputActions"]["byAction"],
	rawKey: string,
	active: boolean,
): void {
	const key = normalizeSafeIdentifier(rawKey);
	if (key === "") return;
	if (!statsByKey[key]) {
		statsByKey[key] = {
			toggles: 0,
			activated: 0,
			deactivated: 0,
		};
	}
	const stats = statsByKey[key];
	stats.toggles += 1;
	if (active) stats.activated += 1;
	else stats.deactivated += 1;
}

function recordInputActionUsed(
	data: AppMonitorData,
	event: Extract<AppMonitorEvent, { type: "input.action.used" }>,
): void {
	const actions = event.actions
		.map((action) => ({
			actionId: normalizeSafeIdentifier(action.actionId),
			actionKind: normalizeSafeIdentifier(action.actionKind),
		}))
		.filter((action) => action.actionId !== "" && action.actionKind !== "");
	if (actions.length === 0) return;
	data.inputActions.used.events += 1;
	data.inputActions.used.actions += actions.length;
	for (const action of actions) {
		updateInputActionUsageStats(data.inputActions.used.byKind, action.actionKind);
		updateInputActionUsageStats(data.inputActions.used.byAction, action.actionId);
	}
}

function updateInputActionUsageStats(
	statsByKey: AppMonitorData["inputActions"]["used"]["byAction"],
	rawKey: string,
): void {
	const key = normalizeSafeIdentifier(rawKey);
	if (key === "") return;
	if (!statsByKey[key]) {
		statsByKey[key] = {
			used: 0,
		};
	}
	statsByKey[key].used += 1;
}

function recordInputContextUsed(
	data: AppMonitorData,
	event: Extract<AppMonitorEvent, { type: "input.context.used" }>,
	timestamp: number,
): void {
	const files = event.files ?? [];
	const images = event.images ?? [];
	if (files.length === 0 && images.length === 0 && !event.promptRef) return;
	data.inputAttachments.used.events += 1;
	for (const file of files) {
		data.inputAttachments.used.files.used += 1;
		if (file.isDirectory) data.inputAttachments.used.files.directories += 1;
		const extension = normalizeMetricKey(file.extension);
		data.inputAttachments.used.files.byExtension[extension] =
			(data.inputAttachments.used.files.byExtension[extension] ?? 0) + 1;
		data.inputAttachments.used.files.totalSizeBytes += normalizeDelta(file.sizeBytes ?? 0);
	}
	for (const image of images) {
		data.inputAttachments.used.images.used += 1;
		accumulateImageBucket(data.inputAttachments.used.images, image);
	}
	if (event.promptRef) {
		recordInputPromptRefUsed(data, event.promptRef.kind, event.promptRef.name, timestamp);
	}
}

function recordInputPromptRefUsed(data: AppMonitorData, rawKind: string, rawName: string, timestamp: number): void {
	const kind = normalizeMetricKey(rawKind);
	const name = normalizeMetricKey(rawName);
	if (kind === "unknown" || name === "unknown") return;
	const refKey = `${kind}:${name}`;
	data.inputPromptRefs.events += 1;
	if (kind === "skill") data.inputPromptRefs.skills += 1;
	data.inputPromptRefs.byKind[kind] = (data.inputPromptRefs.byKind[kind] ?? 0) + 1;
	data.inputPromptRefs.byName[name] = (data.inputPromptRefs.byName[name] ?? 0) + 1;
	data.inputPromptRefs.byRef[refKey] ??= {
		kind,
		name,
		used: 0,
		lastUsedAt: 0,
	};
	const stats = data.inputPromptRefs.byRef[refKey];
	stats.used += 1;
	stats.lastUsedAt = timestamp;
	data.inputPromptRefs.recent = { ...stats };
	if (kind === "skill") data.inputPromptRefs.recentSkill = { ...stats };
	updateMostUsedPromptRef(data, stats);
}

function updateMostUsedPromptRef(data: AppMonitorData, stats: AppMonitorData["inputPromptRefs"]["mostUsed"]): void {
	if (!stats) return;
	if (isMoreUsedPromptRef(stats, data.inputPromptRefs.mostUsed)) {
		data.inputPromptRefs.mostUsed = { ...stats };
	}
	if (stats.kind === "skill" && isMoreUsedPromptRef(stats, data.inputPromptRefs.mostUsedSkill)) {
		data.inputPromptRefs.mostUsedSkill = { ...stats };
	}
}

function isMoreUsedPromptRef(
	stats: AppMonitorData["inputPromptRefs"]["mostUsed"],
	current: AppMonitorData["inputPromptRefs"]["mostUsed"],
): boolean {
	if (!stats) return false;
	if (!current) return true;
	return stats.used > current.used || (stats.used === current.used && stats.lastUsedAt > current.lastUsedAt);
}

function recordResourceLifecycle(
	data: AppMonitorData,
	event: Extract<AppMonitorEvent, { type: "resource.lifecycle" }>,
	timestamp: number,
): void {
	const kind = normalizeMetricKey(event.resourceKind);
	const id = normalizeSafeIdentifier(event.resourceId);
	const operation = normalizeMetricKey(event.operation);
	if ((kind !== "skill" && kind !== "plugin" && kind !== "mcp") || id === "" || operation === "unknown") return;
	const source = event.source ? normalizeMetricKey(event.source) : "";
	data.resources.events += 1;
	data.resources.byOperation[operation] = (data.resources.byOperation[operation] ?? 0) + 1;
	if (source !== "" && source !== "unknown") {
		data.resources.bySource[source] = (data.resources.bySource[source] ?? 0) + 1;
	}
	const kindStats = getResourceKindStats(data.resources.byKind, kind);
	updateResourceOperationStats(kindStats, operation, event.permissionCount, event.commandCount);
	const resourceKey = `${kind}:${id}`;
	data.resources.byResource[resourceKey] ??= {
		kind,
		id,
		events: 0,
		installed: 0,
		updated: 0,
		imported: 0,
		uninstalled: 0,
		enabled: 0,
		disabled: 0,
		reloaded: 0,
		permissionGrants: 0,
		permissionRevokes: 0,
		commandGrants: 0,
		commandRevokes: 0,
		permissionsChanged: 0,
		commandsChanged: 0,
		lastOperation: "",
		lastOperationAt: 0,
		system: event.system === true,
	};
	const resourceStats = data.resources.byResource[resourceKey];
	resourceStats.events += 1;
	resourceStats.lastOperation = operation;
	resourceStats.lastOperationAt = timestamp;
	resourceStats.system = event.system === true;
	if (source !== "" && source !== "unknown") resourceStats.source = source;
	updateResourceOperationStats(resourceStats, operation, event.permissionCount, event.commandCount);
	data.resources.recent = { ...resourceStats };
	data.resources.recentByKind[kind] = { ...resourceStats };
	if (isMoreOperatedResource(resourceStats, data.resources.mostOperated)) {
		data.resources.mostOperated = { ...resourceStats };
	}
	if (isMoreOperatedResource(resourceStats, data.resources.mostOperatedByKind[kind])) {
		data.resources.mostOperatedByKind[kind] = { ...resourceStats };
	}
}

function getResourceKindStats(
	statsByKey: AppMonitorData["resources"]["byKind"],
	rawKey: string,
): AppMonitorData["resources"]["byKind"][string] {
	const key = normalizeMetricKey(rawKey);
	statsByKey[key] ??= {
		events: 0,
		installed: 0,
		updated: 0,
		imported: 0,
		uninstalled: 0,
		enabled: 0,
		disabled: 0,
		reloaded: 0,
		permissionGrants: 0,
		permissionRevokes: 0,
		commandGrants: 0,
		commandRevokes: 0,
		permissionsChanged: 0,
		commandsChanged: 0,
	};
	return statsByKey[key];
}

function updateResourceOperationStats(
	stats: AppMonitorData["resources"]["byKind"][string],
	operation: string,
	permissionCount: number | undefined,
	commandCount: number | undefined,
): void {
	stats.events += 1;
	switch (operation) {
		case "installed":
			stats.installed += 1;
			break;
		case "updated":
			stats.updated += 1;
			break;
		case "imported":
			stats.imported += 1;
			break;
		case "uninstalled":
			stats.uninstalled += 1;
			break;
		case "enabled":
			stats.enabled += 1;
			break;
		case "disabled":
			stats.disabled += 1;
			break;
		case "reloaded":
			stats.reloaded += 1;
			break;
		case "permissions-granted":
			stats.permissionGrants += 1;
			stats.permissionsChanged += normalizeDelta(permissionCount ?? 0);
			break;
		case "permissions-revoked":
			stats.permissionRevokes += 1;
			stats.permissionsChanged += normalizeDelta(permissionCount ?? 0);
			break;
		case "commands-granted":
			stats.commandGrants += 1;
			stats.commandsChanged += normalizeDelta(commandCount ?? 0);
			break;
		case "commands-revoked":
			stats.commandRevokes += 1;
			stats.commandsChanged += normalizeDelta(commandCount ?? 0);
			break;
	}
}

function isMoreOperatedResource(
	stats: AppMonitorData["resources"]["mostOperated"],
	current: AppMonitorData["resources"]["mostOperated"],
): boolean {
	if (!stats) return false;
	if (!current) return true;
	return (
		stats.events > current.events ||
		(stats.events === current.events && stats.lastOperationAt > current.lastOperationAt)
	);
}

function recordSettingsChanged(
	data: AppMonitorData,
	event: Extract<AppMonitorEvent, { type: "settings.changed" }>,
	timestamp: number,
): void {
	const tab = normalizeMetricKey(event.tab);
	const action = normalizeMetricKey(event.action);
	const target = normalizeMetricKey(event.target);
	const value = event.value ? normalizeMetricKey(event.value) : "";
	if (tab === "unknown" || action === "unknown" || target === "unknown") return;
	const entryKey =
		value === "" || value === "unknown" ? `${tab}:${action}:${target}` : `${tab}:${action}:${target}:${value}`;
	data.settings.events += 1;
	data.settings.byAction[action] = (data.settings.byAction[action] ?? 0) + 1;
	data.settings.byTarget[target] = (data.settings.byTarget[target] ?? 0) + 1;
	if (value !== "" && value !== "unknown") {
		data.settings.byValue[value] = (data.settings.byValue[value] ?? 0) + 1;
	}
	const tabStats = getSettingsScopeStats(data.settings.byTab, tab);
	tabStats.events += 1;
	tabStats.byAction[action] = (tabStats.byAction[action] ?? 0) + 1;
	tabStats.byTarget[target] = (tabStats.byTarget[target] ?? 0) + 1;
	if (value !== "" && value !== "unknown") {
		tabStats.byValue[value] = (tabStats.byValue[value] ?? 0) + 1;
	}
	data.settings.byEntry[entryKey] ??= {
		tab,
		action,
		target,
		...(value === "" || value === "unknown" ? {} : { value }),
		used: 0,
		lastUsedAt: 0,
	};
	const stats = data.settings.byEntry[entryKey];
	stats.used += 1;
	stats.lastUsedAt = timestamp;
	data.settings.recent = { ...stats };
	if (isMoreUsedSetting(stats, data.settings.mostUsed)) {
		data.settings.mostUsed = { ...stats };
	}
}

function getSettingsScopeStats(
	statsByKey: AppMonitorData["settings"]["byTab"],
	rawKey: string,
): AppMonitorData["settings"]["byTab"][string] {
	const key = normalizeMetricKey(rawKey);
	statsByKey[key] ??= {
		events: 0,
		byAction: {},
		byTarget: {},
		byValue: {},
	};
	return statsByKey[key];
}

function isMoreUsedSetting(
	stats: AppMonitorData["settings"]["mostUsed"],
	current: AppMonitorData["settings"]["mostUsed"],
): boolean {
	if (!stats) return false;
	if (!current) return true;
	return stats.used > current.used || (stats.used === current.used && stats.lastUsedAt > current.lastUsedAt);
}
