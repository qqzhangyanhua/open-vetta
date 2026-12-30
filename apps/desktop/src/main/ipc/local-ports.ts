import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { ipcMain } from "electron";
import { LOCAL_PORTS_CHANNELS } from "../../shared/local-ports.js";
import { getLocalPortsService } from "../local-ports/host.js";

function requireLocalCwd(value: unknown): string {
	if (typeof value !== "string" || value.trim().length === 0 || isSshProjectUri(value)) {
		throw new Error("local-ports: cwd must be a non-empty local path");
	}
	return value;
}

function parseTerminateRequest(value: unknown): { readonly pid: number; readonly force: boolean } {
	if (typeof value !== "object" || value === null) {
		throw new Error("local-ports: terminate request must be an object");
	}
	const input = value as { pid?: unknown; force?: unknown };
	if (typeof input.pid !== "number" || !Number.isInteger(input.pid) || input.pid <= 1) {
		throw new Error("local-ports: pid must be an integer greater than 1");
	}
	return { pid: input.pid, force: input.force === true };
}

/** 本机项目/Worktree 端口扫描与终端 URL 嗅探 IPC（薄桥接层，业务逻辑位于 `main/local-ports/`）。 */
export function registerLocalPortsIpc(): () => void {
	const service = getLocalPortsService();
	const watches = new Map<number, () => void>();

	ipcMain.handle(LOCAL_PORTS_CHANNELS.scan, (_event, cwd: unknown) => {
		return service.scan(requireLocalCwd(cwd));
	});

	ipcMain.handle(LOCAL_PORTS_CHANNELS.listAdvertised, (_event, cwd?: unknown) => {
		if (cwd === undefined || cwd === null || cwd === "") return service.listAdvertisedUrls();
		return service.listAdvertisedUrls(requireLocalCwd(cwd));
	});

	ipcMain.handle(LOCAL_PORTS_CHANNELS.terminateProcess, (_event, request: unknown) => {
		const { pid, force } = parseTerminateRequest(request);
		return service.terminateProcess(pid, force);
	});

	ipcMain.handle(LOCAL_PORTS_CHANNELS.watchAdvertised, (event) => {
		const senderId = event.sender.id;
		watches.get(senderId)?.();
		const unsubscribe = service.subscribeAdvertisedUrls(() => {
			if (!event.sender.isDestroyed()) {
				event.sender.send(LOCAL_PORTS_CHANNELS.advertisedChanged);
			}
		});
		const cleanup = (): void => {
			if (watches.get(senderId) !== cleanup) return;
			watches.delete(senderId);
			unsubscribe();
			event.sender.removeListener("render-process-gone", cleanup);
			event.sender.removeListener("destroyed", cleanup);
		};
		watches.set(senderId, cleanup);
		event.sender.once("render-process-gone", cleanup);
		event.sender.once("destroyed", cleanup);
	});

	return () => {
		for (const cleanup of watches.values()) cleanup();
		watches.clear();
		ipcMain.removeHandler(LOCAL_PORTS_CHANNELS.scan);
		ipcMain.removeHandler(LOCAL_PORTS_CHANNELS.listAdvertised);
		ipcMain.removeHandler(LOCAL_PORTS_CHANNELS.terminateProcess);
		ipcMain.removeHandler(LOCAL_PORTS_CHANNELS.watchAdvertised);
	};
}
