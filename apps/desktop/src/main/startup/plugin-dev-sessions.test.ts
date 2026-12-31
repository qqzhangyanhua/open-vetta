import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginDevBootstrapResult } from "../plugins/plugin-dev-bootstrap.js";
import { startPluginDevSessions } from "./plugin-dev-sessions.js";

const mocks = vi.hoisted(() => ({
	startConfiguredPluginDevWatches: vi.fn(
		async (_desktopAppDir: string): Promise<PluginDevBootstrapResult> => ({ ready: [], failures: [] }),
	),
}));

vi.mock("../plugins/plugin-dev-bootstrap.js", () => ({
	startConfiguredPluginDevWatches: mocks.startConfiguredPluginDevWatches,
}));

const appRoot = "/repo/apps/desktop";

function start() {
	const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	return { log, done: startPluginDevSessions({ appRoot, log }) };
}

afterEach(() => {
	vi.clearAllMocks();
});

describe("startPluginDevSessions", () => {
	it("分别记下就绪与失败的插件开发会话", async () => {
		mocks.startConfiguredPluginDevWatches.mockResolvedValueOnce({
			ready: [
				{ id: "alpha", projectDir: "/plugins/alpha" },
				{ id: "beta", projectDir: "/plugins/beta" },
			],
			failures: [{ project: { id: "gamma", projectDir: "/plugins/gamma" }, error: new Error("vite exited") }],
		});
		const { log, done } = start();

		await done;

		expect(mocks.startConfiguredPluginDevWatches).toHaveBeenCalledWith(appRoot);
		expect(log.info).toHaveBeenCalledWith("plugin development sessions ready", { plugins: ["alpha", "beta"] });
		expect(log.error).toHaveBeenCalledWith("some configured plugin development sessions failed", {
			failures: [{ pluginId: "gamma", projectDir: "/plugins/gamma", error: "vite exited" }],
		});
	});

	it("没有配置插件开发会话时不记日志", async () => {
		const { log, done } = start();

		await done;

		expect(log.info).not.toHaveBeenCalled();
		expect(log.error).not.toHaveBeenCalled();
	});

	it("启动失败只记日志", async () => {
		const error = new Error("config unreadable");
		mocks.startConfiguredPluginDevWatches.mockRejectedValueOnce(error);
		const { log, done } = start();

		await expect(done).resolves.toBeUndefined();

		expect(log.error).toHaveBeenCalledWith("failed to start configured plugin development sessions", error);
	});
});
