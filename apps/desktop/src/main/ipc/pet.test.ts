import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PetActionVideo, PetDecoration } from "../../preload/api-types/pet.js";
import { createPetApi } from "../../preload/apis/pet.js";
import { DEFAULT_PET_CONFIG, type PetConfig } from "../../shared/pet-config.js";
import { PET_CHANNELS } from "../../shared/pet-ipc.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;
type EventListener = (event: unknown, ...args: unknown[]) => void;

const bus = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	listeners: new Map<string, Set<EventListener>>(),
	calls: [] as Array<{ op: string; args: unknown[] }>,
	config: null as PetConfig | null,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => {
			bus.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			bus.handlers.delete(channel);
		},
	},
}));

vi.mock("../pet/pet-service.js", () => ({
	readCurrentPetConfig: () => bus.config ?? { ...DEFAULT_PET_CONFIG },
	updatePetConfig: (patch: Partial<PetConfig>) => {
		bus.config = { ...(bus.config ?? DEFAULT_PET_CONFIG), ...patch };
		bus.calls.push({ op: "updatePetConfig", args: [patch] });
		return bus.config;
	},
	showDesktopPet: () => {
		bus.config = { ...(bus.config ?? DEFAULT_PET_CONFIG), enabled: true };
		bus.calls.push({ op: "showDesktopPet", args: [] });
		return bus.config;
	},
	hideDesktopPet: () => {
		bus.config = { ...(bus.config ?? DEFAULT_PET_CONFIG), enabled: false };
		bus.calls.push({ op: "hideDesktopPet", args: [] });
		return bus.config;
	},
	setDesktopPetActionFromUser: (actionId: string) => {
		bus.calls.push({ op: "setAction", args: [actionId] });
	},
	listPetDecorations: (): PetDecoration[] => [
		{
			id: "monitor",
			fileName: "monitor.png",
			label: "Monitor",
			labelKey: "settings.decoration.items.monitor",
			found: true,
			url: "vetta-media://pet/monitor.png",
		},
	],
	listDesktopPetActionVideos: (): PetActionVideo[] => [
		{ id: "penguin_nap_on_keyboard", found: true, url: "vetta-media://pet/penguin_nap_on_keyboard.webm" },
	],
	resizeDesktopPetWindowByWheel: async (deltaY: number) => {
		bus.calls.push({ op: "resizeByWheel", args: [deltaY] });
	},
	resizeDesktopPetVideoByWheel: async (actionId: string, deltaY: number) => {
		bus.calls.push({ op: "resizeVideoByWheel", args: [actionId, deltaY] });
	},
	beginDesktopPetWindowMove: () => {
		bus.calls.push({ op: "beginWindowMove", args: [] });
	},
	moveDesktopPetWindow: () => {
		bus.calls.push({ op: "moveWindow", args: [] });
	},
	endDesktopPetWindowMove: () => {
		bus.calls.push({ op: "endWindowMove", args: [] });
	},
	beginDesktopPetWindowResize: (corner: string) => {
		bus.calls.push({ op: "beginWindowResize", args: [corner] });
	},
	setDesktopPetWindowSize: async (size: number, corner?: string) => {
		bus.calls.push({ op: "setWindowSize", args: [size, corner] });
	},
	setDesktopPetContentSize: (content: unknown) => {
		bus.calls.push({ op: "setContentSize", args: [content] });
	},
	endDesktopPetWindowResize: async (size: number) => {
		bus.calls.push({ op: "endWindowResize", args: [size] });
	},
	setDesktopPetVideoBaseSize: async (actionId: string, baseSize: number) => {
		bus.calls.push({ op: "setVideoBaseSize", args: [actionId, baseSize] });
	},
	setDesktopPetMousePassthrough: (enabled: boolean) => {
		bus.calls.push({ op: "setMousePassthrough", args: [enabled] });
	},
	setDesktopPetVideoHitbox: (hitbox: unknown) => {
		bus.calls.push({ op: "setVideoHitbox", args: [hitbox] });
	},
}));

import { registerPetIpc } from "./pet.js";

function createFakeIpcRenderer(): IpcRenderer {
	return {
		invoke: async (channel: string, ...args: unknown[]) => {
			const handler = bus.handlers.get(channel);
			if (!handler) throw new Error(`No handler for ${channel}`);
			return handler({}, ...args);
		},
		on: (channel: string, listener: EventListener) => {
			let set = bus.listeners.get(channel);
			if (!set) {
				set = new Set();
				bus.listeners.set(channel, set);
			}
			set.add(listener);
		},
		removeListener: (channel: string, listener: EventListener) => {
			bus.listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;
}

describe("pet typed IPC contract", () => {
	beforeEach(() => {
		bus.handlers.clear();
		bus.listeners.clear();
		bus.calls.length = 0;
		bus.config = { ...DEFAULT_PET_CONFIG };
	});

	it("wires main handlers and preload pet API across config, window controls, and config events", async () => {
		const dispose = registerPetIpc();
		const ipc = createFakeIpcRenderer();
		const { pet } = createPetApi(ipc);

		const initial = await pet.getConfig();
		expect(initial).toEqual(DEFAULT_PET_CONFIG);

		const updated = await pet.setConfig({ size: 240 });
		expect(updated.size).toBe(240);
		expect((await pet.show()).enabled).toBe(true);
		expect((await pet.hide()).enabled).toBe(false);
		expect(await pet.getDecorations()).toHaveLength(1);
		expect(await pet.getActionVideos()).toEqual([
			{ id: "penguin_nap_on_keyboard", found: true, url: "vetta-media://pet/penguin_nap_on_keyboard.webm" },
		]);

		await pet.setAction("penguin_nap_on_keyboard");
		await pet.setAction("not-a-valid-action");

		await ipc.invoke(PET_CHANNELS.RESIZE_BY_WHEEL, -120);
		await ipc.invoke(PET_CHANNELS.RESIZE_VIDEO_BY_WHEEL, "penguin_nap_on_keyboard", 40);
		await ipc.invoke(PET_CHANNELS.BEGIN_WINDOW_MOVE);
		await ipc.invoke(PET_CHANNELS.MOVE_WINDOW_BY);
		await ipc.invoke(PET_CHANNELS.END_WINDOW_MOVE);
		await ipc.invoke(PET_CHANNELS.BEGIN_WINDOW_RESIZE, "bottom-right");
		await ipc.invoke(PET_CHANNELS.SET_WINDOW_SIZE, 220, "top-left");
		await ipc.invoke(PET_CHANNELS.SET_CONTENT_SIZE, { width: 180, height: 160 });
		await ipc.invoke(PET_CHANNELS.END_WINDOW_RESIZE, 220);
		await ipc.invoke(PET_CHANNELS.SET_VIDEO_BASE_SIZE, "penguin_nap_on_keyboard", 190);
		await ipc.invoke(PET_CHANNELS.SET_MOUSE_PASSTHROUGH, true);
		await ipc.invoke(PET_CHANNELS.SET_VIDEO_HITBOX, { x: 1, y: 2, width: 100, height: 80 });

		expect(bus.calls).toContainEqual({ op: "setAction", args: ["penguin_nap_on_keyboard"] });
		expect(bus.calls.filter((c) => c.op === "setAction")).toHaveLength(1);
		expect(bus.calls).toContainEqual({ op: "resizeVideoByWheel", args: ["penguin_nap_on_keyboard", 40] });
		expect(bus.calls).toContainEqual({ op: "setVideoBaseSize", args: ["penguin_nap_on_keyboard", 190] });
		expect(bus.calls).toContainEqual({ op: "setWindowSize", args: [220, "top-left"] });
		expect(bus.calls).toContainEqual({ op: "setContentSize", args: [{ width: 180, height: 160 }] });
		expect(bus.calls).toContainEqual({ op: "setMousePassthrough", args: [true] });
		expect(bus.calls).toContainEqual({ op: "setVideoHitbox", args: [{ x: 1, y: 2, width: 100, height: 80 }] });

		const receivedConfigs: PetConfig[] = [];
		const unsub = pet.onConfigChanged((cfg) => receivedConfigs.push(cfg));
		for (const listener of bus.listeners.get(PET_CHANNELS.CONFIG_CHANGED) ?? []) {
			listener({}, updated);
		}
		expect(receivedConfigs).toEqual([updated]);
		unsub();
		expect(bus.listeners.get(PET_CHANNELS.CONFIG_CHANGED)?.size ?? 0).toBe(0);

		dispose();
		expect(bus.handlers.size).toBe(0);
	});

	it("validates untrusted arguments on pet IPC boundaries and allows clean re-registration", async () => {
		const dispose = registerPetIpc();
		const ipc = createFakeIpcRenderer();

		await expect(ipc.invoke(PET_CHANNELS.SET_CONFIG, null)).rejects.toThrow("Invalid pet config");

		await ipc.invoke(PET_CHANNELS.RESIZE_BY_WHEEL, "bad");
		await ipc.invoke(PET_CHANNELS.BEGIN_WINDOW_RESIZE, "center");
		await ipc.invoke(PET_CHANNELS.SET_CONTENT_SIZE, { width: Number.NaN, height: 10 });
		await ipc.invoke(PET_CHANNELS.SET_MOUSE_PASSTHROUGH, "yes");
		await ipc.invoke(PET_CHANNELS.SET_VIDEO_HITBOX, { x: 1 });

		expect(bus.calls).toEqual([{ op: "setVideoHitbox", args: [undefined] }]);

		dispose();
		const disposeAgain = registerPetIpc();
		expect(bus.handlers.size).toBe(19);
		disposeAgain();
		expect(bus.handlers.size).toBe(0);
	});
});
