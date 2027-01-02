import type { AppMonitorUsageAggregate } from "./app-monitor-usage.js";

export const APP_MONITOR_SCHEMA_VERSION = 1;

export interface AppMonitorToolStats {
	started: number;
	completed: number;
	failed: number;
	totalDurationMs: number;
}

export interface AppMonitorImageFormatStats {
	count: number;
	totalSizeBytes: number;
}

export interface AppMonitorImageExtremum {
	format: string;
	sizeBytes: number;
	width: number;
	height: number;
	pixels: number;
}

export interface AppMonitorInputActionStats {
	toggles: number;
	activated: number;
	deactivated: number;
}

export interface AppMonitorInputActionUsageStats {
	used: number;
}

export interface AppMonitorPromptRefStats {
	kind: string;
	name: string;
	used: number;
	lastUsedAt: number;
}

export interface AppMonitorResourceKindStats {
	events: number;
	installed: number;
	updated: number;
	imported: number;
	uninstalled: number;
	enabled: number;
	disabled: number;
	reloaded: number;
	permissionGrants: number;
	permissionRevokes: number;
	commandGrants: number;
	commandRevokes: number;
	permissionsChanged: number;
	commandsChanged: number;
}

export interface AppMonitorResourceStats extends AppMonitorResourceKindStats {
	kind: string;
	id: string;
	lastOperation: string;
	lastOperationAt: number;
	source?: string;
	system: boolean;
}

export interface AppMonitorSettingsScopeStats {
	events: number;
	byAction: Record<string, number>;
	byTarget: Record<string, number>;
	byValue: Record<string, number>;
}

export interface AppMonitorSettingsUsageStats {
	tab: string;
	action: string;
	target: string;
	value?: string;
	used: number;
	lastUsedAt: number;
}

export interface AppMonitorData {
	schemaVersion: typeof APP_MONITOR_SCHEMA_VERSION;
	createdAt: number;
	updatedAt: number;
	durations: {
		foregroundActiveMs: number;
		foregroundInactiveMs: number;
		backgroundMs: number;
	};
	sessions: {
		interactive: number;
		batch: number;
		automation: number;
		/** Swarm workers whose usage is counted toward their coordinator's session. */
		swarmWorkers: number;
		turns: number;
		messages: number;
	};
	tools: {
		started: number;
		completed: number;
		failed: number;
		totalDurationMs: number;
		byName: Record<string, AppMonitorToolStats>;
	};
	batchTasks: {
		projectsCreated: number;
		runsStarted: number;
	};
	automationTasks: {
		tasksCreated: number;
		runsStarted: number;
	};
	usage: AppMonitorUsageAggregate;
	compactions: {
		started: number;
		succeeded: number;
		failed: number;
	};
	errors: {
		runtime: number;
		provider: number;
		tool: number;
		extension: number;
	};
	engagement: {
		currentDay: string;
		lastActiveDay: string;
		activeDayStreak: number;
		todayForegroundActiveMs: number;
		todayMessages: number;
		longestConversationTurns: number;
		longestConversationMessages: number;
	};
	knowledgeBase: {
		processingInputTokens: number;
		processingOutputTokens: number;
		processingCacheReadTokens: number;
		processingCacheWriteTokens: number;
		processingCostTotal: number;
		processingRounds: number;
		filesProcessed: number;
		filesFailed: number;
		kbCount: number;
		totalSourceFiles: number;
		wikiPageCount: number;
		manualScanCount: number;
		retryFailedCount: number;
		clearWikiCount: number;
		filesAdded: number;
		filesDeleted: number;
	};
	inputAttachments: {
		events: number;
		bySource: Record<string, number>;
		files: {
			added: number;
			directories: number;
			totalSizeBytes: number;
			byExtension: Record<string, number>;
		};
		images: {
			added: number;
			totalSizeBytes: number;
			byFormat: Record<string, AppMonitorImageFormatStats>;
			largest: AppMonitorImageExtremum | null;
			smallest: AppMonitorImageExtremum | null;
			maxWidth: number;
			maxHeight: number;
			maxPixels: number;
			minWidth: number;
			minHeight: number;
			minPixels: number;
		};
		used: {
			events: number;
			files: {
				used: number;
				directories: number;
				totalSizeBytes: number;
				byExtension: Record<string, number>;
			};
			images: {
				used: number;
				totalSizeBytes: number;
				byFormat: Record<string, AppMonitorImageFormatStats>;
				largest: AppMonitorImageExtremum | null;
				smallest: AppMonitorImageExtremum | null;
				maxWidth: number;
				maxHeight: number;
				maxPixels: number;
				minWidth: number;
				minHeight: number;
				minPixels: number;
			};
		};
	};
	inputActions: {
		events: number;
		activated: number;
		deactivated: number;
		byKind: Record<string, AppMonitorInputActionStats>;
		byAction: Record<string, AppMonitorInputActionStats>;
		used: {
			events: number;
			actions: number;
			byKind: Record<string, AppMonitorInputActionUsageStats>;
			byAction: Record<string, AppMonitorInputActionUsageStats>;
		};
	};
	inputPromptRefs: {
		events: number;
		skills: number;
		byKind: Record<string, number>;
		byName: Record<string, number>;
		byRef: Record<string, AppMonitorPromptRefStats>;
		mostUsed: AppMonitorPromptRefStats | null;
		mostUsedSkill: AppMonitorPromptRefStats | null;
		recent: AppMonitorPromptRefStats | null;
		recentSkill: AppMonitorPromptRefStats | null;
	};
	resources: {
		events: number;
		byKind: Record<string, AppMonitorResourceKindStats>;
		bySource: Record<string, number>;
		byOperation: Record<string, number>;
		byResource: Record<string, AppMonitorResourceStats>;
		mostOperated: AppMonitorResourceStats | null;
		mostOperatedByKind: Record<string, AppMonitorResourceStats>;
		recent: AppMonitorResourceStats | null;
		recentByKind: Record<string, AppMonitorResourceStats>;
	};
	settings: {
		events: number;
		byTab: Record<string, AppMonitorSettingsScopeStats>;
		byAction: Record<string, number>;
		byTarget: Record<string, number>;
		byValue: Record<string, number>;
		byEntry: Record<string, AppMonitorSettingsUsageStats>;
		mostUsed: AppMonitorSettingsUsageStats | null;
		recent: AppMonitorSettingsUsageStats | null;
	};
}
