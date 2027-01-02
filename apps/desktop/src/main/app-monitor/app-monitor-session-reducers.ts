import type { UsageTokenTotals } from "../../preload/api-types/app-monitor.js";
import { formatDayKey, getPreviousDayKey } from "./app-monitor-calendar.js";
import type { AppMonitorData } from "./app-monitor-data.js";
import { normalizeSafeIdentifier } from "./app-monitor-event-reducers.js";

export interface SessionEngagementStats {
	turns: number;
	messages: number;
}

export function emptyUsageTotals(): UsageTokenTotals {
	return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costTotal: 0, requests: 0 };
}

export function ensureEngagementDay(data: AppMonitorData, dayKey: string): void {
	if (data.engagement.currentDay === dayKey) return;
	data.engagement.currentDay = dayKey;
	data.engagement.todayForegroundActiveMs = 0;
	data.engagement.todayMessages = 0;
}

export function markActiveDay(data: AppMonitorData, timestamp: number, reportingTimeZone: string): void {
	const dayKey = formatDayKey(timestamp, reportingTimeZone);
	ensureEngagementDay(data, dayKey);
	if (data.engagement.lastActiveDay === dayKey) return;
	data.engagement.activeDayStreak =
		data.engagement.lastActiveDay === getPreviousDayKey(timestamp, reportingTimeZone)
			? data.engagement.activeDayStreak + 1
			: 1;
	data.engagement.lastActiveDay = dayKey;
}

export function updateLongestConversation(data: AppMonitorData, stats: SessionEngagementStats): void {
	data.engagement.longestConversationTurns = Math.max(data.engagement.longestConversationTurns, stats.turns);
	data.engagement.longestConversationMessages = Math.max(data.engagement.longestConversationMessages, stats.messages);
}

export function recordToolStart(data: AppMonitorData, rawToolName: string): void {
	const stats = getToolStats(data, rawToolName);
	if (!stats) return;
	stats.started += 1;
}

export function recordToolEnd(data: AppMonitorData, rawToolName: string, isError: boolean, durationMs: number): void {
	const stats = getToolStats(data, rawToolName);
	if (!stats) return;
	stats.completed += 1;
	if (isError) stats.failed += 1;
	stats.totalDurationMs += Math.max(0, durationMs);
}

function getToolStats(
	data: AppMonitorData,
	rawToolName: string,
): AppMonitorData["tools"]["byName"][string] | undefined {
	const toolName = normalizeSafeIdentifier(rawToolName);
	if (!toolName) return undefined;
	data.tools.byName[toolName] ??= {
		started: 0,
		completed: 0,
		failed: 0,
		totalDurationMs: 0,
	};
	return data.tools.byName[toolName];
}
