import { BrowserWindow } from "electron";
import {
	AGENT_ACCOUNTS_CHANNELS,
	type AgentAccountSignInProgress,
	type AgentAccountsSnapshot,
} from "../../shared/agent-accounts-ipc.js";
import { getSpaceStore } from "../spaces/space-store-instance.js";
import { normalizeWorkspacePath } from "./routing.js";
import { AgentAccountsService } from "./service.js";

let service: AgentAccountsService | undefined;

function broadcastChanged(snapshot: AgentAccountsSnapshot): void {
	for (const win of BrowserWindow.getAllWindows()) {
		if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
		win.webContents.send(AGENT_ACCOUNTS_CHANNELS.CHANGED, snapshot);
	}
}

function broadcastSignInProgress(progress: AgentAccountSignInProgress | null): void {
	for (const win of BrowserWindow.getAllWindows()) {
		if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
		win.webContents.send(AGENT_ACCOUNTS_CHANNELS.SIGN_IN_PROGRESS, progress);
	}
}

async function resolveSpaceIdForProjectCwd(cwd: string): Promise<string | null> {
	const normalizedCwd = normalizeWorkspacePath(cwd);
	if (!normalizedCwd) return null;
	try {
		const snapshot = await getSpaceStore().read();
		let bestPathLen = -1;
		let bestSpaceId: string | null = null;
		for (const [projectPath, spaceId] of Object.entries(snapshot.data.projects)) {
			const normalizedProject = normalizeWorkspacePath(projectPath);
			if (!normalizedProject) continue;
			const matches = normalizedCwd === normalizedProject || normalizedCwd.startsWith(`${normalizedProject}/`);
			if (matches && normalizedProject.length > bestPathLen) {
				bestPathLen = normalizedProject.length;
				bestSpaceId = spaceId;
			}
		}
		return bestSpaceId;
	} catch {
		return null;
	}
}

export function getDesktopAgentAccountsService(): AgentAccountsService {
	service ??= new AgentAccountsService({
		resolveSpaceIdForCwd: resolveSpaceIdForProjectCwd,
		onChanged: broadcastChanged,
		onSignInProgress: broadcastSignInProgress,
	});
	return service;
}

/** 仅供测试注入或重置单例。 */
export function setDesktopAgentAccountsServiceForTests(next: AgentAccountsService | undefined): void {
	service = next;
}
