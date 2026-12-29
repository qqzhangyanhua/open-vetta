/**
 * Compact Layer-3 file-result cache for package-boundary checks.
 *
 * Replaces per-file serialized AST JSONs (which grew to 400+ MB and cost more to
 * deserialize than re-parsing TypeScript) with a single compact findings map keyed
 * by `(rulesHash, path, ino, size, mtimeMs, manifestHash)`.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { repoRoot } from "../lib.mjs";

const CACHE_VERSION = 1;

function sha256(parts) {
	const hash = createHash("sha256");
	for (const part of parts) hash.update(part);
	return hash.digest("hex");
}

export function computeBoundaryRulesHash(sourceFiles) {
	const chunks = [`v${CACHE_VERSION}\n`];
	for (const file of sourceFiles) {
		chunks.push(file, "\0", readFileSync(file, "utf8"), "\0");
	}
	return sha256(chunks);
}

export function hashManifest(manifest) {
	if (!manifest) return "";
	return sha256([JSON.stringify(manifest)]);
}

export function createBoundaryResultCache({ root = repoRoot, cacheDir, rulesHash }) {
	const resolvedRoot = resolve(root);
	const directory = resolve(cacheDir ?? join(resolvedRoot, ".cache", "quality"));
	const cacheFile = join(directory, `boundary-results.v${CACHE_VERSION}.json`);
	let entries = new Map();
	let dirty = false;

	try {
		const raw = JSON.parse(readFileSync(cacheFile, "utf8"));
		if (
			raw &&
			raw.version === CACHE_VERSION &&
			raw.rulesHash === rulesHash &&
			raw.entries &&
			typeof raw.entries === "object"
		) {
			for (const [key, value] of Object.entries(raw.entries)) {
				if (
					value &&
					typeof value === "object" &&
					typeof value.ino === "number" &&
					typeof value.size === "number" &&
					typeof value.mtimeMs === "number" &&
					typeof value.manifestHash === "string" &&
					Array.isArray(value.findings)
				) {
					entries.set(key, value);
				}
			}
		}
	} catch {
		entries = new Map();
	}

	function statIdentity(relativePath) {
		try {
			const stats = statSync(join(resolvedRoot, relativePath));
			if (!stats.isFile()) return null;
			return { ino: stats.ino, size: stats.size, mtimeMs: Math.round(stats.mtimeMs) };
		} catch {
			return null;
		}
	}

	function lookup(relativePath, manifestHash) {
		const identity = statIdentity(relativePath);
		if (!identity) return { hit: false, identity: null, findings: null };
		const cached = entries.get(relativePath);
		if (
			cached &&
			cached.ino === identity.ino &&
			cached.size === identity.size &&
			cached.mtimeMs === identity.mtimeMs &&
			cached.manifestHash === manifestHash
		) {
			return { hit: true, identity, findings: cached.findings };
		}
		return { hit: false, identity, findings: null };
	}

	function store(relativePath, identity, manifestHash, findings) {
		if (!identity) return;
		entries.set(relativePath, {
			ino: identity.ino,
			size: identity.size,
			mtimeMs: identity.mtimeMs,
			manifestHash,
			findings,
		});
		dirty = true;
	}

	function save() {
		if (!dirty) return;
		const serialized = JSON.stringify({
			version: CACHE_VERSION,
			rulesHash,
			entries: Object.fromEntries(entries),
		});
		const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
		try {
			mkdirSync(dirname(cacheFile), { recursive: true });
			writeFileSync(tmp, serialized, "utf8");
			renameSync(tmp, cacheFile);
			dirty = false;
		} catch {
			try {
				unlinkSync(tmp);
			} catch {
				// Best-effort temp cleanup.
			}
		}
	}

	return { lookup, store, save, cacheFile };
}
