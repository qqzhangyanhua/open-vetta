import {
	asRecord,
	findMostOperatedResource,
	findMostOperatedResourcesByKind,
	findMostUsedPromptRef,
	findMostUsedSettingsEntry,
	findRecentPromptRef,
	findRecentResource,
	findRecentResourcesByKind,
	findRecentSettingsEntry,
	normalizeAmount,
	normalizeCount,
	normalizeCountRecord,
	normalizeDayKey,
	normalizeImageExtremum,
	normalizeImageFormatStatsByFormat,
	normalizeInputActionStatsRecord,
	normalizeInputActionUsageStatsRecord,
	normalizePromptRefStats,
	normalizePromptRefStatsRecord,
	normalizeResourceKindStatsRecord,
	normalizeResourceStatsRecord,
	normalizeResourceStatsSnapshot,
	normalizeResourceStatsSnapshotRecord,
	normalizeSettingsScopeStatsRecord,
	normalizeSettingsUsageStats,
	normalizeSettingsUsageStatsRecord,
	normalizeToolStatsByName,
} from "./app-monitor-normalizers.js";
import { APP_MONITOR_SCHEMA_VERSION, type AppMonitorData } from "./app-monitor-types.js";
import { createEmptyHourlyTokens, normalizeHourlyTokens, normalizeModelUsageRecord } from "./app-monitor-usage.js";

export {
	APP_MONITOR_SCHEMA_VERSION,
	type AppMonitorData,
	type AppMonitorImageExtremum,
	type AppMonitorImageFormatStats,
	type AppMonitorInputActionStats,
	type AppMonitorInputActionUsageStats,
	type AppMonitorPromptRefStats,
	type AppMonitorResourceKindStats,
	type AppMonitorResourceStats,
	type AppMonitorSettingsScopeStats,
	type AppMonitorSettingsUsageStats,
	type AppMonitorToolStats,
} from "./app-monitor-types.js";

function formatLocalDayKey(timestamp: number): string {
	const date = new Date(timestamp);
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

export function createDefaultAppMonitorData(now = Date.now()): AppMonitorData {
	const currentDay = formatLocalDayKey(now);
	return {
		schemaVersion: APP_MONITOR_SCHEMA_VERSION,
		createdAt: now,
		updatedAt: now,
		durations: {
			foregroundActiveMs: 0,
			foregroundInactiveMs: 0,
			backgroundMs: 0,
		},
		sessions: {
			interactive: 0,
			batch: 0,
			automation: 0,
			swarmWorkers: 0,
			turns: 0,
			messages: 0,
		},
		tools: {
			started: 0,
			completed: 0,
			failed: 0,
			totalDurationMs: 0,
			byName: {},
		},
		batchTasks: {
			projectsCreated: 0,
			runsStarted: 0,
		},
		automationTasks: {
			tasksCreated: 0,
			runsStarted: 0,
		},
		usage: {
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			costTotal: 0,
			requests: 0,
			byModel: {},
			hourlyTokens: createEmptyHourlyTokens(),
		},
		compactions: {
			started: 0,
			succeeded: 0,
			failed: 0,
		},
		errors: {
			runtime: 0,
			provider: 0,
			tool: 0,
			extension: 0,
		},
		engagement: {
			currentDay,
			lastActiveDay: "",
			activeDayStreak: 0,
			todayForegroundActiveMs: 0,
			todayMessages: 0,
			longestConversationTurns: 0,
			longestConversationMessages: 0,
		},
		knowledgeBase: {
			processingInputTokens: 0,
			processingOutputTokens: 0,
			processingCacheReadTokens: 0,
			processingCacheWriteTokens: 0,
			processingCostTotal: 0,
			processingRounds: 0,
			filesProcessed: 0,
			filesFailed: 0,
			kbCount: 0,
			totalSourceFiles: 0,
			wikiPageCount: 0,
			manualScanCount: 0,
			retryFailedCount: 0,
			clearWikiCount: 0,
			filesAdded: 0,
			filesDeleted: 0,
		},
		inputAttachments: {
			events: 0,
			bySource: {},
			files: {
				added: 0,
				directories: 0,
				totalSizeBytes: 0,
				byExtension: {},
			},
			images: {
				added: 0,
				totalSizeBytes: 0,
				byFormat: {},
				largest: null,
				smallest: null,
				maxWidth: 0,
				maxHeight: 0,
				maxPixels: 0,
				minWidth: 0,
				minHeight: 0,
				minPixels: 0,
			},
			used: {
				events: 0,
				files: {
					used: 0,
					directories: 0,
					totalSizeBytes: 0,
					byExtension: {},
				},
				images: {
					used: 0,
					totalSizeBytes: 0,
					byFormat: {},
					largest: null,
					smallest: null,
					maxWidth: 0,
					maxHeight: 0,
					maxPixels: 0,
					minWidth: 0,
					minHeight: 0,
					minPixels: 0,
				},
			},
		},
		inputActions: {
			events: 0,
			activated: 0,
			deactivated: 0,
			byKind: {},
			byAction: {},
			used: {
				events: 0,
				actions: 0,
				byKind: {},
				byAction: {},
			},
		},
		inputPromptRefs: {
			events: 0,
			skills: 0,
			byKind: {},
			byName: {},
			byRef: {},
			mostUsed: null,
			mostUsedSkill: null,
			recent: null,
			recentSkill: null,
		},
		resources: {
			events: 0,
			byKind: {},
			bySource: {},
			byOperation: {},
			byResource: {},
			mostOperated: null,
			mostOperatedByKind: {},
			recent: null,
			recentByKind: {},
		},
		settings: {
			events: 0,
			byTab: {},
			byAction: {},
			byTarget: {},
			byValue: {},
			byEntry: {},
			mostUsed: null,
			recent: null,
		},
	};
}

export function normalizeAppMonitorData(value: unknown): AppMonitorData {
	const data = asRecord(value);
	const defaults = createDefaultAppMonitorData();
	const durations = asRecord(data.durations);
	const sessions = asRecord(data.sessions);
	const tools = asRecord(data.tools);
	const batchTasks = asRecord(data.batchTasks);
	const automationTasks = asRecord(data.automationTasks);
	const usage = asRecord(data.usage);
	const compactions = asRecord(data.compactions);
	const errors = asRecord(data.errors);
	const engagement = asRecord(data.engagement);
	const knowledgeBase = asRecord(data.knowledgeBase);
	const inputAttachments = asRecord(data.inputAttachments);
	const inputAttachmentFiles = asRecord(inputAttachments.files);
	const inputAttachmentImages = asRecord(inputAttachments.images);
	const inputAttachmentsUsed = asRecord(inputAttachments.used);
	const inputAttachmentsUsedFiles = asRecord(inputAttachmentsUsed.files);
	const inputAttachmentsUsedImages = asRecord(inputAttachmentsUsed.images);
	const inputActions = asRecord(data.inputActions);
	const inputActionsUsed = asRecord(inputActions.used);
	const inputPromptRefs = asRecord(data.inputPromptRefs);
	const inputPromptRefsByRef = normalizePromptRefStatsRecord(inputPromptRefs.byRef);
	const resources = asRecord(data.resources);
	const resourcesByResource = normalizeResourceStatsRecord(resources.byResource);
	const settings = asRecord(data.settings);
	const settingsByEntry = normalizeSettingsUsageStatsRecord(settings.byEntry);

	return {
		schemaVersion: APP_MONITOR_SCHEMA_VERSION,
		createdAt: normalizeCount(data.createdAt) || defaults.createdAt,
		updatedAt: normalizeCount(data.updatedAt) || defaults.updatedAt,
		durations: {
			foregroundActiveMs: normalizeCount(durations.foregroundActiveMs),
			foregroundInactiveMs: normalizeCount(durations.foregroundInactiveMs),
			backgroundMs: normalizeCount(durations.backgroundMs),
		},
		sessions: {
			interactive: normalizeCount(sessions.interactive),
			batch: normalizeCount(sessions.batch),
			automation: normalizeCount(sessions.automation),
			swarmWorkers: normalizeCount(sessions.swarmWorkers),
			turns: normalizeCount(sessions.turns),
			messages: normalizeCount(sessions.messages),
		},
		tools: {
			started: normalizeCount(tools.started),
			completed: normalizeCount(tools.completed),
			failed: normalizeCount(tools.failed),
			totalDurationMs: normalizeCount(tools.totalDurationMs),
			byName: normalizeToolStatsByName(tools.byName),
		},
		batchTasks: {
			projectsCreated: normalizeCount(batchTasks.projectsCreated),
			runsStarted: normalizeCount(batchTasks.runsStarted),
		},
		automationTasks: {
			tasksCreated: normalizeCount(automationTasks.tasksCreated),
			runsStarted: normalizeCount(automationTasks.runsStarted),
		},
		usage: {
			inputTokens: normalizeCount(usage.inputTokens),
			outputTokens: normalizeCount(usage.outputTokens),
			cacheReadTokens: normalizeCount(usage.cacheReadTokens),
			cacheWriteTokens: normalizeCount(usage.cacheWriteTokens),
			costTotal: normalizeAmount(usage.costTotal),
			requests: normalizeCount(usage.requests),
			byModel: normalizeModelUsageRecord(usage.byModel),
			hourlyTokens: normalizeHourlyTokens(usage.hourlyTokens),
		},
		compactions: {
			started: normalizeCount(compactions.started),
			succeeded: normalizeCount(compactions.succeeded),
			failed: normalizeCount(compactions.failed),
		},
		errors: {
			runtime: normalizeCount(errors.runtime),
			provider: normalizeCount(errors.provider),
			tool: normalizeCount(errors.tool),
			extension: normalizeCount(errors.extension) + normalizeCount(errors.mcp),
		},
		engagement: {
			currentDay: normalizeDayKey(engagement.currentDay) || defaults.engagement.currentDay,
			lastActiveDay: normalizeDayKey(engagement.lastActiveDay),
			activeDayStreak: normalizeCount(engagement.activeDayStreak),
			todayForegroundActiveMs: normalizeCount(engagement.todayForegroundActiveMs),
			todayMessages: normalizeCount(engagement.todayMessages),
			longestConversationTurns: normalizeCount(engagement.longestConversationTurns),
			longestConversationMessages: normalizeCount(engagement.longestConversationMessages),
		},
		knowledgeBase: {
			processingInputTokens: normalizeCount(knowledgeBase.processingInputTokens),
			processingOutputTokens: normalizeCount(knowledgeBase.processingOutputTokens),
			processingCacheReadTokens: normalizeCount(knowledgeBase.processingCacheReadTokens),
			processingCacheWriteTokens: normalizeCount(knowledgeBase.processingCacheWriteTokens),
			processingCostTotal: normalizeAmount(knowledgeBase.processingCostTotal),
			processingRounds: normalizeCount(knowledgeBase.processingRounds),
			filesProcessed: normalizeCount(knowledgeBase.filesProcessed),
			filesFailed: normalizeCount(knowledgeBase.filesFailed),
			kbCount: normalizeCount(knowledgeBase.kbCount),
			totalSourceFiles: normalizeCount(knowledgeBase.totalSourceFiles),
			wikiPageCount: normalizeCount(knowledgeBase.wikiPageCount),
			manualScanCount: normalizeCount(knowledgeBase.manualScanCount),
			retryFailedCount: normalizeCount(knowledgeBase.retryFailedCount),
			clearWikiCount: normalizeCount(knowledgeBase.clearWikiCount),
			filesAdded: normalizeCount(knowledgeBase.filesAdded),
			filesDeleted: normalizeCount(knowledgeBase.filesDeleted),
		},
		inputAttachments: {
			events: normalizeCount(inputAttachments.events),
			bySource: normalizeCountRecord(inputAttachments.bySource),
			files: {
				added: normalizeCount(inputAttachmentFiles.added),
				directories: normalizeCount(inputAttachmentFiles.directories),
				totalSizeBytes: normalizeCount(inputAttachmentFiles.totalSizeBytes),
				byExtension: normalizeCountRecord(inputAttachmentFiles.byExtension),
			},
			images: {
				added: normalizeCount(inputAttachmentImages.added),
				totalSizeBytes: normalizeCount(inputAttachmentImages.totalSizeBytes),
				byFormat: normalizeImageFormatStatsByFormat(inputAttachmentImages.byFormat),
				largest: normalizeImageExtremum(inputAttachmentImages.largest),
				smallest: normalizeImageExtremum(inputAttachmentImages.smallest),
				maxWidth: normalizeCount(inputAttachmentImages.maxWidth),
				maxHeight: normalizeCount(inputAttachmentImages.maxHeight),
				maxPixels: normalizeCount(inputAttachmentImages.maxPixels),
				minWidth: normalizeCount(inputAttachmentImages.minWidth),
				minHeight: normalizeCount(inputAttachmentImages.minHeight),
				minPixels: normalizeCount(inputAttachmentImages.minPixels),
			},
			used: {
				events: normalizeCount(inputAttachmentsUsed.events),
				files: {
					used: normalizeCount(inputAttachmentsUsedFiles.used),
					directories: normalizeCount(inputAttachmentsUsedFiles.directories),
					totalSizeBytes: normalizeCount(inputAttachmentsUsedFiles.totalSizeBytes),
					byExtension: normalizeCountRecord(inputAttachmentsUsedFiles.byExtension),
				},
				images: {
					used: normalizeCount(inputAttachmentsUsedImages.used),
					totalSizeBytes: normalizeCount(inputAttachmentsUsedImages.totalSizeBytes),
					byFormat: normalizeImageFormatStatsByFormat(inputAttachmentsUsedImages.byFormat),
					largest: normalizeImageExtremum(inputAttachmentsUsedImages.largest),
					smallest: normalizeImageExtremum(inputAttachmentsUsedImages.smallest),
					maxWidth: normalizeCount(inputAttachmentsUsedImages.maxWidth),
					maxHeight: normalizeCount(inputAttachmentsUsedImages.maxHeight),
					maxPixels: normalizeCount(inputAttachmentsUsedImages.maxPixels),
					minWidth: normalizeCount(inputAttachmentsUsedImages.minWidth),
					minHeight: normalizeCount(inputAttachmentsUsedImages.minHeight),
					minPixels: normalizeCount(inputAttachmentsUsedImages.minPixels),
				},
			},
		},
		inputActions: {
			events: normalizeCount(inputActions.events),
			activated: normalizeCount(inputActions.activated),
			deactivated: normalizeCount(inputActions.deactivated),
			byKind: normalizeInputActionStatsRecord(inputActions.byKind),
			byAction: normalizeInputActionStatsRecord(inputActions.byAction),
			used: {
				events: normalizeCount(inputActionsUsed.events),
				actions: normalizeCount(inputActionsUsed.actions),
				byKind: normalizeInputActionUsageStatsRecord(inputActionsUsed.byKind),
				byAction: normalizeInputActionUsageStatsRecord(inputActionsUsed.byAction),
			},
		},
		inputPromptRefs: {
			events: normalizeCount(inputPromptRefs.events),
			skills: normalizeCount(inputPromptRefs.skills),
			byKind: normalizeCountRecord(inputPromptRefs.byKind),
			byName: normalizeCountRecord(inputPromptRefs.byName),
			byRef: inputPromptRefsByRef,
			mostUsed: normalizePromptRefStats(inputPromptRefs.mostUsed) ?? findMostUsedPromptRef(inputPromptRefsByRef),
			mostUsedSkill:
				normalizePromptRefStats(inputPromptRefs.mostUsedSkill) ??
				findMostUsedPromptRef(inputPromptRefsByRef, "skill"),
			recent: normalizePromptRefStats(inputPromptRefs.recent) ?? findRecentPromptRef(inputPromptRefsByRef),
			recentSkill:
				normalizePromptRefStats(inputPromptRefs.recentSkill) ?? findRecentPromptRef(inputPromptRefsByRef, "skill"),
		},
		resources: {
			events: normalizeCount(resources.events),
			byKind: normalizeResourceKindStatsRecord(resources.byKind),
			bySource: normalizeCountRecord(resources.bySource),
			byOperation: normalizeCountRecord(resources.byOperation),
			byResource: resourcesByResource,
			mostOperated:
				normalizeResourceStatsSnapshot(resources.mostOperated) ?? findMostOperatedResource(resourcesByResource),
			mostOperatedByKind: {
				...findMostOperatedResourcesByKind(resourcesByResource),
				...normalizeResourceStatsSnapshotRecord(resources.mostOperatedByKind),
			},
			recent: normalizeResourceStatsSnapshot(resources.recent) ?? findRecentResource(resourcesByResource),
			recentByKind: {
				...findRecentResourcesByKind(resourcesByResource),
				...normalizeResourceStatsSnapshotRecord(resources.recentByKind),
			},
		},
		settings: {
			events: normalizeCount(settings.events),
			byTab: normalizeSettingsScopeStatsRecord(settings.byTab),
			byAction: normalizeCountRecord(settings.byAction),
			byTarget: normalizeCountRecord(settings.byTarget),
			byValue: normalizeCountRecord(settings.byValue),
			byEntry: settingsByEntry,
			mostUsed: normalizeSettingsUsageStats(settings.mostUsed) ?? findMostUsedSettingsEntry(settingsByEntry),
			recent: normalizeSettingsUsageStats(settings.recent) ?? findRecentSettingsEntry(settingsByEntry),
		},
	};
}
