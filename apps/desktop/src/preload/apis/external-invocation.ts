import type { IpcRenderer } from "electron";
import { EXTERNAL_INVOCATION_CHANNELS } from "../../shared/external-invocation-ipc.js";
import type { DesktopApi } from "../api.js";
import type { DesktopExternalInvocationEvent } from "../api-types/external-invocation.js";
import { invokeIpc, onIpc } from "./helper.js";

export type ExternalInvocationEvent = DesktopExternalInvocationEvent;

export function createExternalInvocationApi(ipc: IpcRenderer): Pick<DesktopApi, "externalInvocations"> {
	return {
		externalInvocations: {
			listAgents: () => invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.LIST_AGENTS),
			start: (request) => invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.START, request),
			subscribe: (sessionId, listener) => {
				const stop = onIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.EVENT, (update) => {
					if (update.sessionId === sessionId) listener(update);
				});
				let attached = false;
				let disposed = false;
				void invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.ATTACH, sessionId).then(() => {
					attached = true;
					if (disposed) void invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.DETACH, sessionId);
				});
				return () => {
					disposed = true;
					stop();
					if (attached) void invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.DETACH, sessionId);
				};
			},
			subscribeRunning: (listener) => {
				const stop = onIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.RUNNING, listener);
				void invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.WATCH_RUNNING);
				return stop;
			},
			subscribeProgramStatuses: (listener) => {
				const stop = onIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.PROGRAM_STATUSES, listener);
				void invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.WATCH_PROGRAM_STATUSES);
				return stop;
			},
			writeInput: (invocationId, data) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.WRITE_INPUT, invocationId, data),
			resize: (invocationId, cols, rows) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.RESIZE, invocationId, cols, rows),
			stop: (invocationId) => invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.STOP, invocationId),
			readOutput: (sessionId, invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.READ_OUTPUT, sessionId, invocationId),
			recordedDirectoryExists: (cwd) => invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.RECORDED_DIRECTORY, cwd),
			origins: () => invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.ORIGINS),
			sessionAgents: () => invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.SESSION_AGENTS),
			reviewWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.REVIEW_WORKING_COPY, invocationId),
			landWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.LAND_WORKING_COPY, invocationId),
			discardWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.DISCARD_WORKING_COPY, invocationId),
			restoreWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.RESTORE_WORKING_COPY, invocationId),
			transcript: (sessionId, invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_CHANNELS.TRANSCRIPT, sessionId, invocationId),
		},
	};
}
