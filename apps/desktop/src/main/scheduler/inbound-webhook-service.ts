import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { getVettaHomePath } from "@vetta/action-rpc";
import type {
	AutomationInboundWebhookSecretResult,
	AutomationInboundWebhookStatus,
	InboundWebhookEventPayload,
	ScheduledTask,
} from "../../shared/automation.js";
import { getAppLogger } from "../logger.js";
import { SchedulerServiceError } from "./scheduler-error.js";

const LOOPBACK_HOST = "127.0.0.1";
const MAX_PAYLOAD_BYTES = 64 * 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_CALLS = 12;
const STORE_VERSION = 1;

interface StoredInboundHook {
	readonly enabled: boolean;
	readonly secret: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly lastTriggeredAt: number | null;
	readonly triggerCount: number;
}

interface InboundWebhookStoreFile {
	readonly version: number;
	readonly preferredPort: number | null;
	readonly hooks: Record<string, StoredInboundHook>;
}

export interface InboundWebhookServiceDeps {
	readonly storeFilePath?: string;
	readonly now?: () => number;
	readonly generateSecret?: () => string;
	readonly logger?: {
		readonly info: (...args: unknown[]) => void;
		readonly warn: (...args: unknown[]) => void;
	};
	readonly getTask: (taskId: string) => Promise<ScheduledTask | undefined>;
	readonly triggerTask: (
		taskId: string,
		event: InboundWebhookEventPayload,
	) => Promise<{ readonly status: "triggered" | "skipped_running" }>;
	readonly rateLimitMaxCalls?: number;
	readonly rateLimitWindowMs?: number;
}

export interface InboundWebhookService {
	start(): Promise<void>;
	shutdown(): Promise<void>;
	getListeningPort(): number | null;
	getStatus(taskId: string): Promise<AutomationInboundWebhookStatus>;
	setEnabled(taskId: string, enabled: boolean): Promise<AutomationInboundWebhookStatus>;
	revealSecret(taskId: string): Promise<AutomationInboundWebhookSecretResult>;
	rotateSecret(taskId: string): Promise<AutomationInboundWebhookSecretResult>;
	removeTask(taskId: string): Promise<void>;
}

function defaultGenerateSecret(): string {
	return `whsec_${randomBytes(24).toString("hex")}`;
}

function maskSecretPreview(secret: string): string {
	if (secret.length <= 12) return "••••••••";
	return `${secret.slice(0, 8)}…${secret.slice(-4)}`;
}

function constantTimeStringEquals(left: string, right: string): boolean {
	const leftDigest = createHash("sha256").update(left, "utf8").digest();
	const rightDigest = createHash("sha256").update(right, "utf8").digest();
	return timingSafeEqual(leftDigest, rightDigest);
}

function verifyRequestAuth(req: IncomingMessage, rawBody: Buffer, expectedSecret: string): boolean {
	const authHeader = firstHeader(req, "authorization");
	if (authHeader) {
		const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
		if (match?.[1] && constantTimeStringEquals(match[1].trim(), expectedSecret)) {
			return true;
		}
	}

	const tokenHeader = firstHeader(req, "x-vetta-webhook-token");
	if (tokenHeader && constantTimeStringEquals(tokenHeader.trim(), expectedSecret)) {
		return true;
	}

	const hubSignature = firstHeader(req, "x-hub-signature-256");
	if (hubSignature) {
		const match = /^sha256=([0-9a-fA-F]{64})$/.exec(hubSignature.trim());
		if (match?.[1]) {
			const expectedHmac = createHmac("sha256", expectedSecret).update(rawBody).digest();
			const providedHmac = Buffer.from(match[1], "hex");
			if (providedHmac.length === expectedHmac.length && timingSafeEqual(providedHmac, expectedHmac)) {
				return true;
			}
		}
	}

	return false;
}

function firstHeader(req: IncomingMessage, lowerName: string): string | null {
	const raw = req.headers[lowerName];
	if (typeof raw === "string") return raw.trim() || null;
	if (Array.isArray(raw)) return raw[0]?.trim() || null;
	return null;
}

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
	if (res.writableEnded) return;
	const payload = JSON.stringify(body);
	res.writeHead(statusCode, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
		"Content-Length": Buffer.byteLength(payload),
	});
	res.end(payload);
}

class PayloadTooLargeError extends Error {
	constructor() {
		super("Webhook payload exceeds 64 KiB limit");
	}
}

function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
	return new Promise<Buffer>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		let settled = false;

		const fail = (err: Error): void => {
			if (settled) return;
			settled = true;
			reject(err);
		};

		req.on("data", (chunk: Buffer | string) => {
			if (settled) return;
			const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
			total += buf.length;
			if (total > maxBytes) {
				req.resume();
				fail(new PayloadTooLargeError());
				return;
			}
			chunks.push(buf);
		});
		req.on("end", () => {
			if (settled) return;
			settled = true;
			resolve(Buffer.concat(chunks));
		});
		req.on("error", (err) => fail(err));
	});
}

async function writeAtomicPrivate(filePath: string, content: string): Promise<void> {
	await mkdir(dirname(filePath), { recursive: true });
	const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
	await writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
	await rename(tmp, filePath);
}

export function createInboundWebhookService(deps: InboundWebhookServiceDeps): InboundWebhookService {
	const storeFilePath = deps.storeFilePath ?? join(getVettaHomePath(), "automation-inbound-webhooks.json");
	const now = deps.now ?? Date.now;
	const generateSecret = deps.generateSecret ?? defaultGenerateSecret;
	const rateLimitMaxCalls = deps.rateLimitMaxCalls ?? RATE_LIMIT_MAX_CALLS;
	const rateLimitWindowMs = deps.rateLimitWindowMs ?? RATE_LIMIT_WINDOW_MS;
	const log = deps.logger ?? {
		info: (...args: unknown[]) => getAppLogger("scheduler-inbound-webhook").info(...args),
		warn: (...args: unknown[]) => getAppLogger("scheduler-inbound-webhook").warn(...args),
	};

	let storeLoaded = false;
	let store: InboundWebhookStoreFile = {
		version: STORE_VERSION,
		preferredPort: null,
		hooks: {},
	};
	let storeMutationChain: Promise<void> = Promise.resolve();
	let server: Server | null = null;
	let activePort: number | null = null;
	let serverTransition: Promise<void> = Promise.resolve();
	let shuttingDown = false;
	const rateWindows = new Map<string, number[]>();

	async function ensureStoreLoaded(): Promise<void> {
		if (storeLoaded) return;
		try {
			const raw = await readFile(storeFilePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<InboundWebhookStoreFile>;
			const hooks: Record<string, StoredInboundHook> = {};
			if (parsed && typeof parsed.hooks === "object" && parsed.hooks !== null) {
				for (const [taskId, entry] of Object.entries(parsed.hooks)) {
					if (entry && typeof entry === "object" && typeof entry.secret === "string" && entry.secret.length > 0) {
						hooks[taskId] = {
							enabled: entry.enabled === true,
							secret: entry.secret,
							createdAt: typeof entry.createdAt === "number" ? entry.createdAt : now(),
							updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : now(),
							lastTriggeredAt: typeof entry.lastTriggeredAt === "number" ? entry.lastTriggeredAt : null,
							triggerCount:
								typeof entry.triggerCount === "number" && entry.triggerCount >= 0 ? entry.triggerCount : 0,
						};
					}
				}
			}
			store = {
				version: STORE_VERSION,
				preferredPort:
					typeof parsed?.preferredPort === "number" &&
					Number.isInteger(parsed.preferredPort) &&
					parsed.preferredPort > 0 &&
					parsed.preferredPort <= 65535
						? parsed.preferredPort
						: null,
				hooks,
			};
		} catch {
			store = { version: STORE_VERSION, preferredPort: null, hooks: {} };
		}
		storeLoaded = true;
	}

	function mutateStore<T>(mutator: () => T | Promise<T>): Promise<T> {
		const run = async (): Promise<T> => {
			await ensureStoreLoaded();
			const result = await mutator();
			await writeAtomicPrivate(storeFilePath, `${JSON.stringify(store, null, 2)}\n`);
			return result;
		};
		const next = storeMutationChain.then(run, run);
		storeMutationChain = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	function hasAnyEnabledHook(): boolean {
		return Object.values(store.hooks).some((hook) => hook.enabled);
	}

	function buildWebhookUrl(taskId: string): string | null {
		if (!activePort) return null;
		return `http://${LOOPBACK_HOST}:${activePort}/webhooks/${encodeURIComponent(taskId)}`;
	}

	function buildStatus(taskId: string, hook: StoredInboundHook | undefined): AutomationInboundWebhookStatus {
		const enabled = hook?.enabled === true;
		return {
			taskId,
			enabled,
			url: enabled ? buildWebhookUrl(taskId) : null,
			port: enabled ? activePort : null,
			hasSecret: Boolean(hook?.secret),
			secretPreview: hook?.secret ? maskSecretPreview(hook.secret) : null,
			lastTriggeredAt: hook?.lastTriggeredAt ?? null,
			triggerCount: hook?.triggerCount ?? 0,
		};
	}

	function tryConsumeRateSlot(taskId: string, timestamp: number): boolean {
		const floor = timestamp - rateLimitWindowMs;
		const recent = (rateWindows.get(taskId) ?? []).filter((ts) => ts > floor);
		if (recent.length >= rateLimitMaxCalls) {
			rateWindows.set(taskId, recent);
			return false;
		}
		recent.push(timestamp);
		rateWindows.set(taskId, recent);
		return true;
	}

	async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const rawUrl = req.url ?? "/";
		let pathname = "/";
		try {
			pathname = new URL(rawUrl, `http://${LOOPBACK_HOST}`).pathname;
		} catch {
			sendJson(res, 400, { ok: false, error: "Invalid request URL" });
			return;
		}

		const routeMatch = /^\/webhooks\/([^/]+)\/?$/.exec(pathname);
		if (!routeMatch?.[1]) {
			sendJson(res, 404, { ok: false, error: "Not found" });
			return;
		}
		if (req.method !== "POST") {
			res.setHeader("Allow", "POST");
			sendJson(res, 405, { ok: false, error: "Method not allowed; use POST" });
			return;
		}

		let taskId: string;
		try {
			taskId = decodeURIComponent(routeMatch[1]);
		} catch {
			sendJson(res, 400, { ok: false, error: "Invalid task identifier" });
			return;
		}

		await ensureStoreLoaded();
		const hook = store.hooks[taskId];
		if (!hook || !hook.enabled) {
			sendJson(res, 404, { ok: false, error: "Webhook endpoint is not active" });
			return;
		}

		let rawBody: Buffer;
		try {
			rawBody = await readRequestBody(req, MAX_PAYLOAD_BYTES);
		} catch (err) {
			if (err instanceof PayloadTooLargeError) {
				sendJson(res, 413, { ok: false, error: err.message });
				return;
			}
			sendJson(res, 400, { ok: false, error: "Failed to read request body" });
			return;
		}

		if (!verifyRequestAuth(req, rawBody, hook.secret)) {
			sendJson(res, 401, { ok: false, error: "Unauthorized webhook signature or token" });
			return;
		}

		const timestamp = now();
		if (!tryConsumeRateSlot(taskId, timestamp)) {
			sendJson(res, 429, { ok: false, error: "Rate limit exceeded for this webhook" });
			return;
		}

		const task = await deps.getTask(taskId);
		if (!task) {
			sendJson(res, 404, { ok: false, error: "Automation task not found" });
			return;
		}
		if (!task.enabled) {
			sendJson(res, 409, { ok: false, error: "Automation task is paused or disabled" });
			return;
		}

		const eventPayload: InboundWebhookEventPayload = {
			eventName:
				firstHeader(req, "x-vetta-event") ??
				firstHeader(req, "x-github-event") ??
				firstHeader(req, "x-gitlab-event") ??
				firstHeader(req, "x-webhook-event"),
			deliveryId:
				firstHeader(req, "x-github-delivery") ??
				firstHeader(req, "x-request-id") ??
				firstHeader(req, "x-webhook-delivery"),
			contentType: firstHeader(req, "content-type"),
			bodyText: rawBody.toString("utf8"),
		};

		try {
			const outcome = await deps.triggerTask(taskId, eventPayload);
			await mutateStore(() => {
				const latest = store.hooks[taskId];
				if (latest) {
					store.hooks[taskId] = {
						...latest,
						lastTriggeredAt: timestamp,
						triggerCount: latest.triggerCount + 1,
						updatedAt: timestamp,
					};
				}
			});
			sendJson(res, 202, { ok: true, taskId, status: outcome.status });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const statusCode = err instanceof SchedulerServiceError && err.code === "SCHEDULER_TASK_DISABLED" ? 409 : 500;
			sendJson(res, statusCode, { ok: false, error: message });
		}
	}

	function listenOnPort(candidatePort: number): Promise<{ readonly srv: Server; readonly port: number }> {
		return new Promise((resolve, reject) => {
			const srv = createServer((req, res) => {
				void handleHttpRequest(req, res).catch((err: unknown) => {
					log.warn("inbound webhook request error", err);
					sendJson(res, 500, { ok: false, error: "Internal server error" });
				});
			});
			const onError = (err: Error): void => {
				srv.close();
				reject(err);
			};
			srv.once("error", onError);
			srv.listen(candidatePort, LOOPBACK_HOST, () => {
				srv.off("error", onError);
				const addr = srv.address() as AddressInfo | null;
				if (!addr || typeof addr.port !== "number") {
					srv.close();
					reject(new Error("Failed to resolve inbound webhook listening port"));
					return;
				}
				resolve({ srv, port: addr.port });
			});
		});
	}

	async function syncServerState(): Promise<void> {
		const run = async (): Promise<void> => {
			await ensureStoreLoaded();
			const shouldListen = !shuttingDown && hasAnyEnabledHook();
			if (!shouldListen) {
				if (server) {
					const closing = server;
					server = null;
					activePort = null;
					await new Promise<void>((resolve) => closing.close(() => resolve()));
				}
				return;
			}
			if (server && activePort !== null) return;

			let bound: { readonly srv: Server; readonly port: number };
			if (store.preferredPort !== null) {
				try {
					bound = await listenOnPort(store.preferredPort);
				} catch {
					bound = await listenOnPort(0);
				}
			} else {
				bound = await listenOnPort(0);
			}
			server = bound.srv;
			activePort = bound.port;
			if (store.preferredPort !== bound.port) {
				await mutateStore(() => {
					store = { ...store, preferredPort: bound.port };
				});
			}
			log.info(`Inbound automation webhook listener ready on http://${LOOPBACK_HOST}:${bound.port}`);
		};
		const next = serverTransition.then(run, run);
		serverTransition = next.then(
			() => undefined,
			() => undefined,
		);
		await next;
	}

	return {
		async start() {
			shuttingDown = false;
			await ensureStoreLoaded();
			await syncServerState();
		},

		async shutdown() {
			shuttingDown = true;
			await syncServerState();
			rateWindows.clear();
		},

		getListeningPort() {
			return activePort;
		},

		async getStatus(taskId) {
			await ensureStoreLoaded();
			if (store.hooks[taskId]?.enabled && !server && !shuttingDown) {
				await syncServerState();
			}
			return buildStatus(taskId, store.hooks[taskId]);
		},

		async setEnabled(taskId, enabled) {
			const task = await deps.getTask(taskId);
			if (!task) {
				throw new SchedulerServiceError("SCHEDULER_TASK_NOT_FOUND", "定时任务不存在。", {
					taskId,
				});
			}
			const timestamp = now();
			await mutateStore(() => {
				const existing = store.hooks[taskId];
				store.hooks[taskId] = existing
					? { ...existing, enabled, updatedAt: timestamp }
					: {
							enabled,
							secret: generateSecret(),
							createdAt: timestamp,
							updatedAt: timestamp,
							lastTriggeredAt: null,
							triggerCount: 0,
						};
			});
			await syncServerState();
			return buildStatus(taskId, store.hooks[taskId]);
		},

		async revealSecret(taskId) {
			const task = await deps.getTask(taskId);
			if (!task) {
				throw new SchedulerServiceError("SCHEDULER_TASK_NOT_FOUND", "定时任务不存在。", {
					taskId,
				});
			}
			await ensureStoreLoaded();
			let hook = store.hooks[taskId];
			if (!hook) {
				const timestamp = now();
				await mutateStore(() => {
					const created: StoredInboundHook = {
						enabled: false,
						secret: generateSecret(),
						createdAt: timestamp,
						updatedAt: timestamp,
						lastTriggeredAt: null,
						triggerCount: 0,
					};
					store.hooks[taskId] = created;
					hook = created;
				});
			}
			if (hook?.enabled && !server && !shuttingDown) {
				await syncServerState();
			}
			return {
				status: buildStatus(taskId, hook),
				secret: hook!.secret,
			};
		},

		async rotateSecret(taskId) {
			const task = await deps.getTask(taskId);
			if (!task) {
				throw new SchedulerServiceError("SCHEDULER_TASK_NOT_FOUND", "定时任务不存在。", {
					taskId,
				});
			}
			const timestamp = now();
			let nextSecret = "";
			await mutateStore(() => {
				const existing = store.hooks[taskId];
				nextSecret = generateSecret();
				store.hooks[taskId] = existing
					? { ...existing, secret: nextSecret, updatedAt: timestamp }
					: {
							enabled: true,
							secret: nextSecret,
							createdAt: timestamp,
							updatedAt: timestamp,
							lastTriggeredAt: null,
							triggerCount: 0,
						};
			});
			await syncServerState();
			return {
				status: buildStatus(taskId, store.hooks[taskId]),
				secret: nextSecret,
			};
		},

		async removeTask(taskId) {
			await ensureStoreLoaded();
			if (!store.hooks[taskId]) return;
			rateWindows.delete(taskId);
			await mutateStore(() => {
				delete store.hooks[taskId];
			});
			await syncServerState();
		},
	};
}

let desktopInboundWebhookService: InboundWebhookService | undefined;

export function initializeDesktopInboundWebhookService(deps: InboundWebhookServiceDeps): InboundWebhookService {
	desktopInboundWebhookService ??= createInboundWebhookService(deps);
	return desktopInboundWebhookService;
}

export function getDesktopInboundWebhookServiceIfReady(): InboundWebhookService | undefined {
	return desktopInboundWebhookService;
}
