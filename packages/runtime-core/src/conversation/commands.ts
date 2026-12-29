import type { Message, UserMessage } from "@vetta/ai";
import type { StoredSessionEvent } from "../kernel/contracts.js";
import {
	type ConversationDocument,
	type ConversationDocumentEntry,
	type ConversationDocumentEntryReference,
	isConversationDocumentEntryEvent,
	isPersistentCompactionEvent,
	nativeConversationEntryId,
} from "./document.js";
import type { ConversationMessageRecord } from "./message-contract.js";

export type ConversationDocumentReplayStep =
	| {
			readonly kind: "event";
			readonly event: StoredSessionEvent;
			readonly sequence: number;
			readonly reference?: ConversationDocumentEntryReference;
	  }
	| {
			readonly kind: "command";
			readonly command: ConversationDocumentCommand;
			readonly revision: number;
	  };

interface DocumentIndexCache {
	readonly entriesRef: readonly ConversationDocumentEntry[];
	readonly entriesLength: number;
	readonly activeLeafId: string | null;
	readonly byId: ReadonlyMap<string, ConversationDocumentEntry>;
	activeBranch?: readonly ConversationDocumentEntry[];
	modelMessages?: readonly Message[];
}

const documentIndexCache = new WeakMap<ConversationDocument, DocumentIndexCache>();

function getDocumentIndex(document: ConversationDocument): DocumentIndexCache {
	const cached = documentIndexCache.get(document);
	if (
		cached &&
		cached.entriesRef === document.entries &&
		cached.entriesLength === document.entries.length &&
		cached.activeLeafId === document.activeLeafId
	) {
		return cached;
	}
	const byId = new Map<string, ConversationDocumentEntry>();
	for (let index = 0; index < document.entries.length; index += 1) {
		const entry = document.entries[index];
		if (entry) byId.set(entry.id, entry);
	}
	const created: DocumentIndexCache = {
		entriesRef: document.entries,
		entriesLength: document.entries.length,
		activeLeafId: document.activeLeafId,
		byId,
	};
	documentIndexCache.set(document, created);
	return created;
}

function getActiveBranch(document: ConversationDocument): readonly ConversationDocumentEntry[] {
	const cached = getDocumentIndex(document);
	if (cached.activeBranch) return cached.activeBranch;
	const branch = selectBranchWithMap(cached.byId, document.activeLeafId);
	cached.activeBranch = branch;
	return branch;
}

export type ConversationDocumentCommand =
	| { readonly type: "active_leaf.set"; readonly entryId: string | null }
	| { readonly type: "branch.select"; readonly entryId: string }
	| { readonly type: "message.delete"; readonly entryId: string }
	| { readonly type: "user_turn.replace"; readonly entryId: string }
	| { readonly type: "message.append"; readonly record: ConversationMessageRecord }
	| {
			readonly type: "branch_summary.append";
			readonly entryId: string;
			readonly parentId: string | null;
			readonly summary: string;
			readonly details?: unknown;
			readonly fromHook?: boolean;
			readonly timestamp: string;
	  }
	| {
			readonly type: "custom.append";
			readonly entryId: string;
			readonly customType: string;
			readonly data?: unknown;
			readonly timestamp: string;
	  }
	| { readonly type: "session.name.set"; readonly name: string }
	| {
			readonly type: "entry.label.set";
			readonly entryId: string;
			readonly targetId: string;
			readonly label?: string;
			readonly timestamp: string;
	  };

export interface ConversationDocumentCommandResult {
	readonly document: ConversationDocument;
	readonly changed: boolean;
	readonly leafId: string | null;
}

export interface ConversationDocumentForkResult {
	readonly sessionId: string;
	readonly path: string;
	readonly text: string;
}

export interface ConversationDocumentStore {
	readDocument(sessionId: string): Promise<ConversationDocument>;
	execute(
		sessionId: string,
		/** `null` is reserved for append-only metadata commands that apply to the latest revision. */
		expectedRevision: number | null,
		command: ConversationDocumentCommand,
	): Promise<ConversationDocumentCommandResult>;
	fork(sessionId: string, entryId: string): Promise<ConversationDocumentForkResult>;
}

export function applyConversationDocumentCommand(
	document: ConversationDocument,
	command: ConversationDocumentCommand,
	revision = document.revision + 1,
): ConversationDocumentCommandResult {
	if (revision !== document.revision + 1) {
		throw new Error(`Conversation document revision ${revision} does not follow ${document.revision}`);
	}
	switch (command.type) {
		case "active_leaf.set":
			return setActiveLeaf(document, command.entryId, revision);
		case "branch.select":
			return setActiveLeaf(document, resolveSubtreeTip(document.entries, command.entryId), revision);
		case "message.delete":
			return deleteMessage(document, command.entryId, revision);
		case "user_turn.replace":
			return replaceLastUserTurn(document, command.entryId, revision);
		case "message.append":
			return appendMessageEntry(document, command.record, revision);
		case "branch_summary.append":
			return appendBranchSummaryEntry(document, command, revision);
		case "custom.append":
			return appendCustomEntry(document, command, revision);
		case "session.name.set":
			return changed({ ...document, revision, name: command.name.trim() });
		case "entry.label.set":
			return appendLabelEntry(document, command, revision);
	}
}

function appendMessageEntry(
	document: ConversationDocument,
	record: ConversationMessageRecord,
	revision: number,
): ConversationDocumentCommandResult {
	const entry: ConversationDocumentEntry =
		record.kind === "user"
			? {
					type: "message",
					kind: "user",
					id: record.id,
					parentId: document.activeLeafId,
					timestamp: new Date(record.timestamp).toISOString(),
					turnId: record.turnId,
					author: record.author,
					message: record.message,
					...(record.attachments?.length ? { attachments: [...record.attachments] } : {}),
				}
			: {
					type: "message",
					kind: "agent",
					id: record.id,
					parentId: document.activeLeafId,
					timestamp: new Date(record.timestamp).toISOString(),
					turnId: record.turnId,
					author: record.author,
					message: record.message,
				};
	const existing = document.entries.find((candidate) => candidate.id === record.id);
	if (existing) {
		if (sameAttributedMessage(existing, entry)) return unchanged(document);
		throw new Error(`Conversation document entry already exists: ${record.id}`);
	}
	return changed({
		...document,
		revision,
		entries: [...document.entries, entry],
		activeLeafId: record.id,
	});
}

function sameAttributedMessage(left: ConversationDocumentEntry, right: ConversationDocumentEntry): boolean {
	if (left.type !== "message" || right.type !== "message" || left.kind === undefined || right.kind === undefined) {
		return false;
	}
	return (
		left.kind === right.kind &&
		left.turnId === right.turnId &&
		JSON.stringify(left.author) === JSON.stringify(right.author) &&
		JSON.stringify(left.message) === JSON.stringify(right.message) &&
		JSON.stringify(left.kind === "user" ? left.attachments : undefined) ===
			JSON.stringify(right.kind === "user" ? right.attachments : undefined)
	);
}

export function conversationDocumentEntry(document: ConversationDocument, entryId: string): ConversationDocumentEntry {
	const entry = getDocumentIndex(document).byId.get(entryId);
	if (!entry) throw new Error(`Entry ${entryId} not found`);
	return entry;
}

export function extractConversationEntryText(entry: ConversationDocumentEntry): string {
	if (entry.type === "message") {
		if (!isRecord(entry.message) || entry.message.role !== "user") return "";
		return extractText(entry.message.content);
	}
	return entry.type === "custom_message" ? extractText(entry.content) : "";
}

export function resolveConversationUserTurnTip(document: ConversationDocument, entryId: string): string {
	const entry = conversationDocumentEntry(document, entryId);
	if (entry.type !== "message" || !isRecord(entry.message) || entry.message.role !== "user") {
		throw new Error(`Entry ${entryId} is not a user message`);
	}
	let tipId = entryId;
	for (;;) {
		const children = childrenOf(document.entries, tipId)
			.filter((candidate) => candidate.type !== "label")
			.filter((candidate) => !isNextUserTurnBoundary(document.entries, candidate))
			.sort(byTimestamp);
		if (children.length === 0) return tipId;
		tipId = children[children.length - 1]?.id ?? tipId;
	}
}

function isNextUserTurnBoundary(
	entries: readonly ConversationDocumentEntry[],
	candidate: ConversationDocumentEntry,
): boolean {
	if (candidate.type === "message" && isRecord(candidate.message) && candidate.message.role === "user") {
		return true;
	}
	// Pre-prompt context entries (attachments, resource refs, sibling projects, browser captures)
	// are appended right before the next user message and belong to that next turn, not this one.
	if (candidate.type === "custom_message") {
		return leadsDirectlyToUserMessage(entries, candidate.id);
	}
	return false;
}

function leadsDirectlyToUserMessage(
	entries: readonly ConversationDocumentEntry[],
	entryId: string,
	visited = new Set<string>(),
): boolean {
	if (visited.has(entryId)) return false;
	visited.add(entryId);
	const children = childrenOf(entries, entryId).filter((candidate) => candidate.type !== "label");
	if (children.length === 0) return false;
	return children.every((child) => {
		if (child.type === "message" && isRecord(child.message) && child.message.role === "user") {
			return true;
		}
		if (child.type === "custom_message") {
			return leadsDirectlyToUserMessage(entries, child.id, visited);
		}
		return false;
	});
}

export function selectConversationDocumentMessages(document: ConversationDocument): readonly Message[] {
	return getActiveBranch(document).flatMap((entry) => {
		if (entry.type !== "message" || !isMessage(entry.message)) return [];
		return [entry.message];
	});
}

/** 选择活动分支上提供给模型的标准消息与显式可见上下文。 */
export function selectConversationDocumentModelMessages(document: ConversationDocument): readonly Message[] {
	const cached = getDocumentIndex(document);
	if (cached.modelMessages) return cached.modelMessages;
	const branch = getActiveBranch(document);
	let compactionIndex = -1;
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index];
		if (entry?.type === "compaction" && entry.summaryMessage !== undefined) {
			compactionIndex = index;
			break;
		}
	}
	let result: readonly Message[];
	if (compactionIndex < 0) {
		result = branch.flatMap(projectModelMessages);
	} else {
		const compaction = branch[compactionIndex];
		if (compaction.type !== "compaction" || !compaction.summaryMessage) {
			result = branch.flatMap(projectModelMessages);
		} else {
			const firstKeptIndex = branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId);
			if (firstKeptIndex < 0)
				throw new Error(`Compaction first kept entry does not exist: ${compaction.firstKeptEntryId}`);
			if (firstKeptIndex > compactionIndex) {
				result = [compaction.summaryMessage, ...branch.slice(firstKeptIndex).flatMap(projectModelMessages)];
			} else {
				result = [
					compaction.summaryMessage,
					...branch.slice(firstKeptIndex, compactionIndex).flatMap(projectModelMessages),
					...branch.slice(compactionIndex + 1).flatMap(projectModelMessages),
				];
			}
		}
	}
	cached.modelMessages = result;
	return result;
}

export function selectConversationDocumentEntries(
	document: ConversationDocument,
	leafId: string | null = document.activeLeafId,
): readonly ConversationDocumentEntry[] {
	if (leafId === document.activeLeafId) return getActiveBranch(document);
	return selectBranchWithMap(getDocumentIndex(document).byId, leafId);
}

/**
 * 线性 O(N) 重放一批持久化事件与文档命令，避免逐条浅拷贝 entries 导致的 O(N²) 退化。
 * 语义与逐条调用 applyStoredEventToConversationDocument / applyConversationDocumentCommand 完全等价。
 */
export function replayConversationDocumentSteps(
	initial: ConversationDocument,
	steps: readonly ConversationDocumentReplayStep[],
): ConversationDocument {
	if (steps.length === 0) return initial;
	const entries: ConversationDocumentEntry[] = [...initial.entries];
	const byId = new Map<string, ConversationDocumentEntry>();
	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		if (entry) byId.set(entry.id, entry);
	}
	let journalVersion = initial.journalVersion;
	let revision = initial.revision;
	let activeLeafId = initial.activeLeafId;
	let name = initial.name;

	const snapshot = (): ConversationDocument => ({
		identity: initial.identity,
		journalVersion,
		revision,
		entries: [...entries],
		activeLeafId,
		...(name !== undefined ? { name } : {}),
	});

	const resetFrom = (next: ConversationDocument): void => {
		journalVersion = next.journalVersion;
		revision = next.revision;
		activeLeafId = next.activeLeafId;
		name = next.name;
		entries.length = 0;
		byId.clear();
		for (let index = 0; index < next.entries.length; index += 1) {
			const entry = next.entries[index];
			if (entry) {
				entries.push(entry);
				byId.set(entry.id, entry);
			}
		}
	};

	const isOnActiveBranch = (targetId: string): boolean => {
		let currentId: string | null = activeLeafId;
		while (currentId) {
			if (currentId === targetId) return true;
			currentId = byId.get(currentId)?.parentId ?? null;
		}
		return false;
	};

	for (const step of steps) {
		if (step.kind === "event") {
			const { event, sequence, reference } = step;
			if (event.sessionId !== initial.identity.sessionId) {
				throw new Error(
					`Conversation document ${initial.identity.sessionId} cannot apply event for ${event.sessionId}`,
				);
			}
			if (sequence !== journalVersion + 1) {
				throw new Error(`Conversation document journal sequence ${sequence} does not follow ${journalVersion}`);
			}
			if (!isConversationDocumentEntryEvent(event)) {
				journalVersion = sequence;
				continue;
			}
			const entryReference =
				reference ??
				({
					id: nativeConversationEntryId(sequence),
					parentId: activeLeafId,
					timestamp: new Date(event.timestamp).toISOString(),
				} satisfies ConversationDocumentEntryReference);
			if (byId.has(entryReference.id)) {
				throw new Error(`Conversation document entry already exists: ${entryReference.id}`);
			}
			if (entryReference.parentId && !byId.has(entryReference.parentId)) {
				throw new Error(`Conversation document parent does not exist: ${entryReference.parentId}`);
			}
			let nextEntry: ConversationDocumentEntry;
			if (isPersistentCompactionEvent(event)) {
				if (!isOnActiveBranch(event.record.firstKeptEntryId)) {
					throw new Error(
						`Compaction first kept entry is not on the active branch: ${event.record.firstKeptEntryId}`,
					);
				}
				nextEntry = {
					type: "compaction",
					...entryReference,
					summary: event.record.summary,
					summaryMessage: event.record.summaryMessage,
					firstKeptEntryId: event.record.firstKeptEntryId,
					tokensBefore: event.record.tokensBefore,
					details: event.record.details,
					fromHook: event.record.fromHook,
					reason: event.record.reason,
					...(event.turnId === undefined ? {} : { turnId: event.turnId }),
				};
				revision += 1;
			} else if (event.type === "turn.failed") {
				nextEntry = {
					type: "custom",
					...entryReference,
					customType: "turn_failed",
					data: { turnId: event.turnId, error: event.error },
				};
			} else if (event.type === "message.appended") {
				nextEntry = {
					type: "message",
					...entryReference,
					turnId: event.turnId,
					...(event.messageId ? { messageId: event.messageId } : {}),
					message: event.message,
					...(event.origin ? { origin: event.origin } : {}),
				};
				revision += 1;
			} else {
				nextEntry = {
					type: "custom_message",
					...entryReference,
					customType: event.record.type,
					content: event.record.content,
					details: event.record.metadata,
					display: event.record.display ?? false,
					modelVisible: event.record.modelVisible,
				};
				revision += 1;
			}
			journalVersion = sequence;
			entries.push(nextEntry);
			byId.set(nextEntry.id, nextEntry);
			activeLeafId = entryReference.id;
			continue;
		}

		const { command, revision: nextRevision } = step;
		if (nextRevision !== revision + 1) {
			throw new Error(`Conversation document revision ${nextRevision} does not follow ${revision}`);
		}
		switch (command.type) {
			case "session.name.set":
				revision = nextRevision;
				name = command.name.trim();
				break;
			case "active_leaf.set":
				if (command.entryId && !byId.has(command.entryId)) {
					throw new Error(`Entry ${command.entryId} not found`);
				}
				if (activeLeafId === command.entryId) {
					throw new Error(`Document operation ${nextRevision} is a persisted no-op`);
				}
				revision = nextRevision;
				activeLeafId = command.entryId;
				break;
			case "custom.append": {
				if (byId.has(command.entryId)) {
					throw new Error(`Conversation document entry already exists: ${command.entryId}`);
				}
				const entry: ConversationDocumentEntry = {
					type: "custom",
					id: command.entryId,
					parentId: activeLeafId,
					timestamp: command.timestamp,
					customType: command.customType,
					data: command.data,
				};
				revision = nextRevision;
				entries.push(entry);
				byId.set(entry.id, entry);
				activeLeafId = command.entryId;
				break;
			}
			case "branch_summary.append": {
				if (byId.has(command.entryId)) {
					throw new Error(`Conversation document entry already exists: ${command.entryId}`);
				}
				if (command.parentId && !byId.has(command.parentId)) {
					throw new Error(`Entry ${command.parentId} not found`);
				}
				const entry: ConversationDocumentEntry = {
					type: "branch_summary",
					id: command.entryId,
					parentId: command.parentId,
					timestamp: command.timestamp,
					fromId: command.parentId ?? "root",
					summary: command.summary,
					details: command.details,
					fromHook: command.fromHook,
				};
				revision = nextRevision;
				entries.push(entry);
				byId.set(entry.id, entry);
				activeLeafId = command.entryId;
				break;
			}
			case "entry.label.set": {
				if (byId.has(command.entryId)) {
					throw new Error(`Conversation document entry already exists: ${command.entryId}`);
				}
				if (!byId.has(command.targetId)) {
					throw new Error(`Entry ${command.targetId} not found`);
				}
				const entry: ConversationDocumentEntry = {
					type: "label",
					id: command.entryId,
					parentId: activeLeafId,
					timestamp: command.timestamp,
					targetId: command.targetId,
					label: command.label,
				};
				revision = nextRevision;
				entries.push(entry);
				byId.set(entry.id, entry);
				activeLeafId = command.entryId;
				break;
			}
			case "message.append": {
				const record = command.record;
				const entry: ConversationDocumentEntry =
					record.kind === "user"
						? {
								type: "message",
								kind: "user",
								id: record.id,
								parentId: activeLeafId,
								timestamp: new Date(record.timestamp).toISOString(),
								turnId: record.turnId,
								author: record.author,
								message: record.message,
								...(record.attachments?.length ? { attachments: [...record.attachments] } : {}),
							}
						: {
								type: "message",
								kind: "agent",
								id: record.id,
								parentId: activeLeafId,
								timestamp: new Date(record.timestamp).toISOString(),
								turnId: record.turnId,
								author: record.author,
								message: record.message,
							};
				const existing = byId.get(record.id);
				if (existing) {
					if (sameAttributedMessage(existing, entry)) {
						throw new Error(`Document operation ${nextRevision} is a persisted no-op`);
					}
					throw new Error(`Conversation document entry already exists: ${record.id}`);
				}
				revision = nextRevision;
				entries.push(entry);
				byId.set(entry.id, entry);
				activeLeafId = record.id;
				break;
			}
			default: {
				const result = applyConversationDocumentCommand(snapshot(), command, nextRevision);
				if (!result.changed) {
					throw new Error(`Document operation ${nextRevision} is a persisted no-op`);
				}
				resetFrom(result.document);
				break;
			}
		}
	}

	return {
		identity: initial.identity,
		journalVersion,
		revision,
		entries,
		activeLeafId,
		...(name !== undefined ? { name } : {}),
	};
}

function setActiveLeaf(
	document: ConversationDocument,
	entryId: string | null,
	revision: number,
): ConversationDocumentCommandResult {
	if (entryId && !document.entries.some((entry) => entry.id === entryId)) {
		throw new Error(`Entry ${entryId} not found`);
	}
	if (document.activeLeafId === entryId) return unchanged(document);
	return changed({ ...document, revision, activeLeafId: entryId });
}

function deleteMessage(
	document: ConversationDocument,
	entryId: string,
	revision: number,
): ConversationDocumentCommandResult {
	const entry = conversationDocumentEntry(document, entryId);
	if (entry.type !== "message") throw new Error(`Entry ${entryId} is not a message`);
	const removedIds = new Set<string>([entryId]);
	for (const candidate of document.entries) {
		if (candidate.type === "label" && candidate.targetId === entryId) removedIds.add(candidate.id);
	}
	return changed(rewriteAfterRemoval(document, removedIds, revision));
}

function replaceLastUserTurn(
	document: ConversationDocument,
	entryId: string,
	revision: number,
): ConversationDocumentCommandResult {
	const entry = conversationDocumentEntry(document, entryId);
	if (entry.type !== "message" || !isRecord(entry.message) || entry.message.role !== "user") {
		throw new Error(`Entry ${entryId} is not a user message`);
	}
	const activeBranch = getActiveBranch(document);
	let lastUser: ConversationDocumentEntry | undefined;
	for (let index = activeBranch.length - 1; index >= 0; index -= 1) {
		const candidate = activeBranch[index];
		if (
			candidate &&
			candidate.type === "message" &&
			isRecord(candidate.message) &&
			candidate.message.role === "user"
		) {
			lastUser = candidate;
			break;
		}
	}
	if (lastUser?.id !== entryId) {
		throw new Error(`Entry ${entryId} is not the last user message on the active branch`);
	}

	const childrenByParent = new Map<string, string[]>();
	for (const candidate of document.entries) {
		if (!candidate.parentId) continue;
		const children = childrenByParent.get(candidate.parentId) ?? [];
		children.push(candidate.id);
		childrenByParent.set(candidate.parentId, children);
	}
	const removedIds = new Set<string>();
	const stack = [entryId];
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current || removedIds.has(current)) continue;
		removedIds.add(current);
		stack.push(...(childrenByParent.get(current) ?? []));
	}
	for (const candidate of document.entries) {
		if (candidate.type === "label" && removedIds.has(candidate.targetId)) removedIds.add(candidate.id);
	}
	const rewritten = rewriteAfterRemoval(document, removedIds, revision);
	return changed({
		...rewritten,
		activeLeafId:
			entry.parentId && rewritten.entries.some((candidate) => candidate.id === entry.parentId)
				? entry.parentId
				: null,
	});
}

function appendCustomEntry(
	document: ConversationDocument,
	command: Extract<ConversationDocumentCommand, { readonly type: "custom.append" }>,
	revision: number,
): ConversationDocumentCommandResult {
	if (document.entries.some((entry) => entry.id === command.entryId)) {
		throw new Error(`Conversation document entry already exists: ${command.entryId}`);
	}
	return changed({
		...document,
		revision,
		entries: [
			...document.entries,
			{
				type: "custom",
				id: command.entryId,
				parentId: document.activeLeafId,
				timestamp: command.timestamp,
				customType: command.customType,
				data: command.data,
			},
		],
		activeLeafId: command.entryId,
	});
}

function appendBranchSummaryEntry(
	document: ConversationDocument,
	command: Extract<ConversationDocumentCommand, { readonly type: "branch_summary.append" }>,
	revision: number,
): ConversationDocumentCommandResult {
	if (document.entries.some((entry) => entry.id === command.entryId)) {
		throw new Error(`Conversation document entry already exists: ${command.entryId}`);
	}
	if (command.parentId && !document.entries.some((entry) => entry.id === command.parentId)) {
		throw new Error(`Entry ${command.parentId} not found`);
	}
	return changed({
		...document,
		revision,
		entries: [
			...document.entries,
			{
				type: "branch_summary",
				id: command.entryId,
				parentId: command.parentId,
				timestamp: command.timestamp,
				fromId: command.parentId ?? "root",
				summary: command.summary,
				details: command.details,
				fromHook: command.fromHook,
			},
		],
		activeLeafId: command.entryId,
	});
}

function appendLabelEntry(
	document: ConversationDocument,
	command: Extract<ConversationDocumentCommand, { readonly type: "entry.label.set" }>,
	revision: number,
): ConversationDocumentCommandResult {
	if (document.entries.some((entry) => entry.id === command.entryId)) {
		throw new Error(`Conversation document entry already exists: ${command.entryId}`);
	}
	if (!document.entries.some((entry) => entry.id === command.targetId)) {
		throw new Error(`Entry ${command.targetId} not found`);
	}
	return changed({
		...document,
		revision,
		entries: [
			...document.entries,
			{
				type: "label",
				id: command.entryId,
				parentId: document.activeLeafId,
				timestamp: command.timestamp,
				targetId: command.targetId,
				label: command.label,
			},
		],
		activeLeafId: command.entryId,
	});
}

function rewriteAfterRemoval(
	document: ConversationDocument,
	removedIds: ReadonlySet<string>,
	revision: number,
): ConversationDocument {
	const byId = new Map(document.entries.map((entry) => [entry.id, entry]));
	const resolveParent = (parentId: string | null): string | null => {
		let current = parentId;
		while (current && removedIds.has(current)) current = byId.get(current)?.parentId ?? null;
		return current;
	};
	const firstKeptReplacements = new Map<string, string>();
	for (const candidate of document.entries) {
		if (candidate.type !== "compaction" || !removedIds.has(candidate.firstKeptEntryId)) continue;
		const path = selectBranch(document.entries, candidate.id);
		const removedIndex = path.findIndex((entry) => removedIds.has(entry.id));
		const replacement = path.slice(removedIndex + 1).find((entry) => !removedIds.has(entry.id));
		firstKeptReplacements.set(candidate.id, replacement?.id ?? candidate.id);
	}
	const entries = document.entries
		.filter((entry) => !removedIds.has(entry.id))
		.map((entry): ConversationDocumentEntry => {
			const parentId = resolveParent(entry.parentId);
			let next = parentId === entry.parentId ? entry : ({ ...entry, parentId } as ConversationDocumentEntry);
			if (next.type === "branch_summary" && removedIds.has(next.fromId)) {
				next = { ...next, fromId: resolveParent(next.fromId) ?? "root" };
			}
			const firstKeptEntryId = firstKeptReplacements.get(next.id);
			if (next.type === "compaction" && firstKeptEntryId) {
				next = { ...next, firstKeptEntryId };
			}
			return next;
		});
	const activeLeafId =
		document.activeLeafId && !removedIds.has(document.activeLeafId)
			? document.activeLeafId
			: resolveParent(document.activeLeafId);
	return { ...document, revision, entries, activeLeafId };
}

function resolveSubtreeTip(entries: readonly ConversationDocumentEntry[], entryId: string): string {
	if (!entries.some((entry) => entry.id === entryId)) throw new Error(`Entry ${entryId} not found`);
	let tipId = entryId;
	for (;;) {
		const children = childrenOf(entries, tipId)
			.filter((entry) => entry.type !== "label")
			.sort(byTimestamp);
		if (children.length === 0) return tipId;
		tipId = children[children.length - 1]?.id ?? tipId;
	}
}

function selectBranch(
	entries: readonly ConversationDocumentEntry[],
	leafId: string | null,
): ConversationDocumentEntry[] {
	const byId = new Map<string, ConversationDocumentEntry>();
	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		if (entry) byId.set(entry.id, entry);
	}
	return selectBranchWithMap(byId, leafId);
}

function selectBranchWithMap(
	byId: ReadonlyMap<string, ConversationDocumentEntry>,
	leafId: string | null,
): ConversationDocumentEntry[] {
	const branch: ConversationDocumentEntry[] = [];
	let current = leafId ? byId.get(leafId) : undefined;
	while (current) {
		branch.push(current);
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}
	branch.reverse();
	return branch;
}

function childrenOf(entries: readonly ConversationDocumentEntry[], parentId: string): ConversationDocumentEntry[] {
	return entries.filter((entry) => entry.parentId === parentId);
}

function byTimestamp(left: ConversationDocumentEntry, right: ConversationDocumentEntry): number {
	return new Date(left.timestamp).getTime() - new Date(right.timestamp).getTime();
}

function extractText(value: unknown): string {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	return value
		.filter((item): item is { readonly type: "text"; readonly text: string } => {
			return isRecord(item) && item.type === "text" && typeof item.text === "string";
		})
		.map((item) => item.text)
		.join("");
}

function projectModelMessages(entry: ConversationDocumentEntry): readonly Message[] {
	if (entry.type === "message" && isMessage(entry.message)) return [entry.message];
	if (entry.type !== "custom_message" || entry.modelVisible !== true || !isUserMessageContent(entry.content)) {
		return [];
	}
	return [
		{
			role: "user",
			content: entry.content,
			timestamp: new Date(entry.timestamp).getTime(),
		} satisfies UserMessage,
	];
}

function isMessage(value: unknown): value is Message {
	if (!isRecord(value)) return false;
	return value.role === "user" || value.role === "assistant" || value.role === "toolResult";
}

function isUserMessageContent(value: unknown): value is UserMessage["content"] {
	if (typeof value === "string") return true;
	if (!Array.isArray(value)) return false;
	return value.every((item) => {
		if (!isRecord(item) || typeof item.type !== "string") return false;
		if (item.type === "text") return typeof item.text === "string";
		return item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string";
	});
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function changed(document: ConversationDocument): ConversationDocumentCommandResult {
	return { document, changed: true, leafId: document.activeLeafId };
}

function unchanged(document: ConversationDocument): ConversationDocumentCommandResult {
	return { document, changed: false, leafId: document.activeLeafId };
}
