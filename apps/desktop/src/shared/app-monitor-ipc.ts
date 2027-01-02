import type {
	AchievementUsageStats,
	AppMonitorPromptRefUsageMap,
	UsageReport,
} from "../preload/api-types/app-monitor.js";
import { invokeChannel } from "./ipc-contract.js";

export const APP_MONITOR_CHANNELS = {
	// renderer → main 单向 send（旁路埋点不阻塞交互）
	USER_ACTIVITY: "vetta:app-monitor:user-activity",
	RECORD_EVENT: "vetta:app-monitor:record-event",
	GET_ACHIEVEMENT_USAGE: invokeChannel<[], AchievementUsageStats>("vetta:app-monitor:get-achievement-usage"),
	GET_PROMPT_REF_USAGE: invokeChannel<[], AppMonitorPromptRefUsageMap>("vetta:app-monitor:get-prompt-ref-usage"),
	GET_USAGE_REPORT: invokeChannel<[], UsageReport>("vetta:app-monitor:get-usage-report"),
} as const;
