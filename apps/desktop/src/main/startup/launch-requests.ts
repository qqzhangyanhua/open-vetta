import { app } from "electron";
import type { PluginPackageOpenService } from "../plugins/plugin-package-open-service.js";
import { getMainWindow, showMainWindow } from "../window-manager.js";

// 外部拉起应用的入口：vetta:// 深链、Finder 打开关联文件、第二个实例。

const PROTOCOL = "vetta";

// Register the vetta:// protocol for pairing invites and other deep links.
// Deferred until after renderer content paint (with isDefaultProtocolClient guard)
// so Windows cold start avoids synchronous HKCU registry writes before app.whenReady().
export function registerProtocolClient({
	isCliMode,
	devMainEntryPath,
}: {
	isCliMode: boolean;
	devMainEntryPath: string;
}): void {
	if (isCliMode) return;
	if (!app.isPackaged && process.platform === "win32") {
		if (!app.isDefaultProtocolClient(PROTOCOL, process.execPath, [devMainEntryPath])) {
			app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [devMainEntryPath]);
		}
		return;
	}
	if (!app.isDefaultProtocolClient(PROTOCOL)) {
		app.setAsDefaultProtocolClient(PROTOCOL);
	}
}

/**
 * 深链入口（`vetta://pair/...` 等）：不解析具体路由，只负责把应用窗口叫回前台。
 * OAuth 回调曾经也走这里，随云服务下线一并移除（ADR-0156）。
 */
function receiveProtocolUrl(rawUrl: string): void {
	void rawUrl;
	const mainWindow = getMainWindow();
	if (mainWindow) {
		if (mainWindow.isMinimized()) mainWindow.restore();
		// loopback 回调时前台是浏览器，只 focus 窗口不足以把应用抢回来。
		if (process.platform === "darwin") app.focus({ steal: true });
		mainWindow.focus();
	}
}

/** macOS 可能在 ready 之前就投递 open-url，所以 main.ts 在模块顶层同步注册。 */
export function registerOpenUrlHandler(): void {
	app.on("open-url", (event, url) => {
		event.preventDefault();
		receiveProtocolUrl(url);
	});
}

/** 关联文件交给插件包打开服务；不认识的文件不拦截，留给系统默认处理。 */
export function registerOpenFileHandler(pluginPackageOpenService: PluginPackageOpenService | undefined): void {
	app.on("open-file", (event, filePath) => {
		if (!pluginPackageOpenService?.enqueue(filePath)) return;
		event.preventDefault();
	});
}

/** 第二个实例经 argv 转交深链与插件包，并把已有主窗口叫回前台。 */
export function registerSecondInstanceHandler(pluginPackageOpenService: PluginPackageOpenService | undefined): void {
	app.on("second-instance", (_event, argv) => {
		const protocolUrl = argv.find((arg) => arg.startsWith(`${PROTOCOL}://`));
		if (protocolUrl) {
			receiveProtocolUrl(protocolUrl);
		}
		pluginPackageOpenService?.enqueueFromArgv(argv);
		showMainWindow();
	});
}
