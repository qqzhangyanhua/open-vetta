import { readCodingAgentBackgroundTasksObservation } from "@vetta/coding-agent/session-extensions";
import type { SessionEvent } from "@vetta/runtime-core";
import type { BackgroundCommandSnapshot } from "@vetta/runtime-tools";
import { getPetActionsByGroup, type PetActionGroupId, type PetActionId } from "../../shared/pet-actions.js";
import type { PetActivityState } from "../../shared/pet-ipc.js";

type SessionLifecyclePhase = Extract<SessionEvent, { type: "session.lifecycle" }>["phase"];
interface BackgroundTasksEvent {
	readonly tasks: readonly BackgroundCommandSnapshot[];
}

interface PetActionIntent {
	readonly groupId: PetActionGroupId;
	readonly actionId?: PetActionId;
}

interface PetPresentationIntent {
	readonly state?: PetActivityState;
	readonly action?: PetActionIntent;
}

export interface PetPresentation {
	readonly state?: PetActivityState;
	readonly actionId?: PetActionId;
}

export interface PetSessionEventContext {
	readonly startedToolArgs?: unknown;
}

interface SessionPetActionRule {
	readonly name: string;
	resolve(event: SessionEvent, context?: PetSessionEventContext): PetPresentationIntent | null;
}

const SEARCH_TOOL_NAMES = new Set([
	"grep",
	"glob",
	"find",
	"dir_tree",
	"ls",
	"tool_search",
	"recall",
	"kb_filter_by_tags",
	"kb_list_available_tags",
	"web_search",
]);

const DISCUSSION_TOOL_NAMES = new Set(["ask_user_question", "enter_plan_mode", "exit_plan_mode"]);
const COMMAND_TOOL_NAMES = new Set(["bash", "shell", "command", "run_command"]);

const DEBUG_COMMAND_RE = /(?:--inspect(?:-brk)?\b|\b(?:gdb|lldb|dlv|pdb|debugpy|ndb)\b)/i;
const DEPLOY_COMMAND_RE = /\b(?:git\s+push|deploy|publish|release)\b/i;
const COMMIT_COMMAND_RE = /\bgit\s+commit\b/i;
const TEST_COMMAND_RE =
	/\b(?:vitest|jest|pytest|go\s+test|cargo\s+test|swift\s+test|(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test(?::\S+)?)\b/i;
const WATCH_LOG_COMMAND_RE = /\b(?:tail\s+-f|journalctl)\b/i;
const COMPILE_COMMAND_RE =
	/\b(?:tsc|tsgo|vite\s+build|webpack|cargo\s+build|go\s+build|swift\s+build|gradle|make|(?:bun|npm|pnpm|yarn)\s+(?:run\s+build|install)|pip\s+install|compile|build)\b/i;

function extractCommandText(args: unknown): string | undefined {
	if (typeof args === "string") return args;
	if (!args || typeof args !== "object") return undefined;
	const record = args as Record<string, unknown>;
	if (typeof record.command === "string") return record.command;
	if (typeof record.cmd === "string") return record.cmd;
	return undefined;
}

function resolveCommandStartAction(command: string | undefined): PetActionId | undefined {
	if (!command) return undefined;
	if (DEBUG_COMMAND_RE.test(command)) return "penguin_breakpoint";
	if (DEPLOY_COMMAND_RE.test(command)) return "penguin_ship_deploy";
	if (TEST_COMMAND_RE.test(command) || WATCH_LOG_COMMAND_RE.test(command)) return "penguin_watch_terminal";
	if (COMPILE_COMMAND_RE.test(command)) return "penguin_wait_for_compile";
	return undefined;
}

function resolveCommandEndAction(command: string | undefined): PetActionId | undefined {
	if (!command) return undefined;
	if (COMMIT_COMMAND_RE.test(command)) return "penguin_commit_success";
	if (DEPLOY_COMMAND_RE.test(command)) return "penguin_ship_deploy";
	if (TEST_COMMAND_RE.test(command)) return "penguin_tests_passed_cheer";
	return resolveCommandStartAction(command);
}

function resolveToolStartAction(toolName: string, args: unknown): PetActionId | undefined {
	const normalized = toolName.trim().toLowerCase();
	if (SEARCH_TOOL_NAMES.has(normalized)) return "penguin_search_code";
	if (DISCUSSION_TOOL_NAMES.has(normalized)) return "penguin_rubber_duck";
	if (COMMAND_TOOL_NAMES.has(normalized)) return resolveCommandStartAction(extractCommandText(args));
	return undefined;
}

function resolveToolPhaseAction(toolName: string, label: string, args: unknown): PetActionId | undefined {
	if (/\b(?:debug|breakpoint|inspect)\b/i.test(label)) return "penguin_breakpoint";
	if (/\b(?:compile|build|install)\b/i.test(label)) return "penguin_wait_for_compile";
	if (/\b(?:test|log|watch)\b/i.test(label)) return "penguin_watch_terminal";
	return resolveToolStartAction(toolName, args);
}

const DEFAULT_ACTION_BY_GROUP = {
	idle: "stoat_spin_color_hula_hoop",
	working: "stoat_work_laptop_typing_desk_cushion",
	resting: "penguin_coffee_sip",
	feedback: "penguin_commit_success",
} satisfies Record<PetActionGroupId, PetActionId>;

const ACTION_BY_STATE = {
	idle: "stoat_spin_color_hula_hoop",
	thinking: "penguin_think_chin",
	working: "stoat_work_laptop_typing_desk_cushion",
	waiting_input: "penguin_coffee_sip",
	success: "penguin_tests_passed_cheer",
	error: "penguin_review_facepalm",
	paused: "penguin_nap_on_keyboard",
} satisfies Record<PetActivityState, PetActionId>;

const LIFECYCLE_INTENTS: Partial<Record<SessionLifecyclePhase, PetPresentationIntent>> = {
	agent_start: {
		state: "thinking",
		action: { groupId: "working", actionId: "penguin_think_chin" },
	},
	agent_end: {
		state: "success",
		action: { groupId: "feedback", actionId: "penguin_tests_passed_cheer" },
	},
	aborted: {
		state: "paused",
		action: { groupId: "resting", actionId: "penguin_nap_on_keyboard" },
	},
};

const EVENT_TYPE_INTENTS: Partial<Record<SessionEvent["type"], PetPresentationIntent>> = {
	"compaction.start": {
		state: "thinking",
		action: { groupId: "resting", actionId: "penguin_wait_for_compile" },
	},
	error: {
		state: "error",
		action: { groupId: "feedback", actionId: "penguin_review_facepalm" },
	},
};

const BACKGROUND_TASK_INTENTS: readonly {
	readonly intent: PetPresentationIntent;
	matches(event: BackgroundTasksEvent): boolean;
}[] = [
	{
		intent: {
			state: "working",
			action: { groupId: "working" },
		},
		matches: (event) => event.tasks.some((task) => task.status === "running"),
	},
	{
		intent: {
			state: "error",
			action: { groupId: "feedback", actionId: "penguin_review_facepalm" },
		},
		matches: (event) => event.tasks.some((task) => task.status === "failed" || task.status === "killed"),
	},
	{
		intent: {
			state: "success",
			action: { groupId: "feedback", actionId: "penguin_tests_passed_cheer" },
		},
		matches: (event) => event.tasks.length > 0 && event.tasks.every((task) => task.status === "completed"),
	},
];

const sessionPetActionRules: readonly SessionPetActionRule[] = [
	{
		name: "session-lifecycle",
		resolve: (event) => (event.type === "session.lifecycle" ? (LIFECYCLE_INTENTS[event.phase] ?? null) : null),
	},
	{
		name: "background-tasks",
		resolve: (event) => {
			const tasks = readCodingAgentBackgroundTasksObservation(event);
			return tasks ? (BACKGROUND_TASK_INTENTS.find((rule) => rule.matches({ tasks }))?.intent ?? null) : null;
		},
	},
	{
		name: "tool-start",
		resolve: (event) => {
			if (event.type !== "tool.start") return null;
			const actionId = resolveToolStartAction(event.toolName, event.args);
			return {
				state: "working",
				action: actionId ? { groupId: "working", actionId } : { groupId: "working" },
			};
		},
	},
	{
		name: "tool-phase",
		resolve: (event, context) => {
			if (event.type !== "tool.phase") return null;
			const actionId = resolveToolPhaseAction(event.toolName, event.label, context?.startedToolArgs);
			return {
				state: "working",
				action: actionId ? { groupId: "working", actionId } : { groupId: "working" },
			};
		},
	},
	{
		name: "tool-end",
		resolve: (event, context) => {
			if (event.type !== "tool.end") return null;
			if (event.isError) {
				return {
					state: "error",
					action: { groupId: "feedback", actionId: "penguin_review_facepalm" },
				};
			}
			const normalized = event.toolName.trim().toLowerCase();
			const actionId = COMMAND_TOOL_NAMES.has(normalized)
				? resolveCommandEndAction(extractCommandText(context?.startedToolArgs))
				: resolveToolStartAction(event.toolName, context?.startedToolArgs);
			return {
				state: "working",
				action: actionId ? { groupId: "working", actionId } : { groupId: "working" },
			};
		},
	},
	{
		name: "retry",
		resolve: (event) =>
			event.type === "retry.start"
				? {
						state: "working",
						action: { groupId: "working", actionId: "penguin_debug_scratch_laptop" },
					}
				: null,
	},
	{
		name: "thinking-phase",
		resolve: (event) =>
			(event.type === "session.lifecycle" && event.phase === "turn_start") || event.type === "model.request.started"
				? { state: "thinking", action: { groupId: "working", actionId: "penguin_think_chin" } }
				: null,
	},
	{
		name: "event-type",
		resolve: (event) => {
			if (event.channel === "assistant") return null;
			return EVENT_TYPE_INTENTS[event.type] ?? null;
		},
	},
];

function resolvePetActionIntent(intent: PetActionIntent): PetActionId {
	return intent.actionId ?? DEFAULT_ACTION_BY_GROUP[intent.groupId] ?? getPetActionsByGroup(intent.groupId)[0].id;
}

function resolvePetPresentationIntent(intent: PetPresentationIntent): PetPresentation {
	return {
		...(intent.state ? { state: intent.state } : {}),
		...(intent.action ? { actionId: resolvePetActionIntent(intent.action) } : {}),
	};
}

export function createPetStatePresentation(
	state: PetActivityState,
): PetPresentation & { state: PetActivityState; actionId: PetActionId } {
	return {
		state,
		actionId: ACTION_BY_STATE[state],
	};
}

export function mapSessionEventToPetPresentation(
	event: SessionEvent,
	context?: PetSessionEventContext,
): PetPresentation | null {
	for (const rule of sessionPetActionRules) {
		const intent = rule.resolve(event, context);
		if (intent) return resolvePetPresentationIntent(intent);
	}
	return null;
}

export function mapSessionEventToPetAction(event: SessionEvent, context?: PetSessionEventContext): PetActionId | null {
	return mapSessionEventToPetPresentation(event, context)?.actionId ?? null;
}
