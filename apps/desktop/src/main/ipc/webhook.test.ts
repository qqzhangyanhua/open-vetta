import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebhookEndpointPublic } from "../../preload/api-types/webhook.js";
import { createWebhookApi } from "../../preload/apis/webhook.js";
import { WEBHOOK_CHANNELS } from "../../shared/webhook-ipc.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const endpoint: WebhookEndpointPublic = {
	id: "wh-1",
	kind: "feishu",
	name: "Alerts",
	enabled: true,
	createdAt: "2026-01-01T00:00:00Z",
	updatedAt: "2026-01-01T00:00:00Z",
};

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	deleted: [] as string[],
	sent: [] as Array<{ id: string; message: unknown }>,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../webhook/index.js", () => ({
	getWebhookManager: () => ({
		list: () => [endpoint],
		listProviderDescriptors: () => [{ kind: "feishu", displayName: "Feishu" }],
		create: () => endpoint,
		update: (_id: string, patch: { name?: string }) => ({ ...endpoint, ...patch }),
		delete: (id: string) => state.deleted.push(id),
		setEnabled: (_id: string, enabled: boolean) => ({ ...endpoint, enabled }),
		test: async () => ({ ok: true }),
		send: async (id: string, message: unknown) => {
			state.sent.push({ id, message });
			return { ok: true };
		},
	}),
}));

import { registerWebhookIpc } from "./webhook.js";

describe("webhook typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.deleted.length = 0;
		state.sent.length = 0;
	});

	it("wires all webhook CRUD, test, and send channels with boundary validation and clean disposal", async () => {
		const dispose = registerWebhookIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
		} as unknown as IpcRenderer;
		const { webhook } = createWebhookApi(ipc);

		expect(await webhook.list()).toEqual([endpoint]);
		expect(await webhook.listProviders()).toEqual([{ kind: "feishu", displayName: "Feishu" }]);
		expect(await webhook.create({ kind: "feishu", name: "Alerts", webhookUrl: "https://example.test/hook" })).toEqual(
			{ ok: true, endpoint },
		);
		expect(await webhook.update("wh-1", { name: "Updated" })).toEqual({
			ok: true,
			endpoint: { ...endpoint, name: "Updated" },
		});
		expect(await webhook.toggle("wh-1", false)).toEqual({ ok: true, endpoint: { ...endpoint, enabled: false } });
		expect(await webhook.test("wh-1")).toEqual({ ok: true });
		expect(await webhook.send("wh-1", { text: "hello" })).toEqual({ ok: true });
		expect(await webhook.delete("wh-1")).toEqual({ ok: true });
		expect(state.deleted).toEqual(["wh-1"]);
		expect(state.sent).toEqual([{ id: "wh-1", message: { text: "hello" } }]);

		await expect(ipc.invoke(WEBHOOK_CHANNELS.TOGGLE, "wh-1", "bad")).rejects.toThrow("invalid enabled");
		await expect(ipc.invoke(WEBHOOK_CHANNELS.DELETE, "")).rejects.toThrow("invalid id");

		dispose();
		expect(state.handlers.size).toBe(0);
	});
});
