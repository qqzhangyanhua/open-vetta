import type {
	WebhookCreateInput,
	WebhookEndpointPublic,
	WebhookMessage,
	WebhookMutationResult,
	WebhookProviderDescriptor,
	WebhookSendResult,
	WebhookUpdatePatch,
} from "../preload/api-types/webhook.js";
import { invokeChannel } from "./ipc-contract.js";

export const WEBHOOK_CHANNELS = {
	LIST: invokeChannel<[], WebhookEndpointPublic[]>("vetta:webhook:list"),
	LIST_PROVIDERS: invokeChannel<[], WebhookProviderDescriptor[]>("vetta:webhook:list-providers"),
	CREATE: invokeChannel<[input: WebhookCreateInput], WebhookMutationResult>("vetta:webhook:create"),
	UPDATE: invokeChannel<[id: string, patch: WebhookUpdatePatch], WebhookMutationResult>("vetta:webhook:update"),
	DELETE: invokeChannel<[id: string], { ok: boolean }>("vetta:webhook:delete"),
	TOGGLE: invokeChannel<[id: string, enabled: boolean], WebhookMutationResult>("vetta:webhook:toggle"),
	TEST: invokeChannel<[id: string], WebhookSendResult>("vetta:webhook:test"),
	SEND: invokeChannel<[id: string, message: WebhookMessage], WebhookSendResult>("vetta:webhook:send"),
} as const;
