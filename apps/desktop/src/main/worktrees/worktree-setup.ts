import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { formatWorktreeArchiveFailureError, type WorktreeSetupSource } from "../../shared/worktrees-ipc.js";
import { copyWorktreeEntry } from "./worktree-cow-copy.js";
import { git, locate, real } from "./worktree-git.js";
import {
	mergeSetupCopyPaths,
	parseOrcaYamlSetupConfig,
	parseSetupConfig,
	parseWorktreeInclude,
	setupConfigHash,
	type WorktreeSetupConfig,
} from "./worktree-model.js";
import { approvedSetupHash, approveSetup, createdWorktree } from "./worktree-state.js";

const SETUP_TIMEOUT_MS = 15 * 60_000;
const KILL_GRACE_MS = 3_000;
const OUTPUT_TAIL_CHARS = 20_000;
const SETUP_FILE = join(".vetta", "worktrees.json");
const ORCA_YAML_FILE = "orca.yaml";
const WORKTREE_INCLUDE_FILE = ".worktreeinclude";

/** The lifecycle config `.vetta/worktrees.json` (or `orca.yaml` / `.worktreeinclude`) asks for, and whether the user allowed this version to run. */
export interface WorktreeSetupPlan {
	copy: string[];
	setup: string[];
	archive: string[];
	source: WorktreeSetupSource;
	hash: string;
	approved: boolean;
}

export interface SetupCommandResult {
	exitCode: number;
	/** The end of what the command printed. */
	output: string;
}

async function mainCheckoutOf(worktreePath: string): Promise<string | null> {
	const knownRepo = createdWorktree(real(worktreePath))?.repo;
	if (knownRepo && existsSync(knownRepo)) return real(knownRepo);
	const checkout = await locate(worktreePath, { prune: false });
	return checkout?.main ?? null;
}

async function readTextIfExists(filePath: string): Promise<string | null> {
	try {
		return await readFile(filePath, "utf8");
	} catch {
		return null;
	}
}

async function setupOfMain(main: string): Promise<{ main: string; plan: WorktreeSetupPlan } | null> {
	const [vettaRaw, orcaRaw, includeRaw] = await Promise.all([
		readTextIfExists(join(main, SETUP_FILE)),
		readTextIfExists(join(main, ORCA_YAML_FILE)),
		readTextIfExists(join(main, WORKTREE_INCLUDE_FILE)),
	]);
	const includePaths = includeRaw ? parseWorktreeInclude(includeRaw) : [];
	const vettaConfig = vettaRaw ? parseSetupConfig(vettaRaw) : null;
	const orcaConfig = !vettaConfig && orcaRaw ? parseOrcaYamlSetupConfig(orcaRaw) : null;

	let config: WorktreeSetupConfig | null = null;
	let source: WorktreeSetupSource = ".vetta/worktrees.json";
	if (vettaConfig) {
		config = {
			...vettaConfig,
			copy: mergeSetupCopyPaths(vettaConfig.copy, includePaths),
		};
		source = ".vetta/worktrees.json";
	} else if (orcaConfig) {
		config = {
			...orcaConfig,
			copy: mergeSetupCopyPaths(orcaConfig.copy, includePaths),
		};
		source = "orca.yaml";
	} else if (includePaths.length > 0) {
		config = { copy: includePaths, setup: [], archive: [] };
		source = ".worktreeinclude";
	}
	if (!config) return null;
	const hash = setupConfigHash(config);
	return { main, plan: { ...config, source, hash, approved: approvedSetupHash(main) === hash } };
}

async function setupOf(worktreePath: string): Promise<{ main: string; plan: WorktreeSetupPlan } | null> {
	const main = await mainCheckoutOf(worktreePath);
	return main ? setupOfMain(main) : null;
}

export async function readWorktreeSetup(worktreePath: string): Promise<WorktreeSetupPlan | null> {
	return (await setupOf(worktreePath))?.plan ?? null;
}

/** Allow the commands of the setup version `hash` to run for this repository. */
export async function approveWorktreeSetup(worktreePath: string, hash: string): Promise<void> {
	const found = await setupOf(worktreePath);
	if (!found || found.plan.hash !== hash) throw new Error("The worktree setup changed; review it again");
	approveSetup(found.main, hash);
}

/**
 * Clone or copy the files/directories the setup lists from the main checkout
 * (using OS Copy-on-Write when supported); missing or unsafe ones are skipped.
 */
export async function copyWorktreeSetupFiles(worktreePath: string): Promise<string[]> {
	const found = await setupOf(worktreePath);
	if (!found) return [];
	const copied: string[] = [];
	for (const path of found.plan.copy) {
		const entry = await copyWorktreeEntry(found.main, worktreePath, path);
		if (entry) copied.push(entry.path);
	}
	return copied;
}

export function buildWorktreeHookEnv(
	main: string,
	worktreePath: string,
	branch?: string | null,
	baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
	const resolvedMain = resolve(main);
	const resolvedWorktree = resolve(worktreePath);
	const workspaceName = basename(resolvedWorktree);
	// Fresh worktrees have no local `.turbo/cache`; share the main checkout's cache when
	// the repository uses Turborepo so setup builds don't cold-compile every package.
	const turboCache =
		!baseEnv.TURBO_CACHE_DIR && existsSync(join(resolvedMain, "turbo.json"))
			? { TURBO_CACHE_DIR: join(resolvedMain, ".turbo", "cache") }
			: {};
	return {
		...baseEnv,
		...turboCache,
		GIT_TERMINAL_PROMPT: baseEnv.GIT_TERMINAL_PROMPT ?? "0",
		GCM_INTERACTIVE: baseEnv.GCM_INTERACTIVE ?? "never",
		VETTA_ROOT_PATH: resolvedMain,
		VETTA_WORKTREE_PATH: resolvedWorktree,
		VETTA_WORKSPACE_NAME: workspaceName,
		...(branch ? { VETTA_WORKTREE_BRANCH: branch } : {}),
		// Compatibility aliases so existing Orca and Conductor lifecycle scripts run unmodified.
		ORCA_ROOT_PATH: resolvedMain,
		ORCA_WORKTREE_PATH: resolvedWorktree,
		ORCA_WORKSPACE_NAME: workspaceName,
		CONDUCTOR_ROOT_PATH: resolvedMain,
		CONDUCTOR_WORKSPACE_PATH: resolvedWorktree,
		CONDUCTOR_WORKSPACE_NAME: workspaceName,
	};
}

async function branchOfWorktree(worktreePath: string): Promise<string | null> {
	const resolved = real(worktreePath);
	const known = createdWorktree(resolved)?.branch;
	if (known) return known;
	const head = await git(resolved, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	return head.code === 0 ? head.stdout.trim() || null : null;
}

/** Run setup command `index` in the worktree. Refuses a version the user has not approved. */
export async function runWorktreeSetupCommand(worktreePath: string, index: number): Promise<SetupCommandResult> {
	const found = await setupOf(worktreePath);
	const command = found?.plan.setup[index];
	if (!found || command === undefined) throw new Error("No such setup command");
	if (!found.plan.approved) throw new Error("The worktree setup has not been approved");
	const branch = await branchOfWorktree(worktreePath);
	return runShell(command, resolve(worktreePath), buildWorktreeHookEnv(found.main, worktreePath, branch));
}

export async function runApprovedWorktreeArchiveCommands(
	main: string,
	worktreePath: string,
	branch: string | null,
): Promise<void> {
	const found = await setupOfMain(main);
	if (!found || found.plan.archive.length === 0 || !found.plan.approved) return;
	const env = buildWorktreeHookEnv(main, worktreePath, branch);
	const cwd = resolve(worktreePath);
	for (const command of found.plan.archive) {
		const result = await runShell(command, cwd, env);
		if (result.exitCode !== 0) {
			throw new Error(
				formatWorktreeArchiveFailureError({
					command,
					exitCode: result.exitCode,
					output: result.output,
				}),
			);
		}
	}
}

function terminateChildTree(pid: number | undefined, signal: NodeJS.Signals): void {
	if (!pid) return;
	if (process.platform === "win32") {
		execFile("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true }, () => undefined);
		return;
	}
	try {
		process.kill(-pid, signal);
	} catch {
		try {
			process.kill(pid, signal);
		} catch {
			// Already exited.
		}
	}
}

function runShell(
	command: string,
	cwd: string,
	env: NodeJS.ProcessEnv = process.env,
	timeoutMs = SETUP_TIMEOUT_MS,
): Promise<SetupCommandResult> {
	const [file, args] =
		process.platform === "win32"
			? [process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command]]
			: [process.env.SHELL || "/bin/sh", ["-lc", command]];
	return new Promise((done) => {
		let output = "";
		let settled = false;
		const append = (chunk: Buffer): void => {
			output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_CHARS);
		};
		const child = spawn(file, args, {
			cwd,
			env,
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
			windowsHide: true,
			windowsVerbatimArguments: true,
		});
		let killGraceTimer: ReturnType<typeof setTimeout> | undefined;
		const finish = (result: SetupCommandResult): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(killGraceTimer);
			done(result);
		};
		const timer = setTimeout(() => {
			terminateChildTree(child.pid, "SIGTERM");
			killGraceTimer = setTimeout(() => terminateChildTree(child.pid, "SIGKILL"), KILL_GRACE_MS);
			killGraceTimer.unref?.();
		}, timeoutMs);
		child.stdout?.on("data", append);
		child.stderr?.on("data", append);
		child.on("error", (error) => {
			finish({ exitCode: -1, output: `${output}\n${error.message}`.trim() });
		});
		child.on("close", (code) => {
			finish({ exitCode: code ?? -1, output });
		});
	});
}
