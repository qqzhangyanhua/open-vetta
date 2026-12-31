import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppActionSystem } from "../app-actions/index.js";
import type { DesktopRemoteDesktopController } from "../remote-control/desktop-remote-access-manager.js";
import type { RemoteActionHost } from "../remote-control/remote-actions.js";
import type { RemotePluginCallBridgeOptions } from "../remote-control/remote-plugin-call.js";
import { createRemoteAccess, startRemoteDesktopHostFromEnv } from "./remote-access.js";
import type { MainLog } from "./types.js";

const mocks = vi.hoisted(() => ({
	app: { isPackaged: false },
	startDesktopRemoteDesktopHost: vi.fn(async (_options: object) => ({})),
	getDesktopRemoteAccessManager: vi.fn((..._args: unknown[]) => ({ kind: "remote-access-manager" })),
	listPlugins: vi.fn(),
	onPluginsChanged: vi.fn(),
	getReloadToken: vi.fn((pluginId: string) => `reload:${pluginId}`),
	callBridgeOptions: [] as unknown[],
	viewsHostOptions: [] as unknown[],
}));

vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("../plugins/plugin-catalog.js", () => ({
	listPlugins: mocks.listPlugins,
	onPluginsChanged: mocks.onPluginsChanged,
	pluginDevLinkService: { getReloadToken: mocks.getReloadToken },
}));
vi.mock("../remote-control/desktop-remote-access-instance.js", () => ({
	getDesktopRemoteAccessManager: mocks.getDesktopRemoteAccessManager,
}));
vi.mock("../remote-control/desktop-remote-desktop-host.js", () => ({
	startDesktopRemoteDesktopHost: mocks.startDesktopRemoteDesktopHost,
}));
vi.mock("../remote-control/remote-plugin-call.js", () => ({
	RemotePluginCallBridge: class {
		constructor(options: unknown) {
			mocks.callBridgeOptions.push(options);
		}
	},
}));
vi.mock("../remote-control/remote-plugin-views.js", () => ({
	RemotePluginViewsHost: class {
		constructor(options: unknown) {
			mocks.viewsHostOptions.push(options);
		}
	},
}));

const ENV_NAMES = [
	"VETTA_REMOTE_RELAY_BASE_URL",
	"VETTA_REMOTE_DESKTOP_SIGNALING_URL",
	"VETTA_REMOTE_DESKTOP_PAIRING_TOKEN",
	"VETTA_REMOTE_DESKTOP_INPUT_ENABLED",
	"VETTA_DESKTOP_DEV_URL",
] as const;
const savedEnv = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
const appRoot = "/repo/apps/desktop";

function createLog(): MainLog {
	return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function create() {
	const send = vi.fn();
	const mainWindow = { webContents: { send } } as unknown as BrowserWindow;
	const catalogGet = vi.fn((actionId: string) => ({ id: actionId }));
	const runtimeRun = vi.fn(async () => "ran");
	const actionSystem = {
		catalog: { get: catalogGet },
		runtime: { run: runtimeRun },
	} as unknown as AppActionSystem;
	const result = createRemoteAccess({ mainWindow, actionSystem, appRoot });
	const [relayBaseUrl, remoteDesktop, actions, legacyRelayBaseUrls, pluginViews] = mocks.getDesktopRemoteAccessManager
		.mock.calls[0] as [
		string,
		DesktopRemoteDesktopController | undefined,
		RemoteActionHost,
		readonly string[],
		unknown,
	];
	return {
		result,
		send,
		catalogGet,
		runtimeRun,
		relayBaseUrl,
		remoteDesktop,
		actions,
		legacyRelayBaseUrls,
		pluginViews,
	};
}

beforeEach(() => {
	for (const name of ENV_NAMES) delete process.env[name];
	mocks.app.isPackaged = false;
	mocks.callBridgeOptions.length = 0;
	mocks.viewsHostOptions.length = 0;
});

afterEach(() => {
	vi.clearAllMocks();
	for (const [name, value] of savedEnv) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
});

describe("startRemoteDesktopHostFromEnv", () => {
	it("没有同时给出信令地址与配对令牌时不拉起远程桌面宿主", () => {
		process.env.VETTA_REMOTE_DESKTOP_SIGNALING_URL = "wss://signal.example/host";

		startRemoteDesktopHostFromEnv({ appRoot, log: createLog() });

		expect(mocks.startDesktopRemoteDesktopHost).not.toHaveBeenCalled();
	});

	it("两者都给出时按环境变量拉起，失败只记日志", async () => {
		process.env.VETTA_REMOTE_DESKTOP_SIGNALING_URL = "wss://signal.example/host";
		process.env.VETTA_REMOTE_DESKTOP_PAIRING_TOKEN = "pairing-token";
		process.env.VETTA_REMOTE_DESKTOP_INPUT_ENABLED = "true";
		process.env.VETTA_DESKTOP_DEV_URL = "http://localhost:5173";
		const error = new Error("signaling unreachable");
		mocks.startDesktopRemoteDesktopHost.mockRejectedValueOnce(error);
		const log = createLog();

		startRemoteDesktopHostFromEnv({ appRoot, log });

		expect(mocks.startDesktopRemoteDesktopHost).toHaveBeenCalledWith({
			signalingUrl: "wss://signal.example/host",
			pairingToken: "pairing-token",
			inputEnabled: true,
			appRoot,
			isPackaged: false,
			devServerUrl: "http://localhost:5173",
		});
		await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith("remote desktop host failed to start", error));
	});
});

describe("createRemoteAccess", () => {
	it("默认连项目自建中继，并继续在旧中继上等之前配对的手机", () => {
		const { relayBaseUrl, legacyRelayBaseUrls, result, pluginViews } = create();

		expect(relayBaseUrl).toBe("wss://relay.openvetta.com");
		expect(legacyRelayBaseUrls).toEqual(["wss://relay.flowerwine.dpdns.org"]);
		expect(pluginViews).toBe(result.remotePluginViews);
		expect(result.remoteAccessManager).toEqual({ kind: "remote-access-manager" });
	});

	it("配置了自定义中继时只用它，不再等旧中继", () => {
		process.env.VETTA_REMOTE_RELAY_BASE_URL = "wss://relay.self-hosted.example";

		const { relayBaseUrl, legacyRelayBaseUrls } = create();

		expect(relayBaseUrl).toBe("wss://relay.self-hosted.example");
		expect(legacyRelayBaseUrls).toEqual([]);
	});

	it("手机控制桌面时经中继拉起远程桌面宿主；环境变量已直连远程桌面时不再交给手机接入", async () => {
		process.env.VETTA_DESKTOP_DEV_URL = "http://localhost:5173";
		const { remoteDesktop } = create();

		await remoteDesktop?.start({
			relayBaseUrl: "wss://relay.openvetta.com",
			pairingId: "pairing-1",
			desktopSecret: "a b/c",
			screenOnDemand: true,
		});

		expect(mocks.startDesktopRemoteDesktopHost).toHaveBeenCalledWith({
			signalingTarget: "wss://relay.openvetta.com/v2/desktop/pairing-1/host#pairing=a%20b%2Fc",
			inputEnabled: true,
			screenOnDemand: true,
			appRoot,
			isPackaged: false,
			devServerUrl: "http://localhost:5173",
		});

		vi.clearAllMocks();
		process.env.VETTA_REMOTE_DESKTOP_SIGNALING_URL = "wss://signal.example/host";
		process.env.VETTA_REMOTE_DESKTOP_PAIRING_TOKEN = "pairing-token";
		expect(create().remoteDesktop).toBeUndefined();
	});

	it("手机调用的动作转给应用动作系统，插件视图请求经主窗口转给渲染进程", async () => {
		const { actions, catalogGet, runtimeRun, send, result } = create();
		const context = { source: "remote" } as unknown as Parameters<RemoteActionHost["run"]>[2];

		expect(actions.get("app.open")).toEqual({ id: "app.open" });
		await expect(actions.run("app.open", { a: 1 }, context)).resolves.toBe("ran");
		expect(catalogGet).toHaveBeenCalledWith("app.open");
		expect(runtimeRun).toHaveBeenCalledWith("app.open", { a: 1 }, context);

		const [callOptions] = mocks.callBridgeOptions as RemotePluginCallBridgeOptions[];
		const request = { id: "call-1" } as unknown as Parameters<RemotePluginCallBridgeOptions["send"]>[1];
		callOptions?.send("plugin:remote-call", request);
		expect(send).toHaveBeenCalledWith("plugin:remote-call", request);

		const [viewsOptions] = mocks.viewsHostOptions as {
			listPlugins: unknown;
			onPluginsChanged: unknown;
			devReloadToken: (pluginId: string) => string;
			hostRoot: string;
			calls: unknown;
		}[];
		expect(viewsOptions?.listPlugins).toBe(mocks.listPlugins);
		expect(viewsOptions?.onPluginsChanged).toBe(mocks.onPluginsChanged);
		expect(viewsOptions?.devReloadToken("demo")).toBe("reload:demo");
		expect(viewsOptions?.hostRoot).toBe(join(appRoot, "dist", "plugin-view-host"));
		expect(viewsOptions?.calls).toBe(result.remotePluginCalls);
	});

	it("打包版的插件视图宿主目录直接在应用根下", () => {
		mocks.app.isPackaged = true;

		create();

		const [viewsOptions] = mocks.viewsHostOptions as { hostRoot: string }[];
		expect(viewsOptions?.hostRoot).toBe(join(appRoot, "", "plugin-view-host"));
	});
});
