import path from "node:path";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import type { LocalAdvertisedUrl, LocalPortSourceKind } from "../../shared/local-ports.js";
import {
	extractUrlCandidates,
	normalizeAdvertisedUrlCandidate,
	PtyUrlLineBuffer,
	shouldReplaceAdvertisedUrl,
} from "./advertised-url-parsing.js";

const MAX_URLS_PER_SOURCE = 24;

export interface AdvertisedUrlSourceRegistration {
	readonly sourceId: string;
	readonly cwd: string;
	readonly sourceKind: LocalPortSourceKind;
	readonly sourceLabel?: string;
}

interface StoredUrlEntry extends LocalAdvertisedUrl {
	readonly normalizedCwd: string;
	readonly wasUnspecified: boolean;
}

interface SourceState {
	readonly sourceId: string;
	readonly cwd: string;
	readonly normalizedCwd: string;
	readonly sourceKind: LocalPortSourceKind;
	readonly sourceLabel?: string;
	readonly buffer: PtyUrlLineBuffer;
	readonly urlsByPort: Map<number, StoredUrlEntry>;
}

export function normalizeComparableLocalPath(input: string, platform: NodeJS.Platform = process.platform): string {
	const resolved = platform === "win32" ? path.win32.resolve(input) : path.posix.resolve(input);
	const normalized =
		platform === "win32" ? resolved.replace(/[\\/]+/g, "/").toLowerCase() : resolved.replace(/\/+/g, "/");
	return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

export function isPathAtOrInside(
	candidatePath: string,
	workspaceRoot: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	const candidate = normalizeComparableLocalPath(candidatePath, platform);
	const root = normalizeComparableLocalPath(workspaceRoot, platform);
	if (candidate === root) return true;
	return root === "/" ? candidate.startsWith("/") : candidate.startsWith(`${root}/`);
}

function toPublicEntry(entry: StoredUrlEntry): LocalAdvertisedUrl {
	return {
		url: entry.url,
		origin: entry.origin,
		host: entry.host,
		hostKind: entry.hostKind,
		protocol: entry.protocol,
		port: entry.port,
		cwd: entry.cwd,
		sourceId: entry.sourceId,
		sourceKind: entry.sourceKind,
		...(entry.sourceLabel ? { sourceLabel: entry.sourceLabel } : {}),
		lastSeenAt: entry.lastSeenAt,
	};
}

/**
 * 进程内终端/外部调用 PTY 输出 URL 嗅探注册表。
 * 源退出即摘除其嗅探到的 URL，保持与存活进程一致，避免残留过期地址。
 */
export class AdvertisedUrlRegistry {
	private readonly sources = new Map<string, SourceState>();
	private readonly listeners = new Set<() => void>();
	private readonly now: () => number;
	private readonly platform: NodeJS.Platform;

	constructor(options?: { readonly now?: () => number; readonly platform?: NodeJS.Platform }) {
		this.now = options?.now ?? Date.now;
		this.platform = options?.platform ?? process.platform;
	}

	registerSource(registration: AdvertisedUrlSourceRegistration): void {
		if (!registration.cwd || isSshProjectUri(registration.cwd)) return;
		this.sources.set(registration.sourceId, {
			sourceId: registration.sourceId,
			cwd: registration.cwd,
			normalizedCwd: normalizeComparableLocalPath(registration.cwd, this.platform),
			sourceKind: registration.sourceKind,
			sourceLabel: registration.sourceLabel,
			buffer: new PtyUrlLineBuffer(),
			urlsByPort: new Map(),
		});
	}

	ingest(sourceId: string, chunk: string): void {
		const source = this.sources.get(sourceId);
		if (!source || !chunk) return;
		const cleaned = source.buffer.ingest(chunk);
		if (!cleaned) return;
		if (this.applyCleanedText(source, cleaned)) this.notify();
	}

	unregisterSource(sourceId: string): void {
		const source = this.sources.get(sourceId);
		if (!source) return;
		const hadUrls = source.urlsByPort.size > 0;
		this.sources.delete(sourceId);
		if (hadUrls) this.notify();
	}

	listAll(): readonly LocalAdvertisedUrl[] {
		const merged = new Map<string, StoredUrlEntry>();
		for (const source of this.sources.values()) {
			for (const entry of source.urlsByPort.values()) {
				const key = `${entry.normalizedCwd}::${entry.port}`;
				const existing = merged.get(key);
				if (!existing || shouldReplaceAdvertisedUrl(existing, entry)) {
					merged.set(key, entry);
				}
			}
		}
		return [...merged.values()]
			.sort((left, right) => right.lastSeenAt - left.lastSeenAt || left.port - right.port)
			.map(toPublicEntry);
	}

	/** 列出归属到指定项目/Worktree 目录（含其子目录）的嗅探 URL，按端口去重。 */
	listForCwd(cwd: string): readonly LocalAdvertisedUrl[] {
		if (!cwd || isSshProjectUri(cwd)) return [];
		const byPort = new Map<number, StoredUrlEntry>();
		for (const source of this.sources.values()) {
			if (!isPathAtOrInside(source.cwd, cwd, this.platform)) continue;
			for (const entry of source.urlsByPort.values()) {
				const existing = byPort.get(entry.port);
				if (!existing || shouldReplaceAdvertisedUrl(existing, entry)) {
					byPort.set(entry.port, entry);
				}
			}
		}
		return [...byPort.values()]
			.sort((left, right) => right.lastSeenAt - left.lastSeenAt || left.port - right.port)
			.map(toPublicEntry);
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	clear(): void {
		const hadAny = this.listAll().length > 0;
		this.sources.clear();
		if (hadAny) this.notify();
	}

	private applyCleanedText(source: SourceState, cleaned: string): boolean {
		const urls = extractUrlCandidates(cleaned);
		if (urls.length === 0) return false;
		const timestamp = this.now();
		let changed = false;

		for (const raw of urls) {
			const normalized = normalizeAdvertisedUrlCandidate(raw);
			if (!normalized) continue;
			const candidate: StoredUrlEntry = {
				url: normalized.url,
				origin: normalized.origin,
				host: normalized.host,
				hostKind: normalized.hostKind,
				protocol: normalized.protocol,
				port: normalized.port,
				cwd: source.cwd,
				normalizedCwd: source.normalizedCwd,
				sourceId: source.sourceId,
				sourceKind: source.sourceKind,
				...(source.sourceLabel ? { sourceLabel: source.sourceLabel } : {}),
				lastSeenAt: timestamp,
				wasUnspecified: normalized.wasUnspecified,
			};
			const existing = source.urlsByPort.get(candidate.port);
			if (existing && !shouldReplaceAdvertisedUrl(existing, candidate)) continue;
			const meaningfulChange =
				!existing ||
				existing.url !== candidate.url ||
				existing.protocol !== candidate.protocol ||
				existing.hostKind !== candidate.hostKind;
			source.urlsByPort.delete(candidate.port);
			if (source.urlsByPort.size >= MAX_URLS_PER_SOURCE) {
				const oldestPort = source.urlsByPort.keys().next().value;
				if (oldestPort !== undefined) source.urlsByPort.delete(oldestPort);
			}
			source.urlsByPort.set(candidate.port, candidate);
			if (meaningfulChange) changed = true;
		}
		return changed;
	}

	private notify(): void {
		for (const listener of [...this.listeners]) listener();
	}
}
