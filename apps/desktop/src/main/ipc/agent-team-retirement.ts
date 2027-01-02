import { join } from "node:path";
import { getVettaHomePath } from "@vetta/action-rpc";
import type { AgentProfileRetirementNotice } from "../../shared/agent-profile-retirement.js";
import type { AgentTeamRetirementNotice } from "../../shared/agent-team-retirement.js";
import { AGENT_TEAM_RETIREMENT_CHANNELS } from "../../shared/agent-team-retirement-ipc.js";
import { takeAgentProfileRetirementNotice } from "../agent-team-retirement/agent-profile-retirement-report.js";
import { takeAgentTeamRetirementNotice } from "../agent-team-retirement/agent-team-retirement-report.js";
import { whenLegacyAgentDataRetired } from "../agent-team-retirement/agent-team-retirement-startup.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export function registerAgentTeamRetirementIpc(): () => void {
	return composeDisposers(
		handleIpc(AGENT_TEAM_RETIREMENT_CHANNELS.TAKE_NOTICE, async (): Promise<AgentTeamRetirementNotice | null> => {
			await whenLegacyAgentDataRetired();
			return takeAgentTeamRetirementNotice(join(getVettaHomePath(), "archive", "agent-team"));
		}),
		handleIpc(
			AGENT_TEAM_RETIREMENT_CHANNELS.TAKE_PROFILE_NOTICE,
			async (): Promise<AgentProfileRetirementNotice | null> => {
				await whenLegacyAgentDataRetired();
				return takeAgentProfileRetirementNotice(join(getVettaHomePath(), "archive", "agent-profiles"));
			},
		),
	);
}
