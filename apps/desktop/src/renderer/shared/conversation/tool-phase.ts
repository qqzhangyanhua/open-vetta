import { SWARM_TOOL_PHASES } from "@vetta/coding-agent/session-extensions";
import type { TFunction } from "i18next";
import { EXTERNAL_DELEGATION_PHASES } from "../../../shared/external-delegation";

/**
 * A tool call's phase as the user reads it. Swarm and external delegation phases are keys to translate;
 * any other is shown as reported.
 */
export function toolPhaseText(phase: string, t: TFunction<"chat">): string {
	switch (phase) {
		case SWARM_TOOL_PHASES.preparingCopies:
			return t("toolCall.phase.preparingCopies");
		case SWARM_TOOL_PHASES.commandQueued:
			return t("toolCall.phase.commandQueued");
		case SWARM_TOOL_PHASES.commandRunning:
			return t("toolCall.phase.commandRunning");
		case EXTERNAL_DELEGATION_PHASES.starting:
			return t("toolCall.phase.delegationStarting");
		case EXTERNAL_DELEGATION_PHASES.working:
			return t("toolCall.phase.delegationWorking");
		case EXTERNAL_DELEGATION_PHASES.permission:
			return t("toolCall.phase.delegationPermission");
		case EXTERNAL_DELEGATION_PHASES.question:
			return t("toolCall.phase.delegationQuestion");
		case EXTERNAL_DELEGATION_PHASES.auth:
			return t("toolCall.phase.delegationAuth");
		case EXTERNAL_DELEGATION_PHASES.waiting:
			return t("toolCall.phase.delegationWaiting");
		case EXTERNAL_DELEGATION_PHASES.readingReply:
			return t("toolCall.phase.delegationReadingReply");
		default:
			return phase;
	}
}
