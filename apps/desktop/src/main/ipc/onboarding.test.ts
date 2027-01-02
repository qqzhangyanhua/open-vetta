import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAppshotApi } from "../../preload/apis/appshot.js";
import { type HelperPermissions, ONBOARDING_CHANNELS } from "../../shared/onboarding-ipc.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;
type OnListener = (event: unknown, ...args: unknown[]) => void;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	mainListeners: new Map<string, Set<OnListener>>(),
	sentEvents: [] as Array<{ channel: string; args: unknown[] }>,
	dragCalls: [] as Array<{ file: string; icon: unknown }>,
	windowOps: [] as string[],
	perms: { accessibility: false, screenRecording: false } as HelperPermissions,
	helperPath: "/nonexistent/helper.app",
	onboardingWindowOpen: true,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
		on: (channel: string, listener: OnListener) => {
			let set = state.mainListeners.get(channel);
			if (!set) {
				set = new Set();
				state.mainListeners.set(channel, set);
			}
			set.add(listener);
		},
		removeListener: (channel: string, listener: OnListener) => {
			state.mainListeners.get(channel)?.delete(listener);
		},
	},
	nativeImage: {
		createFromPath: (p: string) => ({ path: p }),
	},
}));

vi.mock("../appshot/appshot-service.js", () => ({
	checkHelperPermissions: async () => ({ ...state.perms }),
	requestHelperPermissions: async () => {
		state.perms = { accessibility: true, screenRecording: true };
		return { ...state.perms };
	},
}));

vi.mock("../appshot/helper-resolver.js", () => ({
	resolveHelperAppBundlePath: () => state.helperPath,
}));

vi.mock("../onboarding-window.js", () => ({
	getOnboardingWindow: () =>
		state.onboardingWindowOpen
			? {
					isDestroyed: () => false,
					webContents: {
						send: (channel: string, ...args: unknown[]) => state.sentEvents.push({ channel, args }),
					},
				}
			: null,
	showOnboardingWindow: () => state.windowOps.push("show"),
	closeOnboardingWindow: () => state.windowOps.push("close"),
}));

vi.mock("../window-manager.js", () => ({
	appIconPngPath: "/fake/icon.png",
}));

vi.mock("../logger.js", () => ({
	getAppLogger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
}));

import { registerOnboardingIpc } from "./onboarding.js";

describe("onboarding typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.mainListeners.clear();
		state.sentEvents.length = 0;
		state.dragCalls.length = 0;
		state.windowOps.length = 0;
		state.perms = { accessibility: false, screenRecording: false };
		state.helperPath = "/nonexistent/helper.app";
		state.onboardingWindowOpen = true;
	});

	it("handles permission checks, broadcasts updates, shows/closes window, and reports drag error when helper is missing", async () => {
		const dispose = registerOnboardingIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
		} as unknown as IpcRenderer;

		const { appshot } = createAppshotApi(ipc);
		await appshot.openOnboarding();
		expect(state.windowOps).toEqual(["show"]);

		const checked = await ipc.invoke(ONBOARDING_CHANNELS.CHECK_PERMISSIONS);
		expect(checked).toEqual({ accessibility: false, screenRecording: false });
		const requested = await ipc.invoke(ONBOARDING_CHANNELS.REQUEST_PERMISSIONS);
		expect(requested).toEqual({ accessibility: true, screenRecording: true });

		expect(state.sentEvents).toEqual([
			{ channel: ONBOARDING_CHANNELS.PERMISSIONS_UPDATED, args: [{ accessibility: false, screenRecording: false }] },
			{ channel: ONBOARDING_CHANNELS.PERMISSIONS_UPDATED, args: [{ accessibility: true, screenRecording: true }] },
		]);

		const senderEvents: string[] = [];
		for (const listener of state.mainListeners.get(ONBOARDING_CHANNELS.START_DRAG) ?? []) {
			listener({
				sender: {
					isDestroyed: () => false,
					send: (channel: string) => senderEvents.push(channel),
					startDrag: (payload: { file: string; icon: unknown }) => state.dragCalls.push(payload),
				},
			});
		}
		expect(senderEvents).toEqual([ONBOARDING_CHANNELS.DRAG_ERROR]);

		await ipc.invoke(ONBOARDING_CHANNELS.CLOSE);
		expect(state.windowOps).toEqual(["show", "close"]);

		dispose();
		expect(state.handlers.size).toBe(0);
		expect(state.mainListeners.get(ONBOARDING_CHANNELS.START_DRAG)?.size ?? 0).toBe(0);
	});
});
