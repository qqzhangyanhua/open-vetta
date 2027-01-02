import { WEBHOOK_CHANNELS } from "../../shared/webhook-ipc.js";
import type { WebhookCreateInput, WebhookMessage, WebhookUpdatePatch } from "../webhook/index.js";
import { getWebhookManager } from "../webhook/index.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

function assertNonEmptyString(value: unknown, field: string): asserts value is string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`invalid ${field}`);
	}
}

function asObject<T>(value: unknown, field: string): T {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`invalid ${field}`);
	}
	return value as T;
}

export function registerWebhookIpc(): () => void {
	const manager = getWebhookManager();

	return composeDisposers(
		handleIpc(WEBHOOK_CHANNELS.LIST, () => manager.list()),
		handleIpc(WEBHOOK_CHANNELS.LIST_PROVIDERS, () => manager.listProviderDescriptors()),
		handleIpc(WEBHOOK_CHANNELS.CREATE, (_event, payload) => {
			try {
				return { ok: true as const, endpoint: manager.create(asObject<WebhookCreateInput>(payload, "payload")) };
			} catch (err) {
				return { ok: false as const, error: (err as Error).message };
			}
		}),
		handleIpc(WEBHOOK_CHANNELS.UPDATE, (_event, id, patch) => {
			assertNonEmptyString(id, "id");
			try {
				return { ok: true as const, endpoint: manager.update(id, asObject<WebhookUpdatePatch>(patch, "patch")) };
			} catch (err) {
				return { ok: false as const, error: (err as Error).message };
			}
		}),
		handleIpc(WEBHOOK_CHANNELS.DELETE, (_event, id) => {
			assertNonEmptyString(id, "id");
			manager.delete(id);
			return { ok: true as const };
		}),
		handleIpc(WEBHOOK_CHANNELS.TOGGLE, (_event, id, enabled) => {
			assertNonEmptyString(id, "id");
			if (typeof enabled !== "boolean") throw new Error("invalid enabled");
			try {
				return { ok: true as const, endpoint: manager.setEnabled(id, enabled) };
			} catch (err) {
				return { ok: false as const, error: (err as Error).message };
			}
		}),
		handleIpc(WEBHOOK_CHANNELS.TEST, async (_event, id) => {
			assertNonEmptyString(id, "id");
			return manager.test(id);
		}),
		handleIpc(WEBHOOK_CHANNELS.SEND, async (_event, id, message) => {
			assertNonEmptyString(id, "id");
			return manager.send(id, asObject<WebhookMessage>(message, "message"));
		}),
	);
}
