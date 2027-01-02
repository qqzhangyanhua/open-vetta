import type { IpcRenderer, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";
import { registerPermissionsIpc } from "./permissions.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	openedUrls: [] as string[],
	notificationsSupported: true,
	helperPermissions: { accessibility: true, screenRecording: false },
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
	Notification: {
		isSupported: () => fake.notificationsSupported,
	},
	shell: {
		openExternal: async (url: string) => {
			fake.openedUrls.push(url);
		},
	},
}));

vi.mock("../appshot/appshot-service.js", () => ({
	checkHelperPermissions: async () => fake.helperPermissions,
}));

const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value: platform });
}

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	return { api: createSystemApi(ipc, {} as WebUtils).permissions, invoke };
}

describe("permissions preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.openedUrls = [];
		fake.notificationsSupported = true;
		fake.helperPermissions = { accessibility: true, screenRecording: false };
		dispose = registerPermissionsIpc();
	});

	afterEach(() => {
		dispose();
		setPlatform(originalPlatform);
	});

	it("registers permissions channels and tears them down cleanly", () => {
		expect([...fake.handlers.keys()].sort()).toEqual(["vetta:permissions:check-all", "vetta:permissions:open-pane"]);

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);

		dispose = registerPermissionsIpc();
		expect([...fake.handlers.keys()].sort()).toEqual(["vetta:permissions:check-all", "vetta:permissions:open-pane"]);
	});

	it("reports unknown permissions off macOS and skips opening system panes", async () => {
		setPlatform("linux");
		const { api } = connectRenderer();

		expect(await api.checkAll()).toEqual({
			fullDiskAccess: "unknown",
			accessibility: "unknown",
			notifications: "unknown",
			screenRecording: "unknown",
		});
		await api.openPane("accessibility");
		expect(fake.openedUrls).toEqual([]);
	});

	it("checks macOS helper permissions, opens system panes, and rejects invalid pane kinds", async () => {
		setPlatform("darwin");
		fake.notificationsSupported = false;
		const { api, invoke } = connectRenderer();

		const snap = await api.checkAll();
		expect(snap.accessibility).toBe("granted");
		expect(snap.screenRecording).toBe("denied");
		expect(snap.notifications).toBe("denied");

		await api.openPane("accessibility");
		expect(fake.openedUrls).toEqual([
			"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
		]);

		await expect(invoke("vetta:permissions:open-pane", "camera")).rejects.toThrow("Invalid permission kind: camera");
	});
});
