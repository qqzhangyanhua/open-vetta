import type { Context, PromptCacheSystemPromptBlockSpan } from "./context.js";
import type { ImageContent, Message, TextContent, ThinkingContent } from "./message.js";
import type { Tool, ToolCall } from "./tool.js";
import type {
	PromptCacheChangedSegment,
	PromptCacheDefinitionChange,
	PromptCacheDiagnostics,
	PromptCachePrefixStatus,
	PromptCacheSystemPromptBlockFingerprint,
	PromptCacheToolFingerprint,
} from "./usage.js";

const HASH_VERSION = "pc1";

/**
 * Computes privacy-safe, provider-neutral prefix fingerprints.
 *
 * Provider adapters may omit timestamps, usage, details, and other local
 * bookkeeping fields. The canonical projection mirrors that contract so the
 * diagnostic answers "did the provider-facing prefix change?", not merely
 * "did an internal message object change?".
 */
export function createPromptCacheDiagnostics(context: Context): PromptCacheDiagnostics {
	const systemPrompt = context.systemPrompt ?? "";
	const stableLength = normalizeStableLength(context.systemPromptStableLength, systemPrompt.length);
	const stableSystemPrompt = systemPrompt.slice(0, stableLength);
	const volatileSystemPrompt = systemPrompt.slice(stableLength);
	// 每条消息只序列化一次并按对象身份缓存；历史、整段请求与上次请求前缀的哈希都是同一个数组序列化的前缀，
	// 复用前缀流式哈希状态即可在追加对话中只增量哈希新增消息。
	const serializedEntries = context.messages.map((message) => serializeMessageCached(message));
	const previous = findPreviousDiagnostics(context.messages);
	const messageCount = serializedEntries.length;
	const historyCount = Math.max(0, messageCount - 1);
	const previousCount = previous?.requestMessageCount;
	const prefixHashes = fingerprintMessagePrefixes(serializedEntries, [
		historyCount,
		messageCount,
		...(previousCount !== undefined && previousCount <= messageCount ? [previousCount] : []),
	]);
	const rawTools = context.tools ?? [];
	const serializedTools = rawTools.map((tool) => serializeToolCached(tool));
	const systemPromptBlocks = fingerprintSystemPromptBlocks(systemPrompt, context.promptCacheSystemPromptBlocks);
	const toolDefinitions = rawTools.map<PromptCacheToolFingerprint>((tool, index) => ({
		name: tool.name,
		hash: serializedTools[index]?.hash ?? "",
	}));

	const stableSystemPromptHash = fingerprint(stableSystemPrompt);
	const volatileSystemPromptHash = fingerprint(volatileSystemPrompt);
	const toolsHash = fingerprintSerializedArray(serializedTools.map((entry) => entry.serialized));
	const historyPrefixHash = prefixHashes.get(historyCount) as string;
	const requestMessagesHash = prefixHashes.get(messageCount) as string;
	const cachePrefixHash = fingerprint({
		stableSystemPromptHash,
		toolsHash,
		historyPrefixHash,
	});
	const comparison = compareWithPrevious({
		previous,
		stableSystemPromptHash,
		stableSystemPromptLength: stableSystemPrompt.length,
		volatileSystemPromptHash,
		volatileSystemPromptLength: volatileSystemPrompt.length,
		toolsHash,
		systemPromptBlocks,
		toolDefinitions,
		previousPrefixHash: previousCount === undefined ? undefined : prefixHashes.get(previousCount),
	});

	return {
		cachePrefixHash,
		stableSystemPromptHash,
		volatileSystemPromptHash,
		toolsHash,
		historyPrefixHash,
		requestMessagesHash,
		requestMessageCount: messageCount,
		prefixStatus: comparison.status,
		changedSegments: comparison.changedSegments,
		...(systemPromptBlocks ? { systemPromptBlocks } : {}),
		toolDefinitions,
		changedSystemPromptBlocks: comparison.changedSystemPromptBlocks,
		changedTools: comparison.changedTools,
		stableSystemPromptLength: stableSystemPrompt.length,
		volatileSystemPromptLength: volatileSystemPrompt.length,
		historyPrefixMessages: historyCount,
		toolCount: rawTools.length,
	};
}

interface PreviousComparisonInput {
	readonly previous: PromptCacheDiagnostics | undefined;
	readonly stableSystemPromptHash: string;
	readonly stableSystemPromptLength: number;
	readonly volatileSystemPromptHash: string;
	readonly volatileSystemPromptLength: number;
	readonly toolsHash: string;
	readonly systemPromptBlocks: readonly PromptCacheSystemPromptBlockFingerprint[] | undefined;
	readonly toolDefinitions: readonly PromptCacheToolFingerprint[];
	/** 本次请求前 previous.requestMessageCount 条消息的哈希；条数超出本次请求时为 undefined。 */
	readonly previousPrefixHash: string | undefined;
}

function compareWithPrevious(input: PreviousComparisonInput): {
	status: PromptCachePrefixStatus;
	changedSegments: PromptCacheChangedSegment[];
	changedSystemPromptBlocks: PromptCacheDefinitionChange[];
	changedTools: PromptCacheDefinitionChange[];
} {
	if (!input.previous) {
		return { status: "initial", changedSegments: [], changedSystemPromptBlocks: [], changedTools: [] };
	}
	const previous = input.previous;
	if (previous.requestMessagesHash === undefined || previous.requestMessageCount === undefined) {
		return { status: "unknown", changedSegments: [], changedSystemPromptBlocks: [], changedTools: [] };
	}

	const changedSegments: PromptCacheChangedSegment[] = [];
	if (
		previous.stableSystemPromptHash !== input.stableSystemPromptHash ||
		previous.stableSystemPromptLength !== input.stableSystemPromptLength
	) {
		changedSegments.push("stable-system");
	}
	if (
		previous.volatileSystemPromptHash !== input.volatileSystemPromptHash ||
		previous.volatileSystemPromptLength !== input.volatileSystemPromptLength
	) {
		changedSegments.push("volatile-system");
	}
	if (previous.toolsHash !== input.toolsHash) changedSegments.push("tools");

	const previousMessagesRemainPrefix =
		input.previousPrefixHash !== undefined && input.previousPrefixHash === previous.requestMessagesHash;
	if (!previousMessagesRemainPrefix) changedSegments.push("messages");

	const stablePrefixChanged = changedSegments.some((segment) => segment !== "volatile-system");
	return {
		status: stablePrefixChanged ? "changed" : "extended",
		changedSegments,
		changedSystemPromptBlocks:
			previous.systemPromptBlocks && input.systemPromptBlocks
				? compareNamedFingerprints(previous.systemPromptBlocks, input.systemPromptBlocks, (item) => item.id)
				: [],
		changedTools: previous.toolDefinitions
			? compareNamedFingerprints(previous.toolDefinitions, input.toolDefinitions, (item) => item.name)
			: [],
	};
}

function fingerprintSystemPromptBlocks(
	systemPrompt: string,
	spans: readonly PromptCacheSystemPromptBlockSpan[] | undefined,
): PromptCacheSystemPromptBlockFingerprint[] | undefined {
	if (!spans) return undefined;
	const ids = new Set<string>();
	let previousEnd = 0;
	const result: PromptCacheSystemPromptBlockFingerprint[] = [];
	for (const span of spans) {
		const end = span.start + span.length;
		if (
			!span.id ||
			ids.has(span.id) ||
			!Number.isInteger(span.start) ||
			!Number.isInteger(span.length) ||
			span.start < previousEnd ||
			span.length < 0 ||
			end > systemPrompt.length
		) {
			return undefined;
		}
		ids.add(span.id);
		previousEnd = end;
		result.push({
			id: span.id,
			hash: fingerprint(systemPrompt.slice(span.start, end)),
			charCount: span.length,
			cacheability: span.cacheability,
		});
	}
	return result;
}

function compareNamedFingerprints<T extends object>(
	previous: readonly T[],
	current: readonly T[],
	readId: (item: T) => string,
): PromptCacheDefinitionChange[] {
	const previousById = new Map(previous.map((item, index) => [readId(item), { item, index }]));
	const currentIds = new Set(current.map(readId));
	const changes: PromptCacheDefinitionChange[] = [];
	for (const [index, item] of current.entries()) {
		const id = readId(item);
		const prior = previousById.get(id);
		if (!prior) {
			changes.push({ id, change: "added" });
			continue;
		}
		if (stableSerialize(prior.item) !== stableSerialize(item)) {
			changes.push({ id, change: "changed" });
		} else if (prior.index !== index) {
			changes.push({ id, change: "reordered" });
		}
	}
	for (const item of previous) {
		const id = readId(item);
		if (!currentIds.has(id)) changes.push({ id, change: "removed" });
	}
	return changes;
}

function findPreviousDiagnostics(messages: readonly Message[]): PromptCacheDiagnostics | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.role === "assistant" && message.usage.promptCache) return message.usage.promptCache;
	}
	return undefined;
}

function normalizeStableLength(value: number | undefined, promptLength: number): number {
	if (value === undefined) return promptLength;
	if (!Number.isFinite(value)) return 0;
	return Math.min(promptLength, Math.max(0, Math.trunc(value)));
}

function canonicalizeMessage(message: Message): unknown {
	switch (message.role) {
		case "user":
			return { role: message.role, content: canonicalizeContent(message.content) };
		case "assistant":
			return { role: message.role, content: canonicalizeContent(message.content) };
		case "toolResult":
			return {
				role: message.role,
				toolCallId: message.toolCallId,
				toolName: message.toolName,
				content: canonicalizeContent(message.content),
				isError: message.isError,
			};
	}
}

function canonicalizeContent(
	content: string | readonly (TextContent | ThinkingContent | ImageContent | ToolCall)[],
): unknown {
	if (typeof content === "string") return content;
	return content.map((item) =>
		item.type === "image"
			? {
					type: item.type,
					mimeType: item.mimeType,
					dataLength: item.data.length,
					dataHash: fingerprintImageData(item.data),
				}
			: item,
	);
}

function canonicalizeTool(tool: Tool): unknown {
	return { name: tool.name, description: tool.description, parameters: tool.parameters };
}

function fingerprint(value: unknown): string {
	return `${HASH_VERSION}:${fnv1a(stableSerialize(value))}`;
}

function stableSerialize(value: unknown): string {
	if (value === undefined) return "undefined";
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
	if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
	const entries = Object.entries(value as Record<string, unknown>)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, entry]) => `${JSON.stringify(key)}:${stableSerialize(entry)}`);
	return `{${entries.join(",")}}`;
}

function fnv1a(value: string): string {
	return new Fnv1aStream().update(value).digest();
}

interface BlockSnapshot {
	readonly ref: unknown;
	readonly keys: readonly string[];
	readonly values: readonly unknown[];
}

interface CachedMessageSerialization {
	readonly id: number;
	readonly role: Message["role"];
	readonly contentRef: Message["content"];
	readonly blocks: readonly BlockSnapshot[] | undefined;
	readonly toolCallId: string | undefined;
	readonly toolName: string | undefined;
	readonly isError: boolean | undefined;
	readonly serialized: string;
}

interface CachedToolSerialization {
	readonly name: string;
	readonly description: string;
	readonly parameters: unknown;
	readonly serialized: string;
	readonly hash: string;
}

interface PrefixHashCacheSlot {
	readonly ids: number[];
	readonly firsts: Uint32Array;
	readonly seconds: Uint32Array;
}

const MAX_PREFIX_CACHE_SLOTS = 4;
const messageSerializationCache = new WeakMap<Message, CachedMessageSerialization>();
const toolSerializationCache = new WeakMap<Tool, CachedToolSerialization>();
const prefixHashCacheSlots: PrefixHashCacheSlot[] = [];
let nextMessageSerializationId = 1;

function captureBlockSnapshots(
	content: readonly (TextContent | ThinkingContent | ImageContent | ToolCall)[],
): BlockSnapshot[] {
	return content.map((item) => {
		const record = item as unknown as Record<string, unknown>;
		const keys = Object.keys(record);
		const values = keys.map((key) => record[key]);
		return { ref: item, keys, values };
	});
}

function matchesBlockSnapshots(
	content: readonly (TextContent | ThinkingContent | ImageContent | ToolCall)[],
	snapshots: readonly BlockSnapshot[] | undefined,
): boolean {
	if (!snapshots || content.length !== snapshots.length) return false;
	for (let index = 0; index < content.length; index++) {
		const item = content[index] as unknown as Record<string, unknown>;
		const snap: BlockSnapshot | undefined = snapshots[index];
		if (!snap || item !== snap.ref) return false;
		const keys = Object.keys(item);
		if (keys.length !== snap.keys.length) return false;
		for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
			const key = snap.keys[keyIndex];
			if (key === undefined || keys[keyIndex] !== key || item[key] !== snap.values[keyIndex]) return false;
		}
	}
	return true;
}

function serializeMessageCached(message: Message): { readonly id: number; readonly serialized: string } {
	const cached = messageSerializationCache.get(message);
	const toolCallId = message.role === "toolResult" ? message.toolCallId : undefined;
	const toolName = message.role === "toolResult" ? message.toolName : undefined;
	const isError = message.role === "toolResult" ? message.isError : undefined;
	if (
		cached &&
		cached.role === message.role &&
		cached.contentRef === message.content &&
		cached.toolCallId === toolCallId &&
		cached.toolName === toolName &&
		cached.isError === isError &&
		(typeof message.content === "string" || matchesBlockSnapshots(message.content, cached.blocks))
	) {
		return cached;
	}
	const serialized = stableSerialize(canonicalizeMessage(message));
	const entry: CachedMessageSerialization = {
		id: nextMessageSerializationId++,
		role: message.role,
		contentRef: message.content,
		blocks: typeof message.content === "string" ? undefined : captureBlockSnapshots(message.content),
		toolCallId,
		toolName,
		isError,
		serialized,
	};
	messageSerializationCache.set(message, entry);
	return entry;
}

function serializeToolCached(tool: Tool): CachedToolSerialization {
	const cached = toolSerializationCache.get(tool);
	if (
		cached &&
		cached.name === tool.name &&
		cached.description === tool.description &&
		cached.parameters === tool.parameters
	) {
		return cached;
	}
	const serialized = stableSerialize(canonicalizeTool(tool));
	const entry: CachedToolSerialization = {
		name: tool.name,
		description: tool.description,
		parameters: tool.parameters,
		serialized,
		hash: `${HASH_VERSION}:${fnv1a(serialized)}`,
	};
	toolSerializationCache.set(tool, entry);
	return entry;
}

function fingerprintSerializedArray(serializedItems: readonly string[]): string {
	const stream = new Fnv1aStream().update("[");
	for (let index = 0; index < serializedItems.length; index++) {
		if (index > 0) stream.update(",");
		stream.update(serializedItems[index] ?? "");
	}
	return `${HASH_VERSION}:${stream.update("]").digest()}`;
}

/**
 * 与 stableSerialize(items 数组前 count 项) 再 fingerprint 的结果逐位一致，
 * 通过复用历史前缀的 FNV-1a 流状态避免在长对话每轮重复扫描旧消息字节。
 */
function fingerprintMessagePrefixes(
	entries: readonly { readonly id: number; readonly serialized: string }[],
	counts: readonly number[],
): Map<number, string> {
	const wanted = new Set(counts);
	const result = new Map<number, string>();
	const total = entries.length;

	let bestSlot: PrefixHashCacheSlot | undefined;
	let bestSlotIndex = -1;
	let bestPrefixLen = 0;
	for (let slotIndex = 0; slotIndex < prefixHashCacheSlots.length; slotIndex++) {
		const slot = prefixHashCacheSlots[slotIndex];
		if (!slot) continue;
		const limit = Math.min(total, slot.ids.length);
		let matched = 0;
		while (matched < limit && slot.ids[matched] === entries[matched]?.id) {
			matched += 1;
		}
		if (matched > bestPrefixLen) {
			bestPrefixLen = matched;
			bestSlot = slot;
			bestSlotIndex = slotIndex;
		}
	}

	const firsts = new Uint32Array(total + 1);
	const seconds = new Uint32Array(total + 1);
	const ids = new Array<number>(total);
	let stream: Fnv1aStream;
	let startIndex = 0;

	if (bestSlot && bestPrefixLen > 0) {
		firsts.set(bestSlot.firsts.subarray(0, bestPrefixLen + 1));
		seconds.set(bestSlot.seconds.subarray(0, bestPrefixLen + 1));
		for (let index = 0; index < bestPrefixLen; index++) {
			ids[index] = entries[index]?.id ?? 0;
		}
		for (const count of wanted) {
			if (count <= bestPrefixLen) {
				result.set(count, `${HASH_VERSION}:${new Fnv1aStream(firsts[count], seconds[count]).update("]").digest()}`);
			}
		}
		stream = new Fnv1aStream(firsts[bestPrefixLen], seconds[bestPrefixLen]);
		startIndex = bestPrefixLen;
	} else {
		stream = new Fnv1aStream().update("[");
		firsts[0] = stream.firstState;
		seconds[0] = stream.secondState;
		if (wanted.has(0)) {
			result.set(0, `${HASH_VERSION}:${stream.clone().update("]").digest()}`);
		}
	}

	for (let index = startIndex; index < total; index++) {
		if (index > 0) stream.update(",");
		const entry = entries[index];
		if (!entry) continue;
		ids[index] = entry.id;
		stream.update(entry.serialized);
		firsts[index + 1] = stream.firstState;
		seconds[index + 1] = stream.secondState;
		if (wanted.has(index + 1)) {
			result.set(index + 1, `${HASH_VERSION}:${stream.clone().update("]").digest()}`);
		}
	}

	if (total > 0) {
		const nextSlot: PrefixHashCacheSlot = { ids, firsts, seconds };
		if (bestSlot && bestSlotIndex >= 0 && bestPrefixLen === bestSlot.ids.length) {
			prefixHashCacheSlots.splice(bestSlotIndex, 1);
		} else if (prefixHashCacheSlots.length >= MAX_PREFIX_CACHE_SLOTS) {
			prefixHashCacheSlots.shift();
		}
		prefixHashCacheSlots.push(nextSlot);
	}

	return result;
}

/** 两个种子并行的 FNV-1a，可分段喂入；分段结果与对拼接后的整串一次计算相同。 */
class Fnv1aStream {
	constructor(
		private first = 0x811c9dc5,
		private second = 0x9e3779b9,
	) {}

	get firstState(): number {
		return this.first >>> 0;
	}

	get secondState(): number {
		return this.second >>> 0;
	}

	update(value: string): this {
		let first = this.first;
		let second = this.second;
		for (let index = 0; index < value.length; index++) {
			const code = value.charCodeAt(index);
			first = Math.imul(first ^ code, 0x01000193);
			second = Math.imul(second ^ code, 0x01000193);
		}
		this.first = first;
		this.second = second;
		return this;
	}

	clone(): Fnv1aStream {
		return new Fnv1aStream(this.first, this.second);
	}

	digest(): string {
		return `${toHex32(this.first)}${toHex32(this.second)}`;
	}
}

function toHex32(hash: number): string {
	return (hash >>> 0).toString(16).padStart(8, "0");
}

const MAX_REMEMBERED_IMAGE_HASHES = 64;
const imageHashes = new Map<string, string>();

/** 图片 base64 动辄数 MB，同一张图在一轮的每次模型调用里都会出现；按内容记住它的指纹。 */
function fingerprintImageData(data: string): string {
	const known = imageHashes.get(data);
	if (known !== undefined) return known;
	const hash = fingerprint(data);
	imageHashes.set(data, hash);
	if (imageHashes.size > MAX_REMEMBERED_IMAGE_HASHES) {
		imageHashes.delete(imageHashes.keys().next().value as string);
	}
	return hash;
}
