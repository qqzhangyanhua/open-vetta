import type {
	AutomationInboundWebhookSecretResult,
	AutomationInboundWebhookStatus,
	AutomationSessionLink,
	AutomationTaskEvent,
	AutomationTaskInput,
	AutomationTaskPatch,
	ScheduledTask,
	TaskExecutionRecord,
} from "./automation.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

export const SCHEDULER_CHANNELS = {
	GET_TASKS: invokeChannel<[], ScheduledTask[]>("vetta:scheduler:get-tasks"),
	CREATE_TASK: invokeChannel<[task: AutomationTaskInput], ScheduledTask>("vetta:scheduler:create-task"),
	UPDATE_TASK: invokeChannel<[id: string, patch: AutomationTaskPatch], void>("vetta:scheduler:update-task"),
	DELETE_TASK: invokeChannel<[id: string], void>("vetta:scheduler:delete-task"),
	TOGGLE_TASK: invokeChannel<[id: string], void>("vetta:scheduler:toggle-task"),
	DISABLE_TASK: invokeChannel<[id: string], void>("vetta:scheduler:disable-task"),
	GET_RECORDS: invokeChannel<[taskId: string], TaskExecutionRecord[]>("vetta:scheduler:get-records"),
	GET_RUNNING: invokeChannel<[], string[]>("vetta:scheduler:get-running"),
	GET_SESSION_LINKS: invokeChannel<[], AutomationSessionLink[]>("vetta:scheduler:get-session-links"),
	RUN_NOW: invokeChannel<[taskId: string], void>("vetta:scheduler:run-now"),
	ABORT: invokeChannel<[taskId: string], void>("vetta:scheduler:abort"),
	INBOUND_WEBHOOK_GET: invokeChannel<[taskId: string], AutomationInboundWebhookStatus>(
		"vetta:scheduler:inbound-webhook-get",
	),
	INBOUND_WEBHOOK_SET_ENABLED: invokeChannel<[taskId: string, enabled: boolean], AutomationInboundWebhookStatus>(
		"vetta:scheduler:inbound-webhook-set-enabled",
	),
	INBOUND_WEBHOOK_REVEAL: invokeChannel<[taskId: string], AutomationInboundWebhookSecretResult>(
		"vetta:scheduler:inbound-webhook-reveal",
	),
	INBOUND_WEBHOOK_ROTATE: invokeChannel<[taskId: string], AutomationInboundWebhookSecretResult>(
		"vetta:scheduler:inbound-webhook-rotate",
	),
	EVENT: eventChannel<[event: AutomationTaskEvent]>("vetta:scheduler:event"),
} as const;
