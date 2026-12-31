import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOST_BROWSER_OPEN_CHANNEL } from "../../shared/host-browser-ipc.js";
import type { AppActionSystem } from "../app-actions/index.js";
import type { RendererCdpConfiguration } from "../app-debug/ui/renderer-cdp.js";
import type { DesktopHostRpcDeps } from "../local-rpc/host-runtime.js";
import type { DesktopLocalRpcServerHandle } from "../local-rpc/server.js";
import { startLocalRpcServer } from "./local-rpc.js";
import type { MainLog, MainProcessHandles } from "./types.js";

const mocks = vi.hoisted(() => ({
	app: { isPackaged: false, quit: vi.fn() },
	createActionRpcRuntime: vi.fn((runtime: unknown) => ({ kind: "actions", runtime })),
	createAppDebugRuntime: vi.fn((_options: { rendererCdp: unknown; requestQuit: () => void }) => ({
		kind: "debug-runtime",
	})),
	createDebugRpcRuntime: vi.fn((runtime: unknown) => ({ kind: "debug-rpc", runtime })),
	createDesktopHostRpcRuntime: vi.fn((_deps: object) => ({ kind: "host" })),
	startDesktopLocalRpcServer: vi.fn(async (_runtime: object, _options: object): Promise<unknown> => undefined),
	getMainWindow: vi.fn((): unknown => null),
	getDesktopTerminalServiceIfReady: vi.fn(() => ({ kind: "terminals" })),
	getLocalPortsService: vi.fn(() => ({ kind: "local-ports" })),
}));

vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("../app-actions/rpc.js", () => ({ createActionRpcRuntime: mocks.createActionRpcRuntime }));
vi.mock("../app-debug/index.js", () => ({ createAppDebugRuntime: mocks.createAppDebugRuntime }));
vi.mock("../app-debug/rpc.js", () => ({ createDebugRpcRuntime: mocks.createDebugRpcRuntime }));
vi.mock("../local-ports/host.js", () => ({ getLocalPortsService: mocks.getLocalPortsService }));
vi.mock("../local-rpc/endpoint-file.js", () => ({
	getLocalRpcServerEndpointFilePath: () => "/vetta/desktop-app/local-rpc.json",
}));
vi.mock("../local-rpc/host-runtime.js", () => ({ createDesktopHostRpcRuntime: mocks.createDesktopHostRpcRuntime }));
vi.mock("../local-rpc/server.js", () => ({ startDesktopLocalRpcServer: mocks.startDesktopLocalRpcServer }));
vi.mock("../terminal/host.js", () => ({ getDesktopTerminalServiceIfReady: mocks.getDesktopTerminalServiceIfReady }));
vi.mock("../window-manager.js", () => ({ getMainWindow: mocks.getMainWindow }));

const actionRuntime = { kind: "action-runtime" };
const actionSystem = { catalog: {}, runtime: actionRuntime } as unknown as AppActionSystem;
const rendererCdp: RendererCdpConfiguration = { configured: false, reason: "not_development" };
const server: DesktopLocalRpcServerHandle = {
	endpoint: { transport: "http", url: "http://127.0.0.1:4100", token: "token" },
	close: async () => {},
};

function start() {
	const handles: MainProcessHandles = {};
	const log: MainLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const done = startLocalRpcServer({ actionSystem, rendererCdp, handles, log });
	return { handles, log, done };
}

function hostDeps(): DesktopHostRpcDeps {
	const [deps] = mocks.createDesktopHostRpcRuntime.mock.calls[0] as [DesktopHostRpcDeps];
	return deps;
}

function fakeWindow({ destroyed = false, contentsDestroyed = false } = {}) {
	return {
		isDestroyed: () => destroyed,
		webContents: { isDestroyed: () => contentsDestroyed, send: vi.fn() },
	};
}

beforeEach(() => {
	mocks.app.isPackaged = false;
	mocks.startDesktopLocalRpcServer.mockResolvedValue(server);
});

afterEach(() => {
	vi.clearAllMocks();
});

describe("startLocalRpcServer", () => {
	it("开发态带上调试运行时，就绪后记下句柄供退出清理关闭", async () => {
		const { handles, log, done } = start();

		await done;

		expect(mocks.startDesktopLocalRpcServer).toHaveBeenCalledWith(
			{
				actions: { kind: "actions", runtime: actionRuntime },
				debug: { kind: "debug-rpc", runtime: { kind: "debug-runtime" } },
				host: { kind: "host" },
			},
			{ endpointFilePath: "/vetta/desktop-app/local-rpc.json" },
		);
		const [debugOptions] = mocks.createAppDebugRuntime.mock.calls[0] ?? [];
		expect(debugOptions?.rendererCdp).toBe(rendererCdp);
		debugOptions?.requestQuit();
		expect(mocks.app.quit).toHaveBeenCalledOnce();
		expect(handles.localRpcServer).toBe(server);
		expect(log.info).toHaveBeenCalledWith("local RPC server ready", {
			transport: "http",
			url: "http://127.0.0.1:4100",
			debugEnabled: true,
		});
	});

	it("打包版不开调试运行时", async () => {
		mocks.app.isPackaged = true;
		const { log, done } = start();

		await done;

		expect(mocks.createAppDebugRuntime).not.toHaveBeenCalled();
		expect(mocks.startDesktopLocalRpcServer.mock.calls[0]?.[0]).toMatchObject({ debug: undefined });
		expect(log.info).toHaveBeenCalledWith("local RPC server ready", expect.objectContaining({ debugEnabled: false }));
	});

	it("启动失败只记日志，不留句柄", async () => {
		const error = new Error("EADDRINUSE");
		mocks.startDesktopLocalRpcServer.mockRejectedValueOnce(error);
		const { handles, log, done } = start();

		await expect(done).resolves.toBeUndefined();

		expect(handles.localRpcServer).toBeUndefined();
		expect(log.error).toHaveBeenCalledWith("failed to start local RPC server", error);
	});

	it("宿主能力按需取终端与端口服务，浏览器打开请求只发给仍存活的主窗口", async () => {
		const { done } = start();
		await done;
		const deps = hostDeps();
		const payload = { workspaceId: "ws-1", url: "http://localhost:3000" };

		expect(deps.getTerminals()).toEqual({ kind: "terminals" });
		expect(deps.getLocalPorts()).toEqual({ kind: "local-ports" });

		expect(deps.openBrowserUrl(payload)).toBe(false);
		mocks.getMainWindow.mockReturnValue(fakeWindow({ destroyed: true }));
		expect(deps.openBrowserUrl(payload)).toBe(false);
		mocks.getMainWindow.mockReturnValue(fakeWindow({ contentsDestroyed: true }));
		expect(deps.openBrowserUrl(payload)).toBe(false);

		const win = fakeWindow();
		mocks.getMainWindow.mockReturnValue(win);
		expect(deps.openBrowserUrl(payload)).toBe(true);
		expect(win.webContents.send).toHaveBeenCalledWith(HOST_BROWSER_OPEN_CHANNEL, payload);
	});
});
