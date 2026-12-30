import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DesktopSessionSearchEvent } from "../../shared/session-search.js";
import { parseSessionSearchRequest } from "./session-search-controller.js";
import type { SessionSearchWorkerRequest } from "./session-search-worker-protocol.js";
import { startSessionSearchWorker } from "./session-search-worker-runtime.js";

class InMemoryWorkerPort extends EventEmitter {
	readonly posted: DesktopSessionSearchEvent[] = [];

	postMessage(event: DesktopSessionSearchEvent): void {
		this.posted.push(event);
		this.emit("posted", event);
	}
}

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await rm(dir, { recursive: true, force: true });
	}
});

describe("external session full-text search", () => {
	it("accepts sourceKind=external in search requests and indexes enabled external tool transcripts", async () => {
		expect(parseSessionSearchRequest({ query: "oauth", sourceKind: "external" })).toMatchObject({
			query: "oauth",
			sourceKind: "external",
		});

		const root = await mkdtemp(join(tmpdir(), "vetta-ext-search-"));
		tempDirs.push(root);
		const sessionDir = join(root, "demo", "session-1");
		await mkdir(sessionDir, { recursive: true });
		const sidecarPath = join(sessionDir, "summary.json");
		await writeFile(
			sidecarPath,
			JSON.stringify({
				info: { id: "ext-grok-1", cwd: "/work/acme-api" },
				chat_format_version: 1,
				generated_title: "Investigate webhook retries",
				git_root_dir: "/work/acme-api",
				last_active_at: new Date().toISOString(),
			}),
		);
		await writeFile(
			join(sessionDir, "chat_history.jsonl"),
			`${JSON.stringify({
				type: "user",
				prompt_index: 0,
				content: [{ type: "text", text: "<user_query>\nCheck signature mismatch on inbound hook\n</user_query>" }],
			})}\n`,
		);

		const port = new InMemoryWorkerPort();
		startSessionSearchWorker(port as unknown as Parameters<typeof startSessionSearchWorker>[0]);

		const runQuery = (requestId: string, query: string, externalRoots: Array<{ tool: "grok"; path: string }>) =>
			new Promise<DesktopSessionSearchEvent[]>((resolve) => {
				const collected: DesktopSessionSearchEvent[] = [];
				const onPosted = (event: DesktopSessionSearchEvent) => {
					if (event.requestId !== requestId) return;
					collected.push(event);
					if (event.done) {
						port.removeListener("posted", onPosted);
						resolve(collected);
					}
				};
				port.on("posted", onPosted);
				const msg: SessionSearchWorkerRequest = {
					type: "start",
					requestId,
					request: { query, sourceKind: "external" },
					sources: externalRoots.length > 0 ? [{ cwd: root, kind: "external", sessionDir: root }] : [],
					roots: [],
					externalRoots,
				};
				port.emit("message", msg);
			});

		// Matches by message body when the external tool root is enabled
		const bodyEvents = await runQuery("req-body", "signature mismatch", [{ tool: "grok", path: root }]);
		const bodyResults = bodyEvents.flatMap((event) => event.results ?? []);
		expect(bodyResults).toHaveLength(1);
		expect(bodyResults[0]).toMatchObject({
			sourceKind: "external",
			session: {
				id: "ext-grok-1",
				path: sidecarPath,
				origin: { tool: "grok", path: sidecarPath },
			},
			match: {
				field: "userMessage",
				snippet: expect.stringContaining("signature mismatch"),
			},
		});

		// Disabling external roots invalidates the worker catalog cache immediately
		const disabledEvents = await runQuery("req-disabled", "signature mismatch", []);
		expect(disabledEvents.flatMap((event) => event.results ?? [])).toEqual([]);
	});
});
