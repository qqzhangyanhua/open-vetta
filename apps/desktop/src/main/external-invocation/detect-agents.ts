import { execFile, spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";
import {
	type ExternalAgentAdapter,
	type ExternalAgentId,
	type ExternalAgentProcessForm,
	externalAgentAdapters,
} from "./grok-adapter.js";

export interface DetectedExternalAgent {
	readonly id: ExternalAgentId;
	readonly label: string;
	readonly executable: string;
	readonly processForm: ExternalAgentProcessForm;
}

export interface CachedExternalAgentDetector {
	list(): Promise<readonly DetectedExternalAgent[]>;
	invalidate(): void;
}

const MARKER = "__VETTA_EXTERNAL_AGENT_PATH__";
const DEFAULT_DETECT_CACHE_TTL_MS = 60_000;

function uniquePathDirectories(pathValue: string): string[] {
	const seen = new Set<string>();
	const directories: string[] = [];
	for (const directory of pathValue.split(delimiter)) {
		if (directory.length === 0 || seen.has(directory)) continue;
		seen.add(directory);
		directories.push(directory);
	}
	return directories;
}

export function detectExternalAgentsOnPath(
	pathValue: string,
	canExecute: (candidate: string) => boolean,
): readonly DetectedExternalAgent[] {
	const directories = uniquePathDirectories(pathValue);
	return externalAgentAdapters
		.filter((adapter) =>
			detectNames(adapter).some((name) => directories.some((directory) => canExecute(join(directory, name)))),
		)
		.map((adapter) => ({
			id: adapter.id,
			label: adapter.label,
			executable: adapter.executable,
			processForm: adapter.processForm,
		}));
}

export async function detectExternalAgentsOnPathAsync(
	pathValue: string,
	canExecute: (candidate: string) => Promise<boolean> | boolean,
): Promise<readonly DetectedExternalAgent[]> {
	const directories = uniquePathDirectories(pathValue);
	if (directories.length === 0) return [];
	// 每个 adapter 内所有候选路径并行检查，避免未安装 CLI 在长 PATH 上做 20+ 次串行 fs.access。
	const matches = await Promise.all(
		externalAgentAdapters.map(async (adapter) => {
			const candidates: string[] = [];
			for (const name of detectNames(adapter)) {
				for (const directory of directories) {
					candidates.push(join(directory, name));
				}
			}
			const results = await Promise.all(candidates.map((candidate) => canExecute(candidate)));
			if (!results.some(Boolean)) return null;
			return {
				id: adapter.id,
				label: adapter.label,
				executable: adapter.executable,
				processForm: adapter.processForm,
			} satisfies DetectedExternalAgent;
		}),
	);
	return matches.filter((agent): agent is DetectedExternalAgent => agent !== null);
}

/**
 * 缓存并去重外部 CLI 探测：登录 shell 探测与 PATH 扫描不应在每次切换会话或
 * 重挂「发给」切换器时重复执行，更不能以同步子进程阻塞 Electron 主进程。
 */
export function createCachedExternalAgentDetector(options: {
	readonly detect: () => Promise<readonly DetectedExternalAgent[]>;
	readonly ttlMs?: number;
	readonly now?: () => number;
}): CachedExternalAgentDetector {
	const ttlMs = options.ttlMs ?? DEFAULT_DETECT_CACHE_TTL_MS;
	const now = options.now ?? Date.now;
	let cached: { readonly agents: readonly DetectedExternalAgent[]; readonly expiresAt: number } | null = null;
	let inFlight: Promise<readonly DetectedExternalAgent[]> | null = null;

	return {
		list() {
			if (cached && now() < cached.expiresAt) return Promise.resolve(cached.agents);
			if (inFlight) return inFlight;
			const pending = options
				.detect()
				.then((agents) => {
					cached = { agents, expiresAt: now() + ttlMs };
					return agents;
				})
				.finally(() => {
					if (inFlight === pending) inFlight = null;
				});
			inFlight = pending;
			return pending;
		},
		invalidate() {
			cached = null;
		},
	};
}

function detectNames(adapter: ExternalAgentAdapter): readonly string[] {
	const names = [adapter.executable, ...(adapter.detectCmdAliases ?? [])];
	if (process.platform !== "win32") return names;
	return names.flatMap((name) => [`${name}.exe`, `${name}.cmd`, name]);
}

function extractMarkedPath(stdout: string): string {
	const start = stdout.indexOf(MARKER);
	const end = stdout.indexOf(MARKER, start + MARKER.length);
	if (start === -1 || end === -1) return "";
	return stdout.slice(start + MARKER.length, end).trim();
}

/** 异步读登录 shell 的 PATH，不阻塞 Electron 主进程事件循环。探测失败时回落当前进程 PATH。 */
export function readLoginShellPathAsync(env: NodeJS.ProcessEnv = process.env): Promise<string> {
	if (process.platform === "win32") return Promise.resolve(env.PATH ?? env.Path ?? "");
	const shell = env.SHELL || "/bin/zsh";
	const fallback = env.PATH ?? "";
	return new Promise((resolve) => {
		execFile(
			shell,
			["-ilc", `printf '%s%s%s' '${MARKER}' "$PATH" '${MARKER}'`],
			{ encoding: "utf-8", timeout: 5000, maxBuffer: 1024 * 1024 },
			(error, stdout) => {
				if (error || !stdout) {
					resolve(fallback);
					return;
				}
				resolve(extractMarkedPath(stdout) || fallback);
			},
		);
	});
}

/** 读登录 shell 的 PATH。探测失败时返回空串，调用方就只剩 penguin。 */
export function readLoginShellPath(env: NodeJS.ProcessEnv = process.env): string {
	if (process.platform === "win32") return env.PATH ?? env.Path ?? "";
	const shell = env.SHELL || "/bin/zsh";
	try {
		const res = spawnSync(shell, ["-ilc", `printf '%s%s%s' '${MARKER}' "$PATH" '${MARKER}'`], {
			encoding: "utf-8",
			timeout: 5000,
			stdio: ["ignore", "pipe", "ignore"],
		});
		if (res.status !== 0 || !res.stdout) return "";
		return extractMarkedPath(res.stdout);
	} catch {
		return "";
	}
}
