import { app } from "electron";
import { HOST_BROWSER_OPEN_CHANNEL } from "../../shared/host-browser-ipc.js";
import type { AppActionSystem } from "../app-actions/index.js";
import { createActionRpcRuntime } from "../app-actions/rpc.js";
import { createAppDebugRuntime } from "../app-debug/index.js";
import { createDebugRpcRuntime } from "../app-debug/rpc.js";
import type { RendererCdpConfiguration } from "../app-debug/ui/renderer-cdp.js";
import { getLocalPortsService } from "../local-ports/host.js";
import { getLocalRpcServerEndpointFilePath } from "../local-rpc/endpoint-file.js";
import { createDesktopHostRpcRuntime } from "../local-rpc/host-runtime.js";
import { startDesktopLocalRpcServer } from "../local-rpc/server.js";
import { getDesktopTerminalServiceIfReady } from "../terminal/host.js";
import { getMainWindow } from "../window-manager.js";
import type { MainLog, MainProcessHandles } from "./types.js";

/**
 * 启动本地 RPC 服务：应用动作、开发态调试与宿主能力。就绪后把句柄记进 handles，
 * 退出清理据此关闭；启动失败只记日志，返回的 Promise 不会 reject。
 */
export function startLocalRpcServer({
	actionSystem,
	rendererCdp,
	handles,
	log,
}: {
	actionSystem: AppActionSystem;
	rendererCdp: RendererCdpConfiguration;
	handles: MainProcessHandles;
	log: MainLog;
}): Promise<void> {
	return startDesktopLocalRpcServer(
		{
			actions: createActionRpcRuntime(actionSystem.runtime),
			debug: app.isPackaged
				? undefined
				: createDebugRpcRuntime(createAppDebugRuntime({ rendererCdp, requestQuit: () => app.quit() })),
			host: createDesktopHostRpcRuntime({
				getTerminals: () => getDesktopTerminalServiceIfReady(),
				getLocalPorts: () => getLocalPortsService(),
				openBrowserUrl: (payload) => {
					const win = getMainWindow();
					if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
					win.webContents.send(HOST_BROWSER_OPEN_CHANNEL, payload);
					return true;
				},
			}),
		},
		{
			endpointFilePath: getLocalRpcServerEndpointFilePath(),
		},
	)
		.then((server) => {
			handles.localRpcServer = server;
			log.info("local RPC server ready", {
				transport: server.endpoint.transport,
				url: server.endpoint.url,
				debugEnabled: !app.isPackaged,
			});
		})
		.catch((err: unknown) => {
			log.error("failed to start local RPC server", err);
		});
}
