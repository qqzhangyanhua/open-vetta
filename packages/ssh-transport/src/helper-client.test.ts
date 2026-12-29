import { afterEach, describe, expect, it, vi } from "vitest";
import { SshHelperCallAbortedError, SshHelperClient, SshHelperClosedError, SshHelperError } from "./helper-client.js";
import type { SshProcessChannel } from "./process-runner.js";

function createFakeChannel(options?: { onWrite?: (line: string, send: (message: unknown) => void) => void }): {
	client: SshHelperClient;
	sentLines: string[];
	sendFromHelper: (message: unknown) => void;
	exitHelper: (exitCode?: number | null, stderr?: string) => void;
} {
	let feed!: (chunk: Uint8Array) => void;
	let resolveExit!: (value: { exitCode: number | null; stderr: string }) => void;
	const exited = new Promise<{ exitCode: number | null; stderr: string }>((resolve) => {
		resolveExit = resolve;
	});
	const sentLines: string[] = [];
	const sendFromHelper = (message: unknown): void => {
		feed(new TextEncoder().encode(`${JSON.stringify(message)}\n`));
	};
	const channel: SshProcessChannel = {
		write(chunk) {
			const text = new TextDecoder().decode(chunk).trim();
			sentLines.push(text);
			options?.onWrite?.(text, sendFromHelper);
		},
		end() {
			resolveExit({ exitCode: 0, stderr: "" });
		},
		kill() {
			resolveExit({ exitCode: null, stderr: "" });
		},
		exited,
	};
	const client = SshHelperClient.attach((cb) => {
		feed = cb;
		return channel;
	});
	return {
		client,
		sentLines,
		sendFromHelper,
		exitHelper: (exitCode = 0, stderr = "") => resolveExit({ exitCode, stderr }),
	};
}

describe("SshHelperClient resilience", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("cleans up pending RPC state immediately when aborted and ignores late replies", async () => {
		const { client, sendFromHelper } = createFakeChannel();
		const controller = new AbortController();

		const pending = client.call("fs.stat", { path: "/slow" }, { signal: controller.signal });
		expect(client.pendingCount).toBe(1);

		controller.abort();
		await expect(pending).rejects.toSatisfy(
			(error: unknown) => error instanceof SshHelperCallAbortedError && error.reason === "aborted",
		);
		expect(client.pendingCount).toBe(0);

		// Late reply for id=1 must be ignored without corrupting the connection.
		sendFromHelper({ id: 1, result: { size: 42 } });

		const next = client.call<{ ok: boolean }>("ping");
		sendFromHelper({ id: 2, result: { ok: true } });
		await expect(next).resolves.toEqual({ ok: true });
		expect(client.pendingCount).toBe(0);
	});

	it("rejects timed-out calls and clears pending entries without leaking timers", async () => {
		vi.useFakeTimers();
		const { client } = createFakeChannel();

		const pending = client.call("fs.readFile", { path: "/hung" }, { timeoutMs: 250 });
		expect(client.pendingCount).toBe(1);

		const rejection = expect(pending).rejects.toSatisfy(
			(error: unknown) => error instanceof SshHelperCallAbortedError && error.reason === "timeout",
		);
		await vi.advanceTimersByTimeAsync(250);
		await rejection;
		expect(client.pendingCount).toBe(0);
	});

	it("closes the client cleanly when channel.write throws synchronously", async () => {
		const { client } = createFakeChannel({
			onWrite() {
				throw new Error("write EPIPE");
			},
		});

		await expect(client.call("ping")).rejects.toBeInstanceOf(SshHelperClosedError);
		expect(client.isClosed).toBe(true);
		expect(client.pendingCount).toBe(0);
	});

	it("supports ping directly and falls back to hello when an older helper responds ENOSYS", async () => {
		const modern = createFakeChannel({
			onWrite(line, send) {
				const req = JSON.parse(line) as { id: number; method: string };
				if (req.method === "ping") send({ id: req.id, result: { ok: true, nowMs: 1234 } });
			},
		});
		await expect(modern.client.ping()).resolves.toBeUndefined();

		const legacyMethods: string[] = [];
		const legacy = createFakeChannel({
			onWrite(line, send) {
				const req = JSON.parse(line) as { id: number; method: string };
				legacyMethods.push(req.method);
				if (req.method === "ping") {
					send({ id: req.id, error: { code: "ENOSYS", message: "unknown method: ping" } });
				} else if (req.method === "hello") {
					send({
						id: req.id,
						result: { protocolVersion: "1.1.0", os: "linux", arch: "amd64", home: "/home/dev" },
					});
				}
			},
		});
		await expect(legacy.client.ping()).resolves.toBeUndefined();
		expect(legacyMethods).toEqual(["ping", "hello"]);

		const failing = createFakeChannel({
			onWrite(line, send) {
				const req = JSON.parse(line) as { id: number };
				send({ id: req.id, error: { code: "EIO", message: "disk failure" } });
			},
		});
		await expect(failing.client.ping()).rejects.toBeInstanceOf(SshHelperError);
	});

	it("reassembles multi-chunk frames split across UTF-8 multibyte boundaries without corruption", async () => {
		let feed!: (chunk: Uint8Array) => void;
		let resolveExit!: (value: { exitCode: number | null; stderr: string }) => void;
		const channel: SshProcessChannel = {
			write() {},
			end() {
				resolveExit({ exitCode: 0, stderr: "" });
			},
			kill() {
				resolveExit({ exitCode: null, stderr: "" });
			},
			exited: new Promise((resolve) => {
				resolveExit = resolve;
			}),
		};
		const client = SshHelperClient.attach((cb) => {
			feed = cb;
			return channel;
		});

		const pending = client.call<{ text: string }>("fs.readFile", { path: "/utf8.txt" });
		const text = "你好世界🚀".repeat(500);
		const wire = new TextEncoder().encode(`${JSON.stringify({ id: 1, result: { text } })}\n`);
		// Feed in small odd-sized slices to force splits inside multi-byte UTF-8 sequences.
		for (let offset = 0; offset < wire.length; offset += 7) {
			feed(wire.subarray(offset, Math.min(offset + 7, wire.length)));
		}

		await expect(pending).resolves.toEqual({ text });
	});
});
