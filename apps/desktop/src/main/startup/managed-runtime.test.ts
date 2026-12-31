import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeManagedRuntimeAndCli } from "./managed-runtime.js";
import type { MainLog } from "./types.js";

const fake = vi.hoisted(() => ({
	events: [] as unknown[][],
	app: { isPackaged: true },
	initializeError: undefined as Error | undefined,
	commandShimError: undefined as Error | undefined,
}));

vi.mock("electron", () => ({ app: fake.app }));
vi.mock("../dev-cli-shim.js", () => ({
	ensureDevCliShim: async (options: object) => {
		fake.events.push(["ensureDevCliShim", options]);
		return "/dev-shim/vetta-app";
	},
	ensureDevVettaCliShim: async (options: object) => {
		fake.events.push(["ensureDevVettaCliShim", options]);
		return "/dev-shim/vetta";
	},
	ensureVettaCommandShim: async (cliPath: string) => {
		fake.events.push(["ensureVettaCommandShim", cliPath]);
		if (fake.commandShimError) throw fake.commandShimError;
		return "/agent/bin/vetta";
	},
}));
vi.mock("../ipc/fs.js", () => ({
	persistVettaCliPaths: async (paths: object) => {
		fake.events.push(["persistVettaCliPaths", paths]);
	},
}));

const appRoot = "/repo/apps/desktop";
const devMainEntryPath = "/repo/apps/desktop/dist/main/index.js";
const packagedCliAppPath = "/Applications/Vetta.app/Contents/Resources/cli-app/bin/darwin-arm64/vetta";
const savedEnv = { exe: process.env.VETTA_DESKTOP_EXE, cli: process.env.VETTA_CLI_APP_PATH };
const runtimeReady = [
	["initialize"],
	["applyEnv"],
	["info", "runtime startup initialization complete", { durationMs: expect.any(Number) }],
];

const runtimeManager = {
	initialize: async () => {
		fake.events.push(["initialize"]);
		if (fake.initializeError) throw fake.initializeError;
	},
	applyEnv: () => {
		fake.events.push(["applyEnv"]);
	},
};
const log: MainLog = {
	info: (...args) => fake.events.push(["info", ...args]),
	warn: (...args) => fake.events.push(["warn", ...args]),
	error: (...args) => fake.events.push(["error", ...args]),
};

function run(): Promise<void> {
	return initializeManagedRuntimeAndCli({ runtimeManager, appRoot, devMainEntryPath, packagedCliAppPath, log });
}

function restoreEnv(name: "VETTA_DESKTOP_EXE" | "VETTA_CLI_APP_PATH", value: string | undefined): void {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

beforeEach(() => {
	fake.events.length = 0;
	fake.app.isPackaged = true;
	fake.initializeError = undefined;
	fake.commandShimError = undefined;
});

afterEach(() => {
	restoreEnv("VETTA_DESKTOP_EXE", savedEnv.exe);
	restoreEnv("VETTA_CLI_APP_PATH", savedEnv.cli);
});

describe("initializeManagedRuntimeAndCli", () => {
	it("打包版：托管运行时初始化完再重新注入 env，CLI 路径取自身可执行文件与内置 cli-app", async () => {
		await run();

		expect(fake.events).toEqual([
			...runtimeReady,
			["ensureVettaCommandShim", packagedCliAppPath],
			["persistVettaCliPaths", { vettaAppPath: process.execPath, vettaCliAppPath: packagedCliAppPath }],
		]);
		expect(process.env.VETTA_DESKTOP_EXE).toBe(process.execPath);
		expect(process.env.VETTA_CLI_APP_PATH).toBe(packagedCliAppPath);
	});

	it("开发态：CLI 路径来自 dev shim", async () => {
		fake.app.isPackaged = false;

		await run();

		expect(fake.events).toEqual([
			...runtimeReady,
			["ensureDevCliShim", { appRoot, electronPath: process.execPath, mainEntryPath: devMainEntryPath }],
			["ensureDevVettaCliShim", { appRoot, cliAppRoot: join(appRoot, "..", "cli-host") }],
			["ensureVettaCommandShim", "/dev-shim/vetta"],
			["persistVettaCliPaths", { vettaAppPath: "/dev-shim/vetta-app", vettaCliAppPath: "/dev-shim/vetta" }],
		]);
		expect(process.env.VETTA_DESKTOP_EXE).toBe("/dev-shim/vetta-app");
		expect(process.env.VETTA_CLI_APP_PATH).toBe("/dev-shim/vetta");
	});

	it("托管运行时初始化失败只记日志，CLI 路径照常安装", async () => {
		const error = new Error("seed failed");
		fake.initializeError = error;

		await run();

		expect(fake.events).toEqual([
			["initialize"],
			["error", "runtime manager init failed", error],
			["ensureVettaCommandShim", packagedCliAppPath],
			["persistVettaCliPaths", { vettaAppPath: process.execPath, vettaCliAppPath: packagedCliAppPath }],
		]);
	});

	it("CLI 命令 shim 安装失败只记日志，不写入配置", async () => {
		const error = new Error("not executable");
		fake.commandShimError = error;

		await run();

		expect(fake.events).toEqual([
			...runtimeReady,
			["ensureVettaCommandShim", packagedCliAppPath],
			["error", "failed to install vetta CLI paths", error],
		]);
	});
});
