import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffHistory, EXTERNAL_INVOCATION_CUSTOM_TYPE } from "@vetta/runtime-core/conversation";
import type { MessageAppendedEvent, TurnCompletedEvent, TurnStartedEvent } from "@vetta/runtime-core/kernel";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ConversationOwnershipConflictError,
	FileConversationOwnershipManager,
	FileConversationRepository,
	FileConversationRuntimeSessionCatalog,
	FileConversationRuntimeSessionFileHistoryReader,
	publishConversationSeed,
} from "../../src/conversation/index.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
	await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("Greenfield runtime session services", () => {
	it("keeps sidebar ordering based on message activity when a session file is touched while opening", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "older", createdAt: 10, cwd });
		await repository.append("older", 0, [
			started("older", 100),
			userMessage("older", "older question", 110),
			assistantMessage("older", "older answer", 120),
			completed("older", 130),
		]);
		await repository.create({ sessionId: "newer", createdAt: 20, cwd });
		await repository.append("newer", 0, [
			started("newer", 200),
			userMessage("newer", "newer question", 210),
			assistantMessage("newer", "newer answer", 220),
			completed("newer", 230),
		]);
		const olderPath = repository.resolveConversationPath("older");
		await repository.close();

		// Import/resume may rewrite or touch the file without adding a new message. That
		// storage detail must not make a merely opened conversation look newly active.
		const touchedAt = new Date("2030-01-01T00:00:00.000Z");
		await utimes(olderPath, touchedAt, touchedAt);

		const catalog = new FileConversationRuntimeSessionCatalog();
		const sessions = await catalog.listSessions(cwd, rootDir);

		expect(sessions.map(({ id, modifiedAt }) => ({ id, modifiedAt }))).toEqual([
			{ id: "newer", modifiedAt: 220 },
			{ id: "older", modifiedAt: 120 },
		]);
	});

	it("projects importedFrom from an external continue-from seed without treating it as origin", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const importedFrom = {
			tool: "grok",
			path: "/tmp/grok/sessions/demo/a/summary.json",
			importedAt: 1_779_000_000_000,
		};
		await publishConversationSeed({
			targetRootDir: rootDir,
			targetSessionId: "imported",
			createdAt: 10,
			cwd,
			name: "Continued from Grok",
			activeLeafId: "ready",
			entries: [
				{
					type: "compaction",
					id: "briefing",
					parentId: null,
					timestamp: "2026-09-18T00:00:00.000Z",
					summary: "Continue the login fix.",
					firstKeptEntryId: "ready",
					tokensBefore: 0,
					reason: "manual",
				},
				{
					type: "custom",
					id: "ready",
					parentId: "briefing",
					timestamp: "2026-09-18T00:00:00.000Z",
					customType: "external_import_source",
					data: importedFrom,
				},
			],
		});

		const catalog = new FileConversationRuntimeSessionCatalog();
		const [session] = await catalog.listSessions(cwd, rootDir);
		expect(session).toMatchObject({
			id: "imported",
			cwd,
			name: "Continued from Grok",
			importedFrom,
		});
		expect(session?.origin).toBeUndefined();
	});

	it("reports the header creation time, unaffected by later replies or file rewrites", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "created-early", createdAt: 10, cwd });
		await repository.append("created-early", 0, [
			started("created-early", 500),
			userMessage("created-early", "late reply", 510),
			completed("created-early", 520),
		]);
		const sessionPath = repository.resolveConversationPath("created-early");
		await repository.close();
		const touchedAt = new Date("2030-01-01T00:00:00.000Z");
		await utimes(sessionPath, touchedAt, touchedAt);

		const [session] = await new FileConversationRuntimeSessionCatalog().listSessions(cwd, rootDir);

		expect(session).toMatchObject({ id: "created-early", createdAt: 10, modifiedAt: 510 });
	});

	it("falls back to file modification time when a session has no conversation messages", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "empty", createdAt: 10, cwd });
		const sessionPath = repository.resolveConversationPath("empty");
		await repository.close();
		const touchedAt = new Date("2026-08-27T12:00:00.000Z");
		await utimes(sessionPath, touchedAt, touchedAt);

		const catalog = new FileConversationRuntimeSessionCatalog();
		const [session] = await catalog.listSessions(cwd, rootDir);

		expect(session?.modifiedAt).toBe(touchedAt.getTime());
	});

	it("reuses a parsed session summary until the file changes, then re-reads it", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "cached", createdAt: 10, cwd });
		await repository.append("cached", 0, [started("cached", 100), userMessage("cached", "alpha question", 110)]);
		const sessionPath = repository.resolveConversationPath("cached");
		await repository.close();
		// 固定到整秒，后面才能把修改时间原样还原（文件系统的亚毫秒精度经 utimes 会丢失）。
		const pinned = new Date("2030-01-01T00:00:00.000Z");
		await utimes(sessionPath, pinned, pinned);
		const catalog = new FileConversationRuntimeSessionCatalog();
		expect((await catalog.listSessions(cwd, rootDir))[0]?.firstMessage).toBe("alpha question");

		// 同样大小、同样修改时间的改写：摘要直接复用缓存，不重新解析文件。
		const original = await readFile(sessionPath, "utf8");
		await writeFile(sessionPath, original.replace("alpha question", "bravo question"));
		await utimes(sessionPath, pinned, pinned);
		expect((await catalog.listSessions(cwd, rootDir))[0]?.firstMessage).toBe("alpha question");

		// 内容变长（大小变化）：缓存失效，读到最新内容。
		await writeFile(sessionPath, original.replace("alpha question", "charlie question"));
		await utimes(sessionPath, pinned, pinned);
		expect((await catalog.listSessions(cwd, rootDir))[0]?.firstMessage).toBe("charlie question");
	});

	it("lists, reads, renames and deletes conversation artifacts without exposing storage details", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "greenfield/session";
		await repository.create({ sessionId, createdAt: 100, agentId: "reviewer" });
		await repository.append(sessionId, 0, [
			started(sessionId),
			userMessage(sessionId, "hello"),
			assistantMessage(sessionId, "world"),
			completed(sessionId),
		]);
		const stored = await repository.load(sessionId);
		await repository.saveSnapshot(sessionId, {
			sessionId,
			version: stored.version,
			messages: stored.messages,
			createdAt: 200,
		});
		const sessionPath = repository.resolveConversationPath(sessionId);
		const snapshotPath = sessionPath.replace(/\.conversation\.jsonl$/, ".snapshot.json");
		await repository.close();
		await writeFile(join(rootDir, "corrupt.conversation.jsonl"), "not-json\n", "utf8");

		const catalog = new FileConversationRuntimeSessionCatalog({
			roots: [{ cwd, sessionDir: rootDir }],
			artifactCleaner: {
				deleteSessionArtifacts: vi.fn(async (deletedSessionId) => {
					expect(deletedSessionId).toBe(sessionId);
				}),
			},
		});
		const reader = new FileConversationRuntimeSessionFileHistoryReader();

		expect(await catalog.listProjects()).toEqual([{ cwd, sessionCount: 1 }]);
		expect(await catalog.listSessions(cwd, rootDir)).toEqual([
			expect.objectContaining({
				id: sessionId,
				path: sessionPath,
				agentId: "reviewer",
				cwd,
				firstMessage: "hello",
				lastMessagePreview: "world",
			}),
		]);
		expect(await catalog.ownsSession(sessionPath)).toBe(true);
		expect(await reader.canRead(sessionPath)).toBe(true);
		expect((await reader.read(sessionPath)).history).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					type: "message",
					message: expect.objectContaining({ role: "user", content: "hello" }),
				}),
			]),
		);

		await catalog.renameSession(sessionPath, "renamed");
		expect((await catalog.listSessions(cwd, rootDir))[0]?.name).toBe("renamed");

		await catalog.deleteSessionArtifacts(sessionPath);
		expect(existsSync(sessionPath)).toBe(false);
		expect(existsSync(`${sessionPath}.lock`)).toBe(false);
		expect(existsSync(`${sessionPath}.owner.lock`)).toBe(false);
		expect(existsSync(snapshotPath)).toBe(false);
	});

	it("reads only appended records of a watched session and keeps unchanged history entries", async () => {
		const rootDir = await createTemporaryRoot();
		const sessionId = "watched";
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId, createdAt: 10 });
		const first = await repository.append(sessionId, 0, [
			started(sessionId, 100),
			userMessage(sessionId, "first question", 110),
			assistantMessage(sessionId, "first answer", 120),
			completed(sessionId, 130),
		]);
		const sessionPath = repository.resolveConversationPath(sessionId);
		const firstText = await readFile(sessionPath, "utf8");
		await repository.append(sessionId, first.version, [
			{ ...started(sessionId, 200), turnId: "turn-2" },
			{ ...userMessage(sessionId, "second question", 210), turnId: "turn-2" },
			{ ...assistantMessage(sessionId, "second answer", 220), turnId: "turn-2" },
			{ ...completed(sessionId, 230), turnId: "turn-2" },
		]);
		await repository.close();
		const fullText = await readFile(sessionPath, "utf8");
		const expected = (await new FileConversationRuntimeSessionFileHistoryReader().read(sessionPath)).history;
		const appended = fullText.slice(firstText.length);
		const cut = Math.floor(appended.indexOf("\n") / 2);

		await writeFile(sessionPath, firstText, "utf8");
		const reader = new FileConversationRuntimeSessionFileHistoryReader();
		const initial = (await reader.read(sessionPath)).history;
		expect((await reader.read(sessionPath)).history).toBe(initial);

		// A writer caught mid-record: the half line is not parsed yet.
		await appendFile(sessionPath, appended.slice(0, cut), "utf8");
		expect((await reader.read(sessionPath)).history).toBe(initial);

		await appendFile(sessionPath, appended.slice(cut), "utf8");
		const grown = (await reader.read(sessionPath)).history;
		expect(grown).toEqual(expected);
		// Entries already read are the same objects, so a viewer only pushes what was appended.
		expect(diffHistory(initial, grown)).toEqual({ start: initial.length, entries: expected.slice(initial.length) });

		// Any rewrite other than an append falls back to a whole read.
		await writeFile(sessionPath, firstText, "utf8");
		expect((await reader.read(sessionPath)).history).toEqual(initial);
	});

	it("reads without blocking the event loop and shares concurrent reads of one session", async () => {
		const rootDir = await createTemporaryRoot();
		const sessionId = "concurrent";
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId, createdAt: 10 });
		const first = await repository.append(sessionId, 0, [
			started(sessionId, 100),
			userMessage(sessionId, "question", 110),
			completed(sessionId, 130),
		]);
		const sessionPath = repository.resolveConversationPath(sessionId);
		const reader = new FileConversationRuntimeSessionFileHistoryReader();

		// 同步读盘会在 read() 返回前就读完，排在它之后的 setImmediate 来不及执行。
		const yielded = (read: () => Promise<unknown>) =>
			new Promise<boolean>((resolve) => {
				let ticked = false;
				setImmediate(() => {
					ticked = true;
				});
				void read().then(() => resolve(ticked));
			});
		expect(await yielded(() => reader.read(sessionPath))).toBe(true);
		await repository.append(sessionId, first.version, [
			{ ...started(sessionId, 200), turnId: "turn-2" },
			{ ...userMessage(sessionId, "follow up", 210), turnId: "turn-2" },
		]);
		await repository.close();

		const [left, right] = await Promise.all([reader.read(sessionPath), reader.read(sessionPath)]);
		expect(left.history).toBe(right.history);
		expect(left.history).toHaveLength(2);
		expect(await yielded(() => reader.read(sessionPath))).toBe(true);
	});

	it("keeps the session file when auxiliary artifact cleanup fails so deletion can be retried", async () => {
		const rootDir = await createTemporaryRoot();
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "retryable-cleanup";
		await repository.create({ sessionId, createdAt: 100 });
		const sessionPath = repository.resolveConversationPath(sessionId);
		await repository.close();
		const catalog = new FileConversationRuntimeSessionCatalog({
			artifactCleaner: {
				deleteSessionArtifacts: async () => {
					throw new Error("artifact cleanup failed");
				},
			},
		});

		await expect(catalog.deleteSessionArtifacts(sessionPath)).rejects.toThrow("artifact cleanup failed");
		expect(existsSync(sessionPath)).toBe(true);
	});

	it("moves a session to another working directory in place, keeping its path, records and name", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "project");
		const worktree = join(rootDir, "worktrees", "feature");
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "moving-session";
		await repository.create({ sessionId, createdAt: 100, cwd });
		await repository.append(sessionId, 0, [
			started(sessionId),
			userMessage(sessionId, "hello"),
			assistantMessage(sessionId, "world"),
			completed(sessionId),
		]);
		const sessionPath = repository.resolveConversationPath(sessionId);
		await repository.close();
		const catalog = new FileConversationRuntimeSessionCatalog({ roots: [{ cwd, sessionDir: rootDir }] });
		await catalog.renameSession(sessionPath, "named");
		const before = (await readFile(sessionPath, "utf8")).split("\n").slice(1).join("\n");

		await catalog.relocateSession(sessionPath, worktree);

		expect(await catalog.listSessions(cwd, rootDir)).toEqual([
			expect.objectContaining({
				id: sessionId,
				path: sessionPath,
				cwd: worktree,
				name: "named",
				firstMessage: "hello",
			}),
		]);
		// Only the header changed: every record after it is byte for byte the same.
		expect((await readFile(sessionPath, "utf8")).split("\n").slice(1).join("\n")).toBe(before);
		const reopened = new FileConversationRepository({ rootDir });
		expect((await reopened.load(sessionId)).messages).toHaveLength(2);
		await reopened.append(sessionId, (await reopened.load(sessionId)).version, [started(sessionId, 5)]);
		await reopened.close();
		expect(existsSync(`${sessionPath}.lock`)).toBe(false);
	});

	it("rejects lifecycle writes while another process-lifetime owner holds the conversation", async () => {
		const rootDir = await createTemporaryRoot();
		const repository = new FileConversationRepository({ rootDir });
		const sessionId = "owned-session";
		await repository.create({ sessionId, createdAt: 100 });
		const sessionPath = repository.resolveConversationPath(sessionId);
		await repository.close();

		const ownershipManager = new FileConversationOwnershipManager();
		const owner = await ownershipManager.acquire(sessionPath);
		const catalog = new FileConversationRuntimeSessionCatalog({ ownershipManager });
		try {
			await expect(catalog.renameSession(sessionPath, "blocked")).rejects.toBeInstanceOf(
				ConversationOwnershipConflictError,
			);
			await expect(catalog.deleteSessionArtifacts(sessionPath)).rejects.toBeInstanceOf(
				ConversationOwnershipConflictError,
			);
			await expect(catalog.relocateSession(sessionPath, "/elsewhere")).rejects.toBeInstanceOf(
				ConversationOwnershipConflictError,
			);
			expect(existsSync(sessionPath)).toBe(true);
		} finally {
			await owner.release();
		}

		await catalog.deleteSessionArtifacts(sessionPath);
		expect(existsSync(sessionPath)).toBe(false);
	});

	it("derives firstMessage and activity time from external invocation prompts when no Vetta messages exist", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "ext-prompted", createdAt: 10, cwd });
		await repository.execute("ext-prompted", null, {
			type: "custom.append",
			entryId: "ext-1",
			customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
			timestamp: "2026-09-24T06:00:05.000Z",
			data: {
				invocationId: "inv-1",
				agentId: "claude-code",
				agentLabel: "Claude Code",
				prompt: "帮我排查登录超时的问题",
				status: "running",
				exitCode: null,
				failureReason: null,
				discardedBytes: 0,
			},
		});
		const sessionPath = repository.resolveConversationPath("ext-prompted");
		await repository.close();
		const touchedAt = new Date("2030-01-01T00:00:00.000Z");
		await utimes(sessionPath, touchedAt, touchedAt);

		const catalog = new FileConversationRuntimeSessionCatalog();
		const [session] = await catalog.listSessions(cwd, rootDir);

		expect(session).toMatchObject({
			id: "ext-prompted",
			firstMessage: "帮我排查登录超时的问题",
			lastMessagePreview: "帮我排查登录超时的问题",
			modifiedAt: Date.parse("2026-09-24T06:00:05.000Z"),
		});
	});

	it("falls back to external agent label (or agentId) when an external terminal session has an empty prompt", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "ext-labeled", createdAt: 10, cwd });
		await repository.execute("ext-labeled", null, {
			type: "custom.append",
			entryId: "ext-1",
			customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
			timestamp: "2026-09-24T06:01:00.000Z",
			data: {
				invocationId: "inv-1",
				agentId: "claude-code",
				agentLabel: "Claude Code",
				prompt: "",
				status: "running",
				exitCode: null,
				failureReason: null,
				discardedBytes: 0,
			},
		});
		await repository.create({ sessionId: "ext-legacy", createdAt: 20, cwd });
		await repository.execute("ext-legacy", null, {
			type: "custom.append",
			entryId: "ext-2",
			customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
			timestamp: "2026-09-24T06:02:00.000Z",
			data: {
				invocationId: "inv-2",
				agentId: "codex",
				prompt: "",
				status: "running",
				exitCode: null,
				failureReason: null,
				discardedBytes: 0,
			},
		});
		await repository.close();

		const catalog = new FileConversationRuntimeSessionCatalog();
		const sessions = await catalog.listSessions(cwd, rootDir);
		const byId = new Map(sessions.map((item) => [item.id, item]));

		expect(byId.get("ext-labeled")?.firstMessage).toBe("Claude Code");
		expect(byId.get("ext-legacy")?.firstMessage).toBe("codex");
	});

	it("prefers a Vetta user message over external invocation fallback when both exist", async () => {
		const rootDir = await createTemporaryRoot();
		const cwd = join(rootDir, "workspace");
		const repository = new FileConversationRepository({ rootDir });
		await repository.create({ sessionId: "ext-then-user", createdAt: 10, cwd });
		await repository.execute("ext-then-user", null, {
			type: "custom.append",
			entryId: "ext-1",
			customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
			timestamp: "2026-09-24T06:00:01.000Z",
			data: {
				invocationId: "inv-1",
				agentId: "claude-code",
				agentLabel: "Claude Code",
				prompt: "",
				status: "running",
				exitCode: null,
				failureReason: null,
				discardedBytes: 0,
			},
		});
		await repository.append("ext-then-user", 0, [
			started("ext-then-user", 200),
			userMessage("ext-then-user", "再帮我总结一下改动", 210),
			completed("ext-then-user", 220),
		]);
		await repository.close();

		const [session] = await new FileConversationRuntimeSessionCatalog().listSessions(cwd, rootDir);
		expect(session?.firstMessage).toBe("再帮我总结一下改动");
	});
});

async function createTemporaryRoot(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "vetta-runtime-session-services-"));
	temporaryRoots.push(root);
	return root;
}

function started(sessionId: string, timestamp = 1): TurnStartedEvent {
	return {
		type: "turn.started",
		sessionId,
		turnId: "turn-1",
		snapshotId: "snapshot-1",
		timestamp,
	};
}

function userMessage(sessionId: string, text: string, timestamp = 2): MessageAppendedEvent {
	return {
		type: "message.appended",
		sessionId,
		turnId: "turn-1",
		message: { role: "user", content: text, timestamp },
		timestamp,
	};
}

function assistantMessage(sessionId: string, text: string, timestamp = 3): MessageAppendedEvent {
	return {
		type: "message.appended",
		sessionId,
		turnId: "turn-1",
		message: {
			role: "assistant",
			content: [{ type: "text", text }],
			api: "openai-responses",
			provider: "openai",
			model: "test-model",
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp,
		},
		timestamp,
	};
}

function completed(sessionId: string, timestamp = 4): TurnCompletedEvent {
	return {
		type: "turn.completed",
		sessionId,
		turnId: "turn-1",
		stopReason: "stop",
		timestamp,
	};
}
