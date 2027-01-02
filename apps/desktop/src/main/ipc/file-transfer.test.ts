import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileTransferPlanItem, FileTransferResult } from "../../preload/fs-types.js";
import { FILE_TRANSFER_CHANNELS } from "../../shared/file-transfer-ipc.js";

type InvokeHandler = (event: { sender: { id: number } }, ...args: unknown[]) => unknown;
type OnListener = (event: unknown, ...args: unknown[]) => void;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	mainListeners: new Map<string, Set<OnListener>>(),
	committed: [] as Array<Record<string, unknown>>,
	cachedIcons: [] as Array<{ filePath: string; dataUrl: string }>,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
		on: (channel: string, listener: OnListener) => {
			let set = state.mainListeners.get(channel);
			if (!set) {
				set = new Set();
				state.mainListeners.set(channel, set);
			}
			set.add(listener);
		},
		removeListener: (channel: string, listener: OnListener) => {
			state.mainListeners.get(channel)?.delete(listener);
		},
	},
}));

vi.mock("../filesystem/file-transfer-service.js", () => ({
	inspectFilesystemTransfer: async (sources: string[]): Promise<FileTransferPlanItem[]> =>
		sources.map((sourcePath) => ({
			name: sourcePath.split("/").pop() ?? "file",
			isDirectory: false,
			hasConflict: false,
		})),
	transferFilesystemEntries: async (input: Record<string, unknown>): Promise<FileTransferResult> => {
		state.committed.push(input);
		return {
			items: [{ name: "a.txt", status: "copied", destinationPath: `${String(input.destinationDirectory)}/a.txt` }],
		};
	},
}));

vi.mock("../filesystem/filesystem-service.js", () => ({
	assertFilesystemPathWithinProject: () => {},
}));

vi.mock("../filesystem/native-drag-icon.js", () => ({
	cacheNativeDragIconFromDataUrl: (filePath: string, dataUrl: string) => {
		state.cachedIcons.push({ filePath, dataUrl });
	},
	resolveNativeDragIcon: () => ({ isEmpty: () => false }),
}));

vi.mock("../filesystem/native-file-drag.js", () => ({
	createNativeDragFilePayload: (paths: string[]) => ({ files: paths }),
}));

vi.mock("../logger.js", () => ({
	getAppLogger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
}));

import { registerFileTransferIpc } from "./file-transfer.js";

describe("file-transfer typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.mainListeners.clear();
		state.committed.length = 0;
		state.cachedIcons.length = 0;
	});

	it("prepares, commits, and enforces sender ownership on transfer plans, then tears down cleanly", async () => {
		const dispose = registerFileTransferIpc();
		const invoke = (senderId: number, channel: string, ...args: unknown[]) => {
			const handler = state.handlers.get(channel);
			if (!handler) throw new Error(`Missing handler for ${channel}`);
			return handler({ sender: { id: senderId } }, ...args);
		};

		const plan = (await invoke(1, FILE_TRANSFER_CHANNELS.PREPARE_DROP, ["/tmp/a.txt"], "/workspace/dest")) as {
			id: string;
			items: FileTransferPlanItem[];
		};
		expect(plan.items).toHaveLength(1);

		// Different sender cannot commit another sender's plan
		await expect(invoke(2, FILE_TRANSFER_CHANNELS.COMMIT_DROP, plan.id, "copy", "keep-both")).rejects.toThrow(
			"Transfer plan expired or unavailable",
		);

		const result = (await invoke(
			1,
			FILE_TRANSFER_CHANNELS.COMMIT_DROP,
			plan.id,
			"copy",
			"keep-both",
		)) as FileTransferResult;
		expect(result.items).toEqual([{ name: "a.txt", status: "copied", destinationPath: "/workspace/dest/a.txt" }]);
		expect(state.committed).toHaveLength(1);

		// Cancel drops an un-committed plan
		const plan2 = (await invoke(1, FILE_TRANSFER_CHANNELS.PREPARE_DROP, ["/tmp/b.txt"], "/workspace/dest")) as {
			id: string;
		};
		await invoke(1, FILE_TRANSFER_CHANNELS.CANCEL_DROP, plan2.id);
		await expect(invoke(1, FILE_TRANSFER_CHANNELS.COMMIT_DROP, plan2.id, "move", "skip")).rejects.toThrow(
			"Transfer plan expired or unavailable",
		);

		for (const listener of state.mainListeners.get(FILE_TRANSFER_CHANNELS.CACHE_DRAG_ICON) ?? []) {
			listener({}, "/workspace/a.txt", "data:image/png;base64,AAA");
		}
		expect(state.cachedIcons).toEqual([{ filePath: "/workspace/a.txt", dataUrl: "data:image/png;base64,AAA" }]);

		dispose();
		expect(state.handlers.size).toBe(0);
		expect(state.mainListeners.get(FILE_TRANSFER_CHANNELS.START_DRAG)?.size ?? 0).toBe(0);
		expect(state.mainListeners.get(FILE_TRANSFER_CHANNELS.CACHE_DRAG_ICON)?.size ?? 0).toBe(0);
	});
});
