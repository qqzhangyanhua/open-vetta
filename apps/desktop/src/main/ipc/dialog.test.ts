import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { IpcRenderer, WebUtils } from "electron";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const fake = await vi.hoisted(async () => {
	const { mkdtempSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join: joinPath } = await import("node:path");
	const dir = mkdtempSync(joinPath(tmpdir(), "vetta-dialog-ipc-test-"));
	const samplePng = joinPath(dir, "sample.png");
	const sampleTxt = joinPath(dir, "notes.txt");
	writeFileSync(samplePng, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
	writeFileSync(sampleTxt, "hello world", "utf8");
	return {
		dir,
		samplePng,
		sampleTxt,
		handlers: new Map<string, MainHandler>(),
		openQueue: [] as Array<{ canceled: boolean; filePaths: string[] }>,
		saveQueue: [] as Array<{ canceled: boolean; filePath?: string }>,
		allowedRoots: [] as string[],
		previewCheckedPaths: [] as string[],
		persistedImages: [] as Array<{ sessionId: string; images: unknown[] }>,
		persistedImageFiles: [] as Array<{ sessionId: string; images: unknown[] }>,
		persistedTexts: [] as Array<{ sessionId: string; id: string; text: string }>,
		stagedAttachments: [] as Array<{ sessionId: string; paths: string[] }>,
	};
});

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Duplicate handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
	dialog: {
		showOpenDialog: async () => fake.openQueue.shift() ?? { canceled: true, filePaths: [] },
		showSaveDialog: async () => fake.saveQueue.shift() ?? { canceled: true },
	},
}));

vi.mock("../i18n/index.js", () => ({
	mainT: (key: string) => key,
}));

vi.mock("../logger.js", () => ({
	getAppLogger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
}));

vi.mock("../image-cache/image-cache-service.js", () => ({
	persistImageCache: async (sessionId: string, images: unknown[]) => {
		fake.persistedImages.push({ sessionId, images });
		return [{ path: "/cache/img.png", format: "png", sizeBytes: 4 }];
	},
	persistImageFileCache: async (sessionId: string, images: unknown[]) => {
		fake.persistedImageFiles.push({ sessionId, images });
		return [{ path: "/cache/file.png", format: "png", sizeBytes: 4 }];
	},
	persistPastedText: async (sessionId: string, id: string, text: string) => {
		fake.persistedTexts.push({ sessionId, id, text });
		return { path: `/cache/${id}.txt`, sizeBytes: text.length };
	},
}));

vi.mock("../image-cache/attachment-staging.js", () => ({
	stageLocalAttachments: async (sessionId: string, paths: string[]) => {
		fake.stagedAttachments.push({ sessionId, paths });
		return paths.map((sourcePath) => ({ sourcePath, status: "staged" as const, path: sourcePath, sizeBytes: 10 }));
	},
}));

vi.mock("./fs.js", () => ({
	allowProjectRoot: (root: string) => {
		fake.allowedRoots.push(root);
	},
	assertPathReadableForPreview: (path: string) => {
		fake.previewCheckedPaths.push(path);
	},
}));

vi.mock("./linux-portal-dialog.js", () => ({
	selectFoldersWithLinuxPortal: async () => {
		throw new Error("portal disabled in test");
	},
}));

import { registerDialogIpc } from "./dialog.js";

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	const webUtils = {
		getPathForFile: (file: File) => (file.name === "disk.png" ? fake.samplePng : ""),
	} as unknown as WebUtils;
	return { api: createSystemApi(ipc, webUtils).dialog, invoke };
}

describe("dialog preload/main IPC contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.openQueue = [];
		fake.saveQueue = [];
		fake.allowedRoots = [];
		fake.previewCheckedPaths = [];
		fake.persistedImages = [];
		fake.persistedImageFiles = [];
		fake.persistedTexts = [];
		fake.stagedAttachments = [];
		dispose = registerDialogIpc();
	});

	afterEach(() => {
		dispose();
	});

	afterAll(() => {
		rmSync(fake.dir, { recursive: true, force: true });
	});

	it("routes image/text/attachment persistence and picker channels through preload", async () => {
		const { api } = connectRenderer();

		await expect(
			api.persistImages("sess-1", [{ id: "img-1", data: "AQID", mimeType: "image/png" }]),
		).resolves.toEqual([{ path: "/cache/img.png", format: "png", sizeBytes: 4 }]);
		const diskFile = { name: "disk.png", type: "image/png", arrayBuffer: async () => new ArrayBuffer(0) } as File;
		await expect(api.persistImageFiles("sess-1", [diskFile])).resolves.toEqual([
			{ path: "/cache/file.png", format: "png", sizeBytes: 4 },
		]);
		await expect(api.persistPastedText("sess-1", "paste-1", "long text")).resolves.toEqual({
			path: "/cache/paste-1.txt",
			sizeBytes: 9,
		});
		await expect(api.stageLocalAttachments("sess-1", [fake.sampleTxt, ""])).resolves.toEqual([
			{ sourcePath: fake.sampleTxt, status: "staged", path: fake.sampleTxt, sizeBytes: 10 },
		]);
		expect(fake.stagedAttachments).toEqual([{ sessionId: "sess-1", paths: [fake.sampleTxt] }]);

		fake.openQueue.push(
			{ canceled: false, filePaths: [fake.samplePng] },
			{ canceled: false, filePaths: ["/projects/alpha"] },
			{ canceled: false, filePaths: ["/projects/one", "/projects/two"] },
			{ canceled: false, filePaths: [fake.sampleTxt] },
			{ canceled: false, filePaths: [fake.sampleTxt] },
			{ canceled: false, filePaths: [fake.sampleTxt] },
		);

		await expect(api.selectImages()).resolves.toEqual([
			{ data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"), mimeType: "image/png", name: "sample.png" },
		]);
		await expect(api.selectFolder()).resolves.toBe("/projects/alpha");
		await expect(api.selectFolders()).resolves.toEqual(["/projects/one", "/projects/two"]);
		expect(fake.allowedRoots).toEqual(["/projects/alpha", "/projects/one", "/projects/two"]);
		await expect(api.selectFiles("/projects")).resolves.toEqual([fake.sampleTxt]);
		await expect(api.selectFile({ title: "Pick" })).resolves.toBe(fake.sampleTxt);
		await expect(api.openFileContents({ maxBytes: 1024 })).resolves.toEqual([
			{ path: fake.sampleTxt, name: "notes.txt", data: Buffer.from("hello world", "utf8").toString("base64") },
		]);
	});

	it("writes HTML/data exports, copies readable files, rejects invalid inputs, and tears down cleanly", async () => {
		const { api, invoke } = connectRenderer();
		const htmlTarget = join(fake.dir, "out.html");
		const dataTarget = join(fake.dir, "out.bin");
		const copyTarget = join(fake.dir, "copy.txt");

		fake.saveQueue.push(
			{ canceled: false, filePath: htmlTarget },
			{ canceled: false, filePath: dataTarget },
			{ canceled: false, filePath: copyTarget },
		);

		await expect(api.saveHtml("chat.html", "<h1>ok</h1>")).resolves.toBe(htmlTarget);
		expect(readFileSync(htmlTarget, "utf8")).toBe("<h1>ok</h1>");

		await expect(api.saveData("out.bin", Buffer.from("abc").toString("base64"), "base64")).resolves.toBe(dataTarget);
		expect(readFileSync(dataTarget, "utf8")).toBe("abc");

		await expect(api.saveCopy(fake.sampleTxt, { defaultFileName: "copy.txt" })).resolves.toBe(copyTarget);
		expect(readFileSync(copyTarget, "utf8")).toBe("hello world");
		expect(fake.previewCheckedPaths).toEqual([fake.sampleTxt]);

		await expect(invoke("vetta:dialog:save-html", "  ", "<p/>")).rejects.toThrow("Invalid HTML export file name");
		await expect(invoke("vetta:dialog:save-data", "a.txt", "ok", "hex")).rejects.toThrow("Invalid save encoding");
		await expect(invoke("vetta:dialog:save-copy", "")).rejects.toThrow("Invalid source path");

		dispose();
		expect(fake.handlers.size).toBe(0);

		dispose = registerDialogIpc();
		expect(fake.handlers.has("vetta:dialog:select-folder")).toBe(true);
		expect(fake.handlers.has("vetta:dialog:save-copy")).toBe(true);
	});
});
