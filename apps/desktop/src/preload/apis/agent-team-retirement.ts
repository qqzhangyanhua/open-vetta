import type { IpcRenderer } from "electron";
import { AGENT_TEAM_RETIREMENT_CHANNELS } from "../../shared/agent-team-retirement-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc } from "./helper.js";

export function createAgentTeamRetirementApi(ipc: IpcRenderer): Pick<DesktopApi, "agentTeamRetirement"> {
	return {
		agentTeamRetirement: {
			takeNotice: () => invokeIpc(ipc, AGENT_TEAM_RETIREMENT_CHANNELS.TAKE_NOTICE),
			takeProfileNotice: () => invokeIpc(ipc, AGENT_TEAM_RETIREMENT_CHANNELS.TAKE_PROFILE_NOTICE),
		},
	};
}
