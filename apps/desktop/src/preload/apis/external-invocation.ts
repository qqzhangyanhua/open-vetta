import type { IpcRenderer, IpcRendererEvent } from "electron";
import { EXTERNAL_INVOCATION_TYPED_CHANNELS } from "../../shared/external-invocation-ipc.js";
import type { ProgramStatusFacet } from "../../shared/program-status/index.js";
import type { DesktopApi } from "../api.js";
import type { DesktopExternalInvocationProgramStatus } from "../api-types/external-invocation.js";
import { invokeIpc } from "./helper.js";

const CHANNELS = {
	listAgents: "external-invocation:list-agents",
	start: "external-invocation:start",
	event: "external-invocation:event",
	writeInput: "external-invocation:write-input",
	resize: "external-invocation:resize",
	stop: "external-invocation:stop",
	readOutput: "external-invocation:read-output",
	recordedDirectory: "external-invocation:recorded-directory",
	origins: "external-invocation:origins",
	sessionAgents: "external-invocation:session-agents",
	attach: "external-invocation:attach",
	detach: "external-invocation:detach",
	watchRunning: "external-invocation:watch-running",
	running: "external-invocation:running",
	watchProgramStatuses: "external-invocation:watch-program-statuses",
	programStatuses: "external-invocation:program-statuses",
} as const;

export interface ExternalInvocationEvent {
	readonly type:
		| "running"
		| "queued"
		| "completed"
		| "failed"
		| "interrupted"
		| "output"
		| "truncated"
		| "program-status";
	readonly chunk?: string;
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId?: string;
	readonly prompt?: string;
	readonly exitCode?: number | null;
	readonly reason?: string;
	readonly discardedBytes?: number;
	readonly ordinal?: number;
	readonly externalSessionId?: string | null;
	readonly startedAt?: string;
	readonly facet?: ProgramStatusFacet | null;
	/** penguin 用工具交出去的调用（ADR-0199）。 */
	readonly delegation?: { readonly toolCallId: string };
	/** 在独立工作副本里运行的调用（ADR-0200）。 */
	readonly workingCopyId?: string;
}

export function createExternalInvocationApi(ipc: IpcRenderer): Pick<DesktopApi, "externalInvocations"> {
	return {
		externalInvocations: {
			listAgents: () => ipc.invoke(CHANNELS.listAgents),
			start: (request) => ipc.invoke(CHANNELS.start, request),
			subscribe: (sessionId, listener) => {
				const handler = (_event: IpcRendererEvent, update: ExternalInvocationEvent): void => {
					if (update.sessionId === sessionId) listener(update);
				};
				ipc.on(CHANNELS.event, handler);
				let attached = false;
				let disposed = false;
				void ipc.invoke(CHANNELS.attach, sessionId).then(() => {
					attached = true;
					if (disposed) void ipc.invoke(CHANNELS.detach, sessionId);
				});
				return () => {
					disposed = true;
					ipc.removeListener(CHANNELS.event, handler);
					if (attached) void ipc.invoke(CHANNELS.detach, sessionId);
				};
			},
			subscribeRunning: (listener) => {
				const handler = (_event: IpcRendererEvent, sessionIds: readonly string[]): void => {
					listener(sessionIds);
				};
				ipc.on(CHANNELS.running, handler);
				void ipc.invoke(CHANNELS.watchRunning);
				return () => ipc.removeListener(CHANNELS.running, handler);
			},
			subscribeProgramStatuses: (listener) => {
				const handler = (
					_event: IpcRendererEvent,
					statuses: readonly DesktopExternalInvocationProgramStatus[],
				): void => {
					listener(statuses);
				};
				ipc.on(CHANNELS.programStatuses, handler);
				void ipc.invoke(CHANNELS.watchProgramStatuses);
				return () => ipc.removeListener(CHANNELS.programStatuses, handler);
			},
			writeInput: (invocationId, data) => ipc.invoke(CHANNELS.writeInput, invocationId, data),
			resize: (invocationId, cols, rows) => ipc.invoke(CHANNELS.resize, invocationId, cols, rows),
			stop: (invocationId) => ipc.invoke(CHANNELS.stop, invocationId),
			readOutput: (sessionId, invocationId) => ipc.invoke(CHANNELS.readOutput, sessionId, invocationId),
			recordedDirectoryExists: (cwd) => ipc.invoke(CHANNELS.recordedDirectory, cwd),
			origins: () => ipc.invoke(CHANNELS.origins),
			sessionAgents: () => ipc.invoke(CHANNELS.sessionAgents),
			reviewWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_TYPED_CHANNELS.REVIEW_WORKING_COPY, invocationId),
			landWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_TYPED_CHANNELS.LAND_WORKING_COPY, invocationId),
			discardWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_TYPED_CHANNELS.DISCARD_WORKING_COPY, invocationId),
			restoreWorkingCopy: (invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_TYPED_CHANNELS.RESTORE_WORKING_COPY, invocationId),
			transcript: (sessionId, invocationId) =>
				invokeIpc(ipc, EXTERNAL_INVOCATION_TYPED_CHANNELS.TRANSCRIPT, sessionId, invocationId),
		},
	};
}
