/**
 * Knowledge 文件系统实现：路径解析、扫描、原子读写。
 *
 * 纯逻辑（differ/tag-filter/upsert/cache）不做 IO；本模块是它们与磁盘之间的桥，
 * 被 kb 工具与桌面轮询器复用。所有函数接受显式 root，便于测试。
 */

import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { parseWikiPage, serializeWikiPage } from "../domain/frontmatter.js";
import { EMPTY_FAILURES, type FailuresRecord } from "../domain/processing-failures.js";
import {
	EMPTY_MANIFEST,
	EMPTY_TAGS_INDEX,
	FAILURES_FILE,
	INDEX_MAP_FILE,
	INDEXES_DIR,
	MANIFEST_FILE,
	type Manifest,
	PROCESSING_RECORDS_DIR,
	RAWS_DIR,
	type RawFile,
	TAGS_FILE,
	type TagsIndex,
	WIKI_DIR,
	type WikiFrontmatter,
} from "../domain/types.js";

// ---------- 路径 ----------

export const rawsDir = (root: string): string => join(root, RAWS_DIR);
export const wikiDir = (root: string): string => join(root, WIKI_DIR);
export const indexesDir = (root: string): string => join(root, INDEXES_DIR);
export const indexMapPath = (root: string): string => join(indexesDir(root), INDEX_MAP_FILE);
export const tagsPath = (root: string): string => join(root, TAGS_FILE);
export const manifestPath = (root: string): string => join(root, MANIFEST_FILE);
export const failuresPath = (root: string): string => join(root, FAILURES_FILE);
export const processingRecordsCwd = (root: string): string => join(root, PROCESSING_RECORDS_DIR);

// ---------- hash / id ----------

export function hashContent(content: Buffer | string): string {
	return createHash("sha256").update(content).digest("hex");
}

export function generatePageId(): string {
	return randomUUID();
}

const IO_CONCURRENCY = 16;
const MAX_RAW_HASH_CACHE_ENTRIES = 20_000;

interface CachedRawHash {
	readonly ino: number;
	readonly size: number;
	readonly mtimeMs: number;
	readonly hash: string;
}

const rawHashCache = new Map<string, CachedRawHash>();

async function mapConcurrent<T, R>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	if (items.length === 0) return [];
	const results = new Array<R>(items.length);
	let cursor = 0;
	const count = Math.min(concurrency, items.length);
	await Promise.all(
		Array.from({ length: count }, async () => {
			while (cursor < items.length) {
				const index = cursor;
				cursor += 1;
				results[index] = await worker(items[index]!, index);
			}
		}),
	);
	return results;
}

async function hashFileStreaming(filePath: string): Promise<string> {
	return new Promise<string>((resolveHash, rejectHash) => {
		const hash = createHash("sha256");
		const stream = createReadStream(filePath);
		stream.on("data", (chunk) => hash.update(chunk));
		stream.on("error", rejectHash);
		stream.on("end", () => resolveHash(hash.digest("hex")));
	});
}

async function hashRawFileCached(filePath: string): Promise<{ readonly hash: string; readonly size: number }> {
	const before = await stat(filePath);
	const cached = rawHashCache.get(filePath);
	if (cached && cached.ino === before.ino && cached.size === before.size && cached.mtimeMs === before.mtimeMs) {
		return { hash: cached.hash, size: cached.size };
	}
	const hash = await hashFileStreaming(filePath);
	const after = await stat(filePath);
	if (before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs) {
		if (rawHashCache.size >= MAX_RAW_HASH_CACHE_ENTRIES && !rawHashCache.has(filePath)) {
			const oldest = rawHashCache.keys().next().value;
			if (oldest !== undefined) rawHashCache.delete(oldest);
		}
		rawHashCache.set(filePath, { ino: after.ino, size: after.size, mtimeMs: after.mtimeMs, hash });
	}
	return { hash, size: after.size };
}

// ---------- 目录遍历 ----------

async function walkFiles(dir: string): Promise<string[]> {
	let entries: Dirent[];
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const files: string[] = [];
	const subdirs: string[] = [];
	for (const entry of entries) {
		if (entry.name.startsWith(".")) continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) subdirs.push(full);
		else if (entry.isFile()) files.push(full);
	}
	if (subdirs.length > 0) {
		const nested = await mapConcurrent(subdirs, IO_CONCURRENCY, (subdir) => walkFiles(subdir));
		for (const list of nested) files.push(...list);
	}
	return files;
}

/** 把系统路径分隔符归一为 posix 风格，用于存储相对路径。 */
const toPosix = (p: string): string => (sep === "/" ? p : p.split(sep).join(posix.sep));

// ---------- raws 扫描 ----------

/** 扫描 raws/<source>/**，对每个文件按 (ino, size, mtimeMs) 缓存并流式算内容 hash。 */
export async function scanRaws(root: string): Promise<RawFile[]> {
	const base = rawsDir(root);
	const files = await walkFiles(base);
	const result = await mapConcurrent(files, IO_CONCURRENCY, async (file): Promise<RawFile> => {
		const rel = toPosix(relative(base, file));
		const source = rel.split(posix.sep)[0] ?? "";
		const { hash, size } = await hashRawFileCached(file);
		return { source, source_path: rel, source_hash: hash, size };
	});
	result.sort((a, b) => a.source_path.localeCompare(b.source_path));
	return result;
}

// ---------- wiki 扫描 ----------

export interface ScannedWikiPage {
	frontmatter: WikiFrontmatter;
	body: string;
	/** 相对 wiki/ 的路径。 */
	path: string;
}

/** 扫描 wiki/**\/*.md，解析 + 校验 frontmatter。返回解析失败的文件清单供诊断。 */
export interface WikiScanResult {
	pages: ScannedWikiPage[];
	errors: Array<{ path: string; message: string }>;
}

export async function scanWikiPages(root: string): Promise<WikiScanResult> {
	const base = wikiDir(root);
	const files = (await walkFiles(base)).filter((f) => f.endsWith(".md")).sort();
	const pages: ScannedWikiPage[] = [];
	const errors: Array<{ path: string; message: string }> = [];
	const scanned = await mapConcurrent(files, IO_CONCURRENCY, async (file) => {
		const rel = toPosix(relative(base, file));
		try {
			const content = await readFile(file, "utf-8");
			const parsed = parseWikiPage(content);
			return { ok: true as const, page: { frontmatter: parsed.frontmatter, body: parsed.body, path: rel } };
		} catch (err) {
			return {
				ok: false as const,
				error: { path: rel, message: err instanceof Error ? err.message : String(err) },
			};
		}
	});
	for (const item of scanned) {
		if (item.ok) pages.push(item.page);
		else errors.push(item.error);
	}
	return { pages, errors };
}

/**
 * 仅对 wiki/**\/*.md 做元数据 stat 计算结构化指纹，不读文件内容、不解析 YAML。
 * 用于判断查询索引缓存是否仍然新鲜（新增/编辑/删除/移动任意页都会改变指纹）。
 */
export async function computeWikiFingerprint(root: string): Promise<string> {
	const base = wikiDir(root);
	const files = (await walkFiles(base)).filter((f) => f.endsWith(".md")).sort();
	const parts = await mapConcurrent(files, IO_CONCURRENCY, async (file) => {
		const rel = toPosix(relative(base, file));
		try {
			const s = await stat(file);
			return `${rel}:${Math.trunc(s.mtimeMs)}:${s.size}`;
		} catch {
			return `${rel}:missing`;
		}
	});
	return hashContent(parts.join("\n"));
}

// ---------- 读写 wiki 页 ----------

/** 写入一个 wiki 页（相对 wiki/ 的路径），自动建目录。 */
export async function writeWikiPage(
	root: string,
	relPath: string,
	frontmatter: WikiFrontmatter,
	body: string,
): Promise<void> {
	const full = join(wikiDir(root), relPath);
	await mkdir(dirname(full), { recursive: true });
	await writeFile(full, serializeWikiPage(frontmatter, body), "utf-8");
}

/** 物理删除一个 wiki 页。 */
export async function deleteWikiPage(root: string, relPath: string): Promise<void> {
	const full = join(wikiDir(root), relPath);
	await rm(full, { force: true });
}

/**
 * 删除 wiki/ 下所有空目录（自底向上递归），不删 wiki/ 根本身。
 * 孤儿页被物理删除后常留下空的主题目录，需一并清理。
 * @returns 删除的空目录数。
 */
export async function pruneEmptyWikiDirs(root: string): Promise<number> {
	let removed = 0;
	// 返回 dir 在清理过子空目录后是否为空（无任何条目）。
	const visit = async (dir: string): Promise<boolean> => {
		let entries: Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return false;
		}
		let remaining = 0;
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				remaining += 1;
				continue;
			}
			const full = join(dir, entry.name);
			if (await visit(full)) {
				await rmdir(full).then(
					() => {
						removed += 1;
					},
					() => {
						remaining += 1; // 删除失败则视作仍占用
					},
				);
			} else {
				remaining += 1;
			}
		}
		return remaining === 0;
	};
	await visit(wikiDir(root)); // 仅清理子目录，根目录始终保留
	return removed;
}

// ---------- manifest / tags 缓存读写 ----------

async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
	try {
		const content = await readFile(path, "utf-8");
		return JSON.parse(content) as T;
	} catch {
		return fallback;
	}
}

/**
 * 原子写：先写临时文件再 rename 覆盖（同盘 rename 原子），杜绝进程中途崩溃留下
 * 截断的缓存文件（读 JSON 会静默回退空对象 → 数据假性丢失）。
 */
async function atomicWrite(path: string, content: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${randomUUID()}.tmp`;
	await writeFile(tmp, content, "utf-8");
	await rename(tmp, path);
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
	await atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
}

export const readManifest = (root: string): Promise<Manifest> => readJsonFile(manifestPath(root), EMPTY_MANIFEST);
export const writeManifest = (root: string, manifest: Manifest): Promise<void> =>
	writeJsonFile(manifestPath(root), manifest);
export const readTagsIndex = (root: string): Promise<TagsIndex> => readJsonFile(tagsPath(root), EMPTY_TAGS_INDEX);
export const writeTagsIndex = (root: string, index: TagsIndex): Promise<void> => writeJsonFile(tagsPath(root), index);
export const readFailures = (root: string): Promise<FailuresRecord> => readJsonFile(failuresPath(root), EMPTY_FAILURES);
export const writeFailures = (root: string, failures: FailuresRecord): Promise<void> =>
	writeJsonFile(failuresPath(root), failures);

/** 写入自动生成的目录 indexes/INDEX.md（镜像 wiki 树的导航入口）。 */
export async function writeIndexMap(root: string, content: string): Promise<void> {
	await atomicWrite(indexMapPath(root), content);
}

/** 确保知识库的基本目录结构存在。 */
export async function ensureKnowledgeDirs(root: string): Promise<void> {
	await Promise.all([
		mkdir(rawsDir(root), { recursive: true }),
		mkdir(wikiDir(root), { recursive: true }),
		mkdir(indexesDir(root), { recursive: true }),
		mkdir(processingRecordsCwd(root), { recursive: true }),
	]);
}

/** 判断 raws 目录是否存在且非空（用于决定是否需要轮询）。 */
export async function rawsExists(root: string): Promise<boolean> {
	try {
		const s = await stat(rawsDir(root));
		return s.isDirectory();
	} catch {
		return false;
	}
}
