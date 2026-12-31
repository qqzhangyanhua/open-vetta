import { watch } from "node:fs";
import { resolve } from "node:path";
import type { RuntimeHost } from "@vetta/runtime-core";
import { ipcMain, type WebContents } from "electron";
import { externalizeHistoryImagesForIpc } from "../conversations/externalize-images-for-ipc.js";
import { openSessionHistoryViewer, type SessionHistoryViewer } from "../conversations/session-history-viewer.js";
import {
	getDesktopExternalSessionContinueFrom,
	lookupDesktopExternalImport,
} from "../external-sessions/desktop-external-session-continue-from-host.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { assertNonEmptyString } from "./session-guards.js";

export interface SessionViewerIpcContext {
	readonly webContents: WebContents;
	readonly getRuntime: () => RuntimeHost;
}

/** 本窗口开着的只读 session 查看器。 */
export interface SessionHistoryViewers {
	/** 还开着的查看器数。 */
	readonly size: number;
	/** 关闭全部查看器。 */
	readonly closeAll: () => void;
}

export function registerSessionViewerIpc({ webContents, getRuntime }: SessionViewerIpcContext): SessionHistoryViewers {
	// ----- read-only viewer (no lock) -----------------------------------
	// One viewer per subscription id so the renderer can open/close many concurrent
	// viewers (e.g. several workflow transcripts) without leaking watchers.
	const viewerSubs = new Map<string, SessionHistoryViewer>();
	let viewerSeq = 0;

	ipcMain.handle(CHANNELS.VIEWER_OPEN, async (_event, path: unknown) => {
		assertNonEmptyString(path, "path");
		const result = await getRuntime().readSessionHistoryFromFile(resolve(path));
		return { ...result, history: await externalizeHistoryImagesForIpc(result.history) };
	});

	ipcMain.handle(CHANNELS.CONTINUE_FROM_EXTERNAL, async (_event, request: unknown) => {
		if (request === null || typeof request !== "object") {
			throw new Error("Invalid continue-from request");
		}
		const sessionPath = "sessionPath" in request ? request.sessionPath : undefined;
		const cwdOverride = "cwdOverride" in request ? request.cwdOverride : undefined;
		const forceCreate = "forceCreate" in request ? request.forceCreate : undefined;
		const modelKey = "modelKey" in request ? request.modelKey : undefined;
		assertNonEmptyString(sessionPath, "sessionPath");
		if (cwdOverride !== undefined) assertNonEmptyString(cwdOverride, "cwdOverride");
		if (modelKey !== undefined) assertNonEmptyString(modelKey, "modelKey");
		if (forceCreate !== undefined && typeof forceCreate !== "boolean") {
			throw new Error("Invalid continue-from request");
		}
		return getDesktopExternalSessionContinueFrom()({
			sessionPath,
			...(typeof cwdOverride === "string" ? { cwdOverride } : {}),
			...(forceCreate === true ? { forceCreate: true } : {}),
			...(typeof modelKey === "string" ? { modelKey } : {}),
		});
	});

	ipcMain.handle(CHANNELS.FIND_EXTERNAL_IMPORTS, async (_event, request: unknown) => {
		if (request === null || typeof request !== "object") {
			throw new Error("Invalid continue-from request");
		}
		const sessionPath = "sessionPath" in request ? request.sessionPath : undefined;
		assertNonEmptyString(sessionPath, "sessionPath");
		return lookupDesktopExternalImport(sessionPath);
	});

	ipcMain.handle(CHANNELS.VIEWER_SUBSCRIBE, async (_event, path: unknown) => {
		assertNonEmptyString(path, "path");
		viewerSeq += 1;
		const subscriptionId = `viewer-${viewerSeq}`;
		let sendChain: Promise<void> = Promise.resolve();
		const viewer = await openSessionHistoryViewer(resolve(path), {
			read: (sessionPath) => getRuntime().readSessionHistoryFromFile(sessionPath),
			watch: (sessionPath, onChange) => watch(sessionPath, { persistent: false }, onChange),
			send: (patch) => {
				sendChain = sendChain.then(async () => {
					if (webContents.isDestroyed() || !viewerSubs.has(subscriptionId)) return;
					const slimPatch = { ...patch, entries: await externalizeHistoryImagesForIpc(patch.entries) };
					if (!webContents.isDestroyed() && viewerSubs.has(subscriptionId)) {
						webContents.send(CHANNELS.VIEWER_EVENT, subscriptionId, slimPatch);
					}
				});
			},
		});
		viewerSubs.set(subscriptionId, viewer);
		const initial = {
			...viewer.initial,
			entries: await externalizeHistoryImagesForIpc(viewer.initial.entries),
		};
		return { subscriptionId, initial };
	});

	ipcMain.handle(CHANNELS.VIEWER_UNSUBSCRIBE, (_event, subscriptionId: unknown) => {
		if (typeof subscriptionId !== "string") return;
		viewerSubs.get(subscriptionId)?.close();
		viewerSubs.delete(subscriptionId);
	});

	return {
		get size() {
			return viewerSubs.size;
		},
		closeAll: () => {
			for (const viewer of viewerSubs.values()) viewer.close();
			viewerSubs.clear();
		},
	};
}
