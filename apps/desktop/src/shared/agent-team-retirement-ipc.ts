import type { AgentProfileRetirementNotice } from "./agent-profile-retirement.js";
import type { AgentTeamRetirementNotice } from "./agent-team-retirement.js";
import { invokeChannel } from "./ipc-contract.js";

export const AGENT_TEAM_RETIREMENT_CHANNELS = {
	TAKE_NOTICE: invokeChannel<[], AgentTeamRetirementNotice | null>("vetta:agent-team-retirement:take-notice"),
	TAKE_PROFILE_NOTICE: invokeChannel<[], AgentProfileRetirementNotice | null>(
		"vetta:agent-team-retirement:take-profile-notice",
	),
} as const;
