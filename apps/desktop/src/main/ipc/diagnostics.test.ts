import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcRenderer, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	downloadsDir: "",
	logDir: "/tmp/vetta-logs",
	bundleZipPath: "",
	saveDialogResult: { canceled: false, filePath: "" as string | undefined },
	saveDialogOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock("electron", () => ({
	app: {
		getPath: (name: string) => {
			if (name !== "downloads") throw new Error(`unexpected path: ${name}`);
			return fake.downloadsDir;
		},
	},
	BrowserWindow: {
		fromWebContents: () => null,
	},
	dialog: {
		showSaveDialog: async (options: Record<string, unknown>) => {
			fake.saveDialogOptions.push(options);
			return fake.saveDialogResult;
		},
	},
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
}));

vi.mock("../diagnostics-bundle.js", () => ({
	buildDiagnosticsBundle: async () => ({ zipPath: fake.bundleZipPath }),
	diagnosticsBundleFileName: () => "vetta-diagnostics.zip",
}));

vi.mock("../logger.js", () => ({
	getAppLogBaseDir: () => fake.logDir,
}));

import { type DiagnosticsExportDeps, exportDiagnosticsWithSaveDialog, registerDiagnosticsIpc } from "./diagnostics.js";

// 用一个假的文件系统记下发生了什么：打了几次包、哪些文件最后留在了哪里。
function createFakeDeps(chosenPath: string | null, options: { copyFails?: boolean } = {}) {
	const files = new Set<string>();
	let builds = 0;
	let offeredDefault: string | undefined;
	const deps: DiagnosticsExportDeps = {
		defaultPath: "/Users/me/Downloads/vetta-diagnostics.zip",
		chooseSavePath: async (defaultPath) => {
			offeredDefault = defaultPath;
			return chosenPath;
		},
		buildBundle: async () => {
			builds += 1;
			files.add("/tmp/bundle.zip");
			return "/tmp/bundle.zip";
		},
		copyFile: async (from, to) => {
			if (options.copyFails) throw new Error("disk full");
			if (!files.has(from)) throw new Error(`missing ${from}`);
			files.add(to);
		},
		removeFile: async (path) => {
			files.delete(path);
		},
	};
	return { deps, files, builds: () => builds, offeredDefault: () => offeredDefault };
}

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({ sender: {} }, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	return { api: createSystemApi(ipc, {} as WebUtils).diagnostics };
}

describe("导出诊断包", () => {
	it("用户选好位置后，诊断包出现在那里，临时文件被清掉", async () => {
		const fakeDeps = createFakeDeps("/Users/me/Desktop/report.zip");
		const result = await exportDiagnosticsWithSaveDialog(fakeDeps.deps);

		expect(result).toEqual({ canceled: false, zipPath: "/Users/me/Desktop/report.zip" });
		expect([...fakeDeps.files]).toEqual(["/Users/me/Desktop/report.zip"]);
		expect(fakeDeps.offeredDefault()).toBe("/Users/me/Downloads/vetta-diagnostics.zip");
	});

	it("用户在保存对话框里取消时不打包、不写任何文件", async () => {
		const fakeDeps = createFakeDeps(null);
		const result = await exportDiagnosticsWithSaveDialog(fakeDeps.deps);

		expect(result).toEqual({ canceled: true });
		expect(fakeDeps.builds()).toBe(0);
		expect(fakeDeps.files.size).toBe(0);
	});

	it("用户删掉了扩展名时补上 .zip", async () => {
		const fakeDeps = createFakeDeps("/Users/me/Desktop/report");
		const result = await exportDiagnosticsWithSaveDialog(fakeDeps.deps);

		expect(result).toEqual({ canceled: false, zipPath: "/Users/me/Desktop/report.zip" });
	});

	it("写到目标位置失败时报错，也不留下临时文件", async () => {
		const fakeDeps = createFakeDeps("/Users/me/Desktop/report.zip", { copyFails: true });

		await expect(exportDiagnosticsWithSaveDialog(fakeDeps.deps)).rejects.toThrow("disk full");
		expect(fakeDeps.files.size).toBe(0);
	});
});

describe("diagnostics preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(async () => {
		fake.handlers.clear();
		fake.saveDialogOptions = [];
		fake.downloadsDir = await mkdtemp(join(tmpdir(), "vetta-diag-ipc-"));
		fake.bundleZipPath = join(fake.downloadsDir, "tmp-bundle.zip");
		await writeFile(fake.bundleZipPath, "zip-bytes", "utf8");
		fake.saveDialogResult = { canceled: false, filePath: join(fake.downloadsDir, "out") };
		dispose = registerDiagnosticsIpc();
	});

	afterEach(async () => {
		dispose();
		await rm(fake.downloadsDir, { recursive: true, force: true });
	});

	it("registers diagnostics channels, forwards export/logDir, and tears down cleanly", async () => {
		expect([...fake.handlers.keys()].sort()).toEqual(["vetta:diagnostics:export", "vetta:diagnostics:get-log-dir"]);
		const { api } = connectRenderer();

		expect(await api.getLogDir()).toBe("/tmp/vetta-logs");
		const exported = await api.exportDiagnosticsPackage({ dialogTitle: "  Save Diagnostics  " });
		expect(exported).toEqual({ canceled: false, zipPath: join(fake.downloadsDir, "out.zip") });
		expect(await readFile(join(fake.downloadsDir, "out.zip"), "utf8")).toBe("zip-bytes");
		expect(fake.saveDialogOptions).toEqual([
			expect.objectContaining({
				title: "Save Diagnostics",
				defaultPath: join(fake.downloadsDir, "vetta-diagnostics.zip"),
			}),
		]);

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);
	});
});
