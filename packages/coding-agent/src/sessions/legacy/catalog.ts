import type { ProjectInfo, RuntimeSessionCatalog, SessionHistoryInfo } from "@vetta/runtime-core";
import { EXTERNAL_INVOCATION_CUSTOM_TYPE, parseExternalInvocationRecord } from "@vetta/runtime-core/conversation";
import type { CodingAgentSessionEntry } from "../contracts/session-entry.js";
import { parseCodingAgentLegacySessionDocument } from "./document.js";
import { isLegacySessionHeader } from "./header-reader.js";
import type { LegacySessionFileHost } from "./host-contracts.js";

/** 旧 Coding Agent JSONL 的发现、命名与删除适配；不创建 AgentSession。 */
export class LegacyRuntimeSessionCatalog implements RuntimeSessionCatalog {
	constructor(private readonly host: LegacySessionFileHost) {}

	async ownsSession(sessionPath: string): Promise<boolean> {
		try {
			return isLegacySessionHeader(await this.host.readFirstLine(sessionPath));
		} catch {
			return false;
		}
	}

	async listProjects(): Promise<ProjectInfo[]> {
		const sessions = await this.listAllLegacySessions();
		const byCwd = new Map<string, number>();
		for (const session of sessions) {
			const cwd = session.cwd || this.host.defaultCwd;
			byCwd.set(cwd, (byCwd.get(cwd) ?? 0) + 1);
		}
		return Array.from(byCwd, ([cwd, sessionCount]) => ({ cwd, sessionCount })).sort((left, right) =>
			left.cwd.localeCompare(right.cwd),
		);
	}

	async listSessions(cwd: string, sessionDir?: string): Promise<SessionHistoryInfo[]> {
		return this.listLegacySessionsFromDirectory(sessionDir ?? this.resolveLegacySessionDirectory(cwd));
	}

	async renameSession(sessionPath: string, name: string): Promise<void> {
		const leaseResult = this.host.acquireLease(sessionPath);
		if (leaseResult.kind === "locked") {
			throw new Error(
				`Session file is in use by another process (pid ${leaseResult.holder.pid}@${leaseResult.holder.hostname}). ` +
					`Lock file: ${leaseResult.lockPath}`,
			);
		}
		try {
			const document = parseCodingAgentLegacySessionDocument(this.host.readText(sessionPath));
			const ids = new Set(document.entries.map(({ id }) => id));
			await this.host.appendText(
				sessionPath,
				`${JSON.stringify({
					type: "session_info",
					id: this.createEntryId(ids),
					parentId: document.activeLeafId,
					timestamp: new Date().toISOString(),
					name: name.trim(),
				})}\n`,
			);
		} finally {
			leaseResult.lease.release();
		}
	}

	async deleteSessionArtifacts(sessionPath: string): Promise<void> {
		await this.host.remove(sessionPath);
		await this.host.remove(`${sessionPath}.lock`);
	}

	private resolveLegacySessionDirectory(cwd: string): string {
		const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
		return this.host.join(this.host.sessionsDirectory, safePath);
	}

	private async listAllLegacySessions(): Promise<SessionHistoryInfo[]> {
		if (!this.host.exists(this.host.sessionsDirectory)) return [];
		try {
			const entries = await this.host.readDirectory(this.host.sessionsDirectory);
			const lists = await Promise.all(
				entries
					.filter((entry) => entry.kind === "directory")
					.map((entry) =>
						this.listLegacySessionsFromDirectory(this.host.join(this.host.sessionsDirectory, entry.name)),
					),
			);
			return lists.flat().sort((left, right) => right.modifiedAt - left.modifiedAt);
		} catch {
			return [];
		}
	}

	private async listLegacySessionsFromDirectory(directory: string): Promise<SessionHistoryInfo[]> {
		if (!this.host.exists(directory)) return [];
		try {
			const entries = await this.host.readDirectory(directory);
			const sessions = await Promise.all(
				entries
					.filter((entry) => entry.kind === "file" && entry.name.endsWith(".jsonl"))
					.map((entry) => this.buildLegacySessionHistoryInfo(this.host.join(directory, entry.name))),
			);
			return sessions
				.filter((session): session is SessionHistoryInfo => session !== undefined)
				.sort((left, right) => right.modifiedAt - left.modifiedAt);
		} catch {
			return [];
		}
	}

	private async buildLegacySessionHistoryInfo(sessionPath: string): Promise<SessionHistoryInfo | undefined> {
		try {
			if (!(await this.ownsSession(sessionPath))) return undefined;
			const document = parseCodingAgentLegacySessionDocument(this.host.readText(sessionPath));
			const modifiedAt = await this.host.statModifiedAt(sessionPath);
			const messages = document.entries.flatMap((entry) => readConversationMessage(entry));
			const textMessages = messages.filter(({ text }) => text.length > 0);
			const externalInvocations = readExternalInvocations(document.entries);
			const firstMessage =
				textMessages.find(({ role }) => role === "user")?.text ??
				externalInvocations.firstPrompt ??
				externalInvocations.fallbackLabel ??
				"(no messages)";
			const lastMessage = textMessages.at(-1);
			const createdAt = readTimestamp(document.header.timestamp);
			return {
				id: document.header.id,
				path: sessionPath,
				cwd: document.header.cwd,
				name: readSessionName(document.entries),
				firstMessage,
				modifiedAt: readLastActivityTime(messages, externalInvocations.lastTimestamp) ?? createdAt ?? modifiedAt,
				...(createdAt === undefined ? {} : { createdAt }),
				lastMessagePreview:
					lastMessage?.text.trim().slice(0, 120) ?? externalInvocations.lastPrompt?.slice(0, 120) ?? "",
				parentSessionPath: document.header.parentSession,
				parentEntryId: document.header.parentEntryId,
			};
		} catch {
			return undefined;
		}
	}

	private createEntryId(existingIds: ReadonlySet<string>): string {
		for (let attempt = 0; attempt < 100; attempt += 1) {
			const id = this.host.createRandomId().slice(0, 8);
			if (!existingIds.has(id)) return id;
		}
		return this.host.createRandomId();
	}
}

interface LegacyConversationMessage {
	readonly role: "user" | "assistant";
	readonly text: string;
	readonly timestamp?: number;
}

function readConversationMessage(entry: CodingAgentSessionEntry): readonly LegacyConversationMessage[] {
	if (entry.type !== "message") return [];
	const role = Reflect.get(entry.message, "role");
	if (role !== "user" && role !== "assistant") return [];
	const content = Reflect.get(entry.message, "content");
	const text = extractTextContent(content);
	const messageTimestamp = Reflect.get(entry.message, "timestamp");
	return [
		{
			role,
			text,
			timestamp: typeof messageTimestamp === "number" ? messageTimestamp : readTimestamp(entry.timestamp),
		},
	];
}

function extractTextContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.flatMap((block) => {
			if (typeof block !== "object" || block === null || Reflect.get(block, "type") !== "text") return [];
			const text = Reflect.get(block, "text");
			return typeof text === "string" ? [text] : [];
		})
		.join(" ");
}

function readSessionName(entries: readonly CodingAgentSessionEntry[]): string | undefined {
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];
		if (entry?.type === "session_info" && entry.name) return entry.name.trim();
	}
	return undefined;
}

function readExternalInvocations(entries: readonly CodingAgentSessionEntry[]): {
	readonly firstPrompt?: string;
	readonly lastPrompt?: string;
	readonly fallbackLabel?: string;
	readonly lastTimestamp?: number;
} {
	let firstPrompt: string | undefined;
	let lastPrompt: string | undefined;
	let fallbackLabel: string | undefined;
	let lastTimestamp: number | undefined;
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== EXTERNAL_INVOCATION_CUSTOM_TYPE) continue;
		const record = parseExternalInvocationRecord(entry.data);
		if (!record) continue;
		const prompt = record.prompt.replace(/\s+/g, " ").trim();
		if (prompt) {
			if (!firstPrompt) firstPrompt = prompt;
			lastPrompt = prompt;
		}
		if (!fallbackLabel) {
			const label = (record.agentLabel ?? record.agentId).replace(/\s+/g, " ").trim();
			if (label) fallbackLabel = label;
		}
		const timestamp = readTimestamp(entry.timestamp);
		if (timestamp !== undefined && timestamp > 0) {
			lastTimestamp = Math.max(lastTimestamp ?? 0, timestamp);
		}
	}
	return { firstPrompt, lastPrompt, fallbackLabel, lastTimestamp };
}

function readLastActivityTime(
	messages: readonly LegacyConversationMessage[],
	externalLastTimestamp?: number,
): number | undefined {
	let lastActivityTime = externalLastTimestamp;
	for (const message of messages) {
		if (message.timestamp === undefined) continue;
		lastActivityTime = Math.max(lastActivityTime ?? 0, message.timestamp);
	}
	return lastActivityTime && lastActivityTime > 0 ? lastActivityTime : undefined;
}

function readTimestamp(value: string): number | undefined {
	const timestamp = new Date(value).getTime();
	return Number.isFinite(timestamp) ? timestamp : undefined;
}
