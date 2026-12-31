import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeManagedRuntimeAndCli } from "./managed-runtime.js";
import type { MainLog } from "./types.js";

const mocks = vi.hoisted(() => ({
	app: { isPackaged: true },
	ensureDevCliShim: vi.fn(async () => "/dev-shim/vetta-app"),
	ensureDevVettaCliShim: vi.fn(async () => "/dev-shim/vetta"),
	ensureVettaCommandShim: vi.fn(async () => "/agent/bin/vetta"),
	persistVettaCliPaths: vi.fn(async () => {}),
}));

vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("../dev-cli-shim.js", () => ({
	ensureDevCliShim: mocks.ensureDevCliShim,
	ensureDevVettaCliShim: mocks.ensureDevVettaCliShim,
	ensureVettaCommandShim: mocks.ensureVettaCommandShim,
}));
vi.mock("../ipc/fs.js", () => ({ persistVettaCliPaths: mocks.persistVettaCliPaths }));

const appRoot = "/repo/apps/desktop";
const devMainEntryPath = "/repo/apps/desktop/dist/main/index.js";
const packagedCliAppPath = "/Applications/Vetta.app/Contents/Resources/cli-app/bin/darwin-arm64/vetta";
const savedEnv = { exe: process.env.VETTA_DESKTOP_EXE, cli: process.env.VETTA_CLI_APP_PATH };

function restoreEnv(name: "VETTA_DESKTOP_EXE" | "VETTA_CLI_APP_PATH", value: string | undefined): void {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

function setup() {
	const calls: string[] = [];
	const runtimeManager = {
		initialize: vi.fn(async () => {
			calls.push("initialize");
		}),
		applyEnv: vi.fn(() => {
			calls.push("applyEnv");
		}),
	};
	const log: MainLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const run = () =>
		initializeManagedRuntimeAndCli({ runtimeManager, appRoot, devMainEntryPath, packagedCliAppPath, log });
	return { calls, runtimeManager, log, run };
}

beforeEach(() => {
	mocks.app.isPackaged = true;
});

afterEach(() => {
	vi.clearAllMocks();
	restoreEnv("VETTA_DESKTOP_EXE", savedEnv.exe);
	restoreEnv("VETTA_CLI_APP_PATH", savedEnv.cli);
});

describe("initializeManagedRuntimeAndCli", () => {
	it("打包版：托管运行时初始化完再重新注入 env，CLI 路径取自身可执行文件与内置 cli-app", async () => {
		const { calls, log, run } = setup();

		await run();

		expect(calls).toEqual(["initialize", "applyEnv"]);
		expect(log.info).toHaveBeenCalledWith("runtime startup initialization complete", {
			durationMs: expect.any(Number),
		});
		expect(mocks.ensureDevCliShim).not.toHaveBeenCalled();
		expect(process.env.VETTA_DESKTOP_EXE).toBe(process.execPath);
		expect(process.env.VETTA_CLI_APP_PATH).toBe(packagedCliAppPath);
		expect(mocks.ensureVettaCommandShim).toHaveBeenCalledWith(packagedCliAppPath);
		expect(mocks.persistVettaCliPaths).toHaveBeenCalledWith({
			vettaAppPath: process.execPath,
			vettaCliAppPath: packagedCliAppPath,
		});
		expect(log.error).not.toHaveBeenCalled();
	});

	it("开发态：CLI 路径来自 dev shim", async () => {
		mocks.app.isPackaged = false;
		const { run } = setup();

		await run();

		expect(mocks.ensureDevCliShim).toHaveBeenCalledWith({
			appRoot,
			electronPath: process.execPath,
			mainEntryPath: devMainEntryPath,
		});
		expect(mocks.ensureDevVettaCliShim).toHaveBeenCalledWith({
			appRoot,
			cliAppRoot: join(appRoot, "..", "cli-host"),
		});
		expect(process.env.VETTA_DESKTOP_EXE).toBe("/dev-shim/vetta-app");
		expect(process.env.VETTA_CLI_APP_PATH).toBe("/dev-shim/vetta");
		expect(mocks.persistVettaCliPaths).toHaveBeenCalledWith({
			vettaAppPath: "/dev-shim/vetta-app",
			vettaCliAppPath: "/dev-shim/vetta",
		});
	});

	it("托管运行时初始化失败只记日志，CLI 路径照常安装", async () => {
		const { runtimeManager, log, run } = setup();
		const error = new Error("seed failed");
		runtimeManager.initialize.mockRejectedValueOnce(error);

		await run();

		expect(runtimeManager.applyEnv).not.toHaveBeenCalled();
		expect(log.error).toHaveBeenCalledWith("runtime manager init failed", error);
		expect(mocks.persistVettaCliPaths).toHaveBeenCalledOnce();
	});

	it("CLI 命令 shim 安装失败只记日志，不写入配置", async () => {
		const { log, run } = setup();
		const error = new Error("not executable");
		mocks.ensureVettaCommandShim.mockRejectedValueOnce(error);

		await run();

		expect(log.error).toHaveBeenCalledWith("failed to install vetta CLI paths", error);
		expect(mocks.persistVettaCliPaths).not.toHaveBeenCalled();
	});
});
