import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginDevBootstrapResult } from "../plugins/plugin-dev-bootstrap.js";
import { startPluginDevSessions } from "./plugin-dev-sessions.js";
import type { MainLog } from "./types.js";

const fake = vi.hoisted(() => ({
	events: [] as unknown[][],
	outcome: { ready: [], failures: [] } as PluginDevBootstrapResult | Error,
}));

vi.mock("../plugins/plugin-dev-bootstrap.js", () => ({
	startConfiguredPluginDevWatches: async (desktopAppDir: string): Promise<PluginDevBootstrapResult> => {
		fake.events.push(["startConfiguredPluginDevWatches", desktopAppDir]);
		if (fake.outcome instanceof Error) throw fake.outcome;
		return fake.outcome;
	},
}));

const appRoot = "/repo/apps/desktop";

// 日志与被调用的入口记进同一条事件序列，断言完整序列即同时钉住内容、先后与「没有多余输出」。
const log: MainLog = {
	info: (...args) => fake.events.push(["info", ...args]),
	warn: (...args) => fake.events.push(["warn", ...args]),
	error: (...args) => fake.events.push(["error", ...args]),
};

beforeEach(() => {
	fake.events.length = 0;
	fake.outcome = { ready: [], failures: [] };
});

describe("startPluginDevSessions", () => {
	it("分别记下就绪与失败的插件开发会话", async () => {
		fake.outcome = {
			ready: [
				{ id: "alpha", projectDir: "/plugins/alpha" },
				{ id: "beta", projectDir: "/plugins/beta" },
			],
			failures: [{ project: { id: "gamma", projectDir: "/plugins/gamma" }, error: new Error("vite exited") }],
		};

		await startPluginDevSessions({ appRoot, log });

		expect(fake.events).toEqual([
			["startConfiguredPluginDevWatches", appRoot],
			["info", "plugin development sessions ready", { plugins: ["alpha", "beta"] }],
			[
				"error",
				"some configured plugin development sessions failed",
				{ failures: [{ pluginId: "gamma", projectDir: "/plugins/gamma", error: "vite exited" }] },
			],
		]);
	});

	it("没有配置插件开发会话时不记日志", async () => {
		await startPluginDevSessions({ appRoot, log });

		expect(fake.events).toEqual([["startConfiguredPluginDevWatches", appRoot]]);
	});

	it("启动失败只记日志", async () => {
		const error = new Error("config unreadable");
		fake.outcome = error;

		await expect(startPluginDevSessions({ appRoot, log })).resolves.toBeUndefined();

		expect(fake.events).toEqual([
			["startConfiguredPluginDevWatches", appRoot],
			["error", "failed to start configured plugin development sessions", error],
		]);
	});
});
