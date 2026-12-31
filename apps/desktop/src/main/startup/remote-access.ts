import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { app } from "electron";
import type { AppActionSystem } from "../app-actions/index.js";
import { listPlugins, onPluginsChanged, pluginDevLinkService } from "../plugins/plugin-catalog.js";
import { getDesktopRemoteAccessManager } from "../remote-control/desktop-remote-access-instance.js";
import { startDesktopRemoteDesktopHost } from "../remote-control/desktop-remote-desktop-host.js";
import { RemotePluginCallBridge } from "../remote-control/remote-plugin-call.js";
import { RemotePluginViewsHost } from "../remote-control/remote-plugin-views.js";
import type { MainLog } from "./types.js";

/** 项目自建的 Cloudflare 中继；用户可在配置里改成自己的部署。换托管时改这个域名的指向，不改地址。 */
const DEFAULT_REMOTE_RELAY_BASE_URL = "wss://relay.openvetta.com";
/** 以前的默认中继：之前配对的手机还记着它，电脑在那里也等着，直到告诉过手机新地址。 */
const LEGACY_REMOTE_RELAY_BASE_URLS = ["wss://relay.flowerwine.dpdns.org"];

/** 环境变量同时给了远程桌面信令地址与配对令牌时，主窗口创建后直接拉起远程桌面宿主；失败只记日志。 */
export function startRemoteDesktopHostFromEnv({ appRoot, log }: { appRoot: string; log: MainLog }): void {
	const remoteDesktopTarget = process.env.VETTA_REMOTE_DESKTOP_SIGNALING_URL;
	const remoteDesktopToken = process.env.VETTA_REMOTE_DESKTOP_PAIRING_TOKEN;
	if (remoteDesktopTarget && remoteDesktopToken) {
		void startDesktopRemoteDesktopHost({
			signalingUrl: remoteDesktopTarget,
			pairingToken: remoteDesktopToken,
			inputEnabled: process.env.VETTA_REMOTE_DESKTOP_INPUT_ENABLED === "true",
			appRoot,
			isPackaged: app.isPackaged,
			devServerUrl: process.env.VETTA_DESKTOP_DEV_URL,
		}).catch((error: unknown) => {
			log.error("remote desktop host failed to start", error);
		});
	}
}

/** 装配手机接入：插件工具调用视图与远程访问管理器。只构造对象，不开端口、不连中继。 */
export function createRemoteAccess({
	mainWindow,
	actionSystem,
	appRoot,
}: {
	mainWindow: BrowserWindow;
	actionSystem: AppActionSystem;
	appRoot: string;
}) {
	// 手机渲染插件的工具调用视图（ADR-0173）：槽位清单由渲染进程推来，这里只缓存；
	// 没有手机在线时不订阅任何东西。
	const remotePluginCalls = new RemotePluginCallBridge({
		send: (channel, request) => mainWindow.webContents.send(channel, request),
	});
	const remotePluginViews = new RemotePluginViewsHost({
		listPlugins,
		devReloadToken: (pluginId) => pluginDevLinkService.getReloadToken(pluginId),
		hostRoot: join(appRoot, app.isPackaged ? "" : "dist", "plugin-view-host"),
		onPluginsChanged,
		calls: remotePluginCalls,
	});
	// 手机接入：这里只构造，不开端口、不连中继。restore() 读到已配对设备才会
	// 真正启动，没有手机时桌面端零负担。
	const remoteAccessManager = getDesktopRemoteAccessManager(
		process.env.VETTA_REMOTE_RELAY_BASE_URL ?? DEFAULT_REMOTE_RELAY_BASE_URL,
		process.env.VETTA_REMOTE_DESKTOP_SIGNALING_URL && process.env.VETTA_REMOTE_DESKTOP_PAIRING_TOKEN
			? undefined
			: {
					start: ({ relayBaseUrl, pairingId, desktopSecret, screenOnDemand }) =>
						startDesktopRemoteDesktopHost({
							signalingTarget: `${relayBaseUrl}/v2/desktop/${pairingId}/host#pairing=${encodeURIComponent(desktopSecret)}`,
							// Started only for a phone allowed to control this desktop in Settings.
							inputEnabled: true,
							screenOnDemand,
							appRoot,
							isPackaged: app.isPackaged,
							devServerUrl: process.env.VETTA_DESKTOP_DEV_URL,
						}),
				},
		{
			get: (actionId) => actionSystem.catalog.get(actionId),
			run: (actionId, input, context) => actionSystem.runtime.run(actionId, input, context),
		},
		process.env.VETTA_REMOTE_RELAY_BASE_URL ? [] : LEGACY_REMOTE_RELAY_BASE_URLS,
		remotePluginViews,
	);
	return { remotePluginCalls, remotePluginViews, remoteAccessManager };
}
