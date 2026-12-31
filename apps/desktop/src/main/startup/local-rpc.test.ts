import { beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_BROWSER_OPEN_CHANNEL } from "../../shared/host-browser-ipc.js";
import type { AppActionSystem } from "../app-actions/index.js";
import type { RendererCdpConfiguration } from "../app-debug/ui/renderer-cdp.js";
import type { DesktopHostRpcDeps } from "../local-rpc/host-runtime.js";
import type { DesktopLocalRpcServerHandle } from "../local-rpc/server.js";
import { startLocalRpcServer } from "./local-rpc.js";
import type { MainLog, MainProcessHandles } from "./types.js";

const fake = vi.hoisted(() => {
	const events: unknown[][] = [];
	const server: DesktopLocalRpcServerHandle = {
		endpoint: { transport: "http", url: "http://127.0.0.1:4100", token: "token" },
		close: async () => {},
	};
	return {
		events,
		server,
		app: { isPackaged: false, quit: () => events.push(["app.quit"]) },
		startError: undefined as Error | undefined,
		mainWindow: null as unknown,
		debugOptions: undefined as { rendererCdp: unknown; requestQuit: () => void } | undefined,
		hostDeps: undefined as DesktopHostRpcDeps | undefined,
	};
});

vi.mock("electron", () => ({ app: fake.app }));
vi.mock("../app-actions/rpc.js", () => ({
	createActionRpcRuntime: (runtime: unknown) => ({ kind: "actions", runtime }),
}));
vi.mock("../app-debug/index.js", () => ({
	createAppDebugRuntime: (options: { rendererCdp: unknown; requestQuit: () => void }) => {
		fake.debugOptions = options;
		return { kind: "debug-runtime" };
	},
}));
vi.mock("../app-debug/rpc.js", () => ({
	createDebugRpcRuntime: (runtime: unknown) => ({ kind: "debug-rpc", runtime }),
}));
vi.mock("../local-ports/host.js", () => ({ getLocalPortsService: () => ({ kind: "local-ports" }) }));
vi.mock("../local-rpc/endpoint-file.js", () => ({
	getLocalRpcServerEndpointFilePath: () => "/vetta/desktop-app/local-rpc.json",
}));
vi.mock("../local-rpc/host-runtime.js", () => ({
	createDesktopHostRpcRuntime: (deps: DesktopHostRpcDeps) => {
		fake.hostDeps = deps;
		return { kind: "host" };
	},
}));
vi.mock("../local-rpc/server.js", () => ({
	startDesktopLocalRpcServer: async (runtime: object, options: object): Promise<DesktopLocalRpcServerHandle> => {
		fake.events.push(["startDesktopLocalRpcServer", runtime, options]);
		if (fake.startError) throw fake.startError;
		return fake.server;
	},
}));
vi.mock("../terminal/host.js", () => ({ getDesktopTerminalServiceIfReady: () => ({ kind: "terminals" }) }));
vi.mock("../window-manager.js", () => ({ getMainWindow: () => fake.mainWindow }));

const actionRuntime = { kind: "action-runtime" };
const actionSystem = { catalog: {}, runtime: actionRuntime } as unknown as AppActionSystem;
const rendererCdp: RendererCdpConfiguration = { configured: false, reason: "not_development" };
const endpointOptions = { endpointFilePath: "/vetta/desktop-app/local-rpc.json" };
const log: MainLog = {
	info: (...args) => fake.events.push(["info", ...args]),
	warn: (...args) => fake.events.push(["warn", ...args]),
	error: (...args) => fake.events.push(["error", ...args]),
};

function fakeWindow({ destroyed = false, contentsDestroyed = false } = {}) {
	const sent: unknown[][] = [];
	return {
		sent,
		isDestroyed: () => destroyed,
		webContents: {
			isDestroyed: () => contentsDestroyed,
			send: (...args: unknown[]) => {
				sent.push(args);
			},
		},
	};
}

beforeEach(() => {
	fake.events.length = 0;
	fake.app.isPackaged = false;
	fake.startError = undefined;
	fake.mainWindow = null;
	fake.debugOptions = undefined;
	fake.hostDeps = undefined;
});

describe("startLocalRpcServer", () => {
	it("开发态带上调试运行时，就绪后记下句柄供退出清理关闭", async () => {
		const handles: MainProcessHandles = {};

		await startLocalRpcServer({ actionSystem, rendererCdp, handles, log });

		expect(fake.events).toEqual([
			[
				"startDesktopLocalRpcServer",
				{
					actions: { kind: "actions", runtime: actionRuntime },
					debug: { kind: "debug-rpc", runtime: { kind: "debug-runtime" } },
					host: { kind: "host" },
				},
				endpointOptions,
			],
			["info", "local RPC server ready", { transport: "http", url: "http://127.0.0.1:4100", debugEnabled: true }],
		]);
		expect(handles.localRpcServer).toBe(fake.server);
		expect(fake.debugOptions?.rendererCdp).toBe(rendererCdp);

		fake.events.length = 0;
		fake.debugOptions?.requestQuit();
		expect(fake.events).toEqual([["app.quit"]]);
	});

	it("打包版不开调试运行时", async () => {
		fake.app.isPackaged = true;

		await startLocalRpcServer({ actionSystem, rendererCdp, handles: {}, log });

		expect(fake.debugOptions).toBeUndefined();
		expect(fake.events).toEqual([
			[
				"startDesktopLocalRpcServer",
				{ actions: { kind: "actions", runtime: actionRuntime }, debug: undefined, host: { kind: "host" } },
				endpointOptions,
			],
			["info", "local RPC server ready", { transport: "http", url: "http://127.0.0.1:4100", debugEnabled: false }],
		]);
	});

	it("启动失败只记日志，不留句柄", async () => {
		const error = new Error("EADDRINUSE");
		fake.startError = error;
		const handles: MainProcessHandles = {};

		await expect(startLocalRpcServer({ actionSystem, rendererCdp, handles, log })).resolves.toBeUndefined();

		expect(handles.localRpcServer).toBeUndefined();
		expect(fake.events).toEqual([
			["startDesktopLocalRpcServer", expect.anything(), endpointOptions],
			["error", "failed to start local RPC server", error],
		]);
	});

	it("宿主能力按需取终端与端口服务，浏览器打开请求只发给仍存活的主窗口", async () => {
		await startLocalRpcServer({ actionSystem, rendererCdp, handles: {}, log });
		const deps = fake.hostDeps;
		if (!deps) throw new Error("host RPC runtime was not created");
		const payload = { workspaceId: "ws-1", url: "http://localhost:3000" };

		expect(deps.getTerminals()).toEqual({ kind: "terminals" });
		expect(deps.getLocalPorts()).toEqual({ kind: "local-ports" });

		expect(deps.openBrowserUrl(payload)).toBe(false);
		const destroyed = fakeWindow({ destroyed: true });
		fake.mainWindow = destroyed;
		expect(deps.openBrowserUrl(payload)).toBe(false);
		const contentsDestroyed = fakeWindow({ contentsDestroyed: true });
		fake.mainWindow = contentsDestroyed;
		expect(deps.openBrowserUrl(payload)).toBe(false);
		const live = fakeWindow();
		fake.mainWindow = live;
		expect(deps.openBrowserUrl(payload)).toBe(true);

		expect(destroyed.sent).toEqual([]);
		expect(contentsDestroyed.sent).toEqual([]);
		expect(live.sent).toEqual([[HOST_BROWSER_OPEN_CHANNEL, payload]]);
	});
});
