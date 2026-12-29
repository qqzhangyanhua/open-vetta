/**
 * Monorepo package boundaries.
 *
 * Rules live in scripts/quality/rules/package-boundaries.yml.
 * The deprecated checker in check-package-boundaries.legacy.mjs is the
 * behavior baseline for the differential test.
 *
 * The file walk runs on several cores. A serial pass of the whole tree is too
 * slow for `check:arch`. Findings stay in walk order.
 *
 * Usage:
 *   bun run scripts/quality/check-package-boundaries.mjs
 */

import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { evaluateBoundaryFile, evaluateBoundaryManifest, loadBoundaryDocument } from "./arch-engine/boundary-rules.mjs";
import { evaluateBoundaryJob, mergeBoundaryItems, partitionBoundaryJobs } from "./arch-engine/boundary-scan.mjs";
import { computeBoundaryRulesHash, createBoundaryResultCache, hashManifest } from "./arch-engine/result-cache.mjs";
import { CheckViolation, fail, isDirectRun, ok, readText, rel, repoRoot, toPosix, walkFiles } from "./lib.mjs";

const documentPath = join(repoRoot, "scripts/quality/rules/package-boundaries.yml");
let document;

function rules() {
	if (!document) document = loadBoundaryDocument(documentPath);
	return document;
}

export function findPackageBoundaryViolations(posixPath, text, options = {}) {
	return evaluateBoundaryFile(rules(), posixPath, text, options).map(
		(finding) => `${finding.file}: ${finding.message}`,
	);
}

export function findPackageManifestBoundaryViolations(manifest) {
	return evaluateBoundaryManifest(rules(), manifest).map((finding) => finding.text);
}

export {
	findPackageBoundaryViolations as findDurablePackageBoundaryViolations,
	findPackageManifestBoundaryViolations as findDurablePackageManifestBoundaryViolations,
};

function manifestRecord(finding) {
	const index = finding.text.indexOf(": ");
	if (index < 0) return { file: finding.text, line: 1, rule: finding.name, message: finding.text, fix: finding.fix };
	return {
		file: finding.text.slice(0, index),
		line: 1,
		rule: finding.name,
		message: finding.text.slice(index + 2),
		fix: finding.fix,
	};
}

/** Below this size the worker startup costs more than the parse. */
export function boundaryWorkerCount(jobCount, cores = availableParallelism()) {
	if (!Number.isInteger(jobCount) || jobCount < 64) return 1;
	if (!Number.isInteger(cores) || cores < 2) return 1;
	// Two workers were faster than four or eight on the machines this gate is timed on.
	// More workers spend the budget on startup and contend for the parser.
	return Math.min(2, cores, jobCount);
}

/**
 * Entry files and root files, plus manifest findings already in walk order.
 * `inline` items use the same index sequence as `jobs`.
 * When `selectedFiles` is non-empty, only those repository-relative paths are queued
 * so `check:quick` does not walk and parse the entire tree.
 */
export function collectBoundaryScan(spec = rules(), selectedFiles = []) {
	const selected =
		selectedFiles.length > 0 ? new Set(selectedFiles.map((file) => toPosix(file).replace(/^\.\//u, ""))) : null;
	const jobs = [];
	const inline = [];
	let index = 0;
	for (const entry of spec.scan.entryPaths) {
		if (!selected || selected.has(entry)) {
			jobs.push({ index, file: entry, manifest: null, entry: true });
			index += 1;
		}
	}
	for (const root of spec.scan.roots) {
		const rootPrefix = `${root}/`;
		const manifestPath = `${root}/package.json`;
		const selectedUnderRoot = selected
			? [...selected].filter((file) => file === manifestPath || file.startsWith(rootPrefix)).sort()
			: null;
		if (selectedUnderRoot && selectedUnderRoot.length === 0) continue;

		let manifest = null;
		try {
			manifest = JSON.parse(readText(join(repoRoot, root, "package.json")));
		} catch {
			manifest = null;
		}
		if (!selected || selected.has(manifestPath)) {
			for (const finding of evaluateBoundaryManifest(spec, manifest)) {
				inline.push({ index, scanned: 0, findings: [manifestRecord(finding)] });
				index += 1;
			}
		}
		if (selectedUnderRoot) {
			for (const posixPath of selectedUnderRoot) {
				if (posixPath === manifestPath) continue;
				if (spec.scan.skipContains.some((part) => posixPath.includes(part))) continue;
				if (!existsSync(join(repoRoot, posixPath))) continue;
				jobs.push({ index, file: posixPath, manifest, entry: false });
				index += 1;
			}
			continue;
		}
		for (const file of walkFiles(join(repoRoot, root))) {
			const posixPath = rel(file);
			if (spec.scan.skipContains.some((part) => posixPath.includes(part))) continue;
			jobs.push({ index, file: posixPath, manifest, entry: false });
			index += 1;
		}
	}
	return { jobs, inline };
}

function packBoundaryJobs(jobs) {
	const manifests = [];
	const ids = new Map();
	const packed = jobs.map((job) => {
		let manifestId = -1;
		if (job.manifest) {
			const existing = ids.get(job.manifest);
			if (existing === undefined) {
				manifestId = manifests.length;
				manifests.push(job.manifest);
				ids.set(job.manifest, manifestId);
			} else {
				manifestId = existing;
			}
		}
		return { index: job.index, file: job.file, entry: job.entry === true, manifestId };
	});
	return { manifests, jobs: packed };
}

function runBoundaryShard(workerPath, payload) {
	return new Promise((resolve, reject) => {
		const worker = new Worker(workerPath, { workerData: payload });
		let settled = false;
		const finish = (settle, value) => {
			if (settled) return;
			settled = true;
			settle(value);
		};
		worker.once("message", (message) => {
			if (!message || typeof message !== "object") {
				finish(reject, new Error("boundary scan worker returned no items"));
				return;
			}
			if (message.error) {
				finish(reject, new Error(message.error));
				return;
			}
			if (!Array.isArray(message.items)) {
				finish(reject, new Error("boundary scan worker returned no items"));
				return;
			}
			finish(resolve, message.items);
		});
		worker.once("error", (error) => finish(reject, error));
		worker.once("exit", (code) => {
			if (code !== 0) finish(reject, new Error(`boundary scan worker exited ${code}`));
		});
	});
}

/**
 * `readFile` is used on the serial path. Workers cannot receive a function;
 * pass `texts` to override sources there.
 */
export async function evaluateBoundaryFileJobs(jobs, options = {}) {
	const workers = options.workers ?? boundaryWorkerCount(jobs.length);
	if (workers <= 1) {
		const document = options.document ?? rules();
		const readFile = options.readFile ?? ((file) => readText(join(repoRoot, file)));
		return jobs.map((job) => evaluateBoundaryJob(document, job, readFile, options.cache ?? null));
	}
	const packed = packBoundaryJobs(jobs);
	const shards = partitionBoundaryJobs(packed.jobs, workers);
	const workerPath = fileURLToPath(new URL("./arch-engine/boundary-scan-worker.mjs", import.meta.url));
	const parts = await Promise.all(
		shards.map((shard) =>
			runBoundaryShard(workerPath, {
				documentPath,
				repoRoot: options.cache?.root ?? repoRoot,
				cacheDir: options.cache?.cacheDir ?? null,
				manifests: packed.manifests,
				jobs: shard,
				texts: options.texts ?? null,
			}),
		),
	);
	return parts.flat();
}

async function scanBoundaries(selectedFiles = []) {
	const spec = rules();
	const { jobs, inline } = collectBoundaryScan(spec, selectedFiles);
	const rulesHash = computeBoundaryRulesHash([
		documentPath,
		fileURLToPath(new URL("./arch-engine/boundary-rules.mjs", import.meta.url)),
		fileURLToPath(new URL("./arch-engine/ast-walker.mjs", import.meta.url)),
	]);
	const resultCache = createBoundaryResultCache({ rulesHash });
	const manifestHashes = new WeakMap();
	const manifestDigest = (manifest) => {
		if (!manifest) return "";
		let cached = manifestHashes.get(manifest);
		if (cached === undefined) {
			cached = hashManifest(manifest);
			manifestHashes.set(manifest, cached);
		}
		return cached;
	};

	const cachedItems = [];
	const missedJobs = [];
	const missedMeta = new Map();
	for (const job of jobs) {
		const mHash = manifestDigest(job.manifest);
		const hit = resultCache.lookup(job.file, mHash);
		if (hit.hit) {
			cachedItems.push({ index: job.index, scanned: 1, findings: hit.findings });
		} else {
			missedJobs.push(job);
			missedMeta.set(job.index, { file: job.file, identity: hit.identity, manifestHash: mHash });
		}
	}

	const evaluatedItems =
		missedJobs.length > 0 ? await evaluateBoundaryFileJobs(missedJobs, { document: spec, cache: null }) : [];
	for (const item of evaluatedItems) {
		if (item.scanned === 1) {
			const meta = missedMeta.get(item.index);
			if (meta) resultCache.store(meta.file, meta.identity, meta.manifestHash, item.findings);
		}
	}
	resultCache.save();

	const { findings, scanned } = mergeBoundaryItems([...inline, ...cachedItems, ...evaluatedItems]);
	const suffix = selectedFiles.length > 0 ? ", selected" : "";
	if (findings.length === 0) {
		ok(`[package-boundaries] ok (${scanned} file(s) scanned${suffix})`);
		return 0;
	}
	for (const finding of findings) {
		const violation = new CheckViolation(finding.file, finding.line, finding.rule, finding.message);
		fail(violation.format("package-boundaries"));
		if (finding.fix) fail(`[package-boundaries] fix: ${finding.fix}`);
	}
	fail(`[package-boundaries] ${findings.length} violation(s)`);
	return 1;
}

export async function main(args = process.argv.slice(2)) {
	try {
		const selectedFiles = args.filter((arg) => arg && arg !== "--");
		return await scanBoundaries(selectedFiles);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		fail(`[package-boundaries] internal error: ${message}`);
		return 1;
	}
}

if (isDirectRun(import.meta.url)) {
	main().then((code) => {
		process.exit(code);
	});
}
