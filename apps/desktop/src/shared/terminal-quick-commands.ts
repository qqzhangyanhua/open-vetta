export type TerminalQuickCommandScope = "global" | "project";

export interface TerminalQuickCommand {
	readonly id: string;
	readonly label: string;
	readonly command: string;
	readonly scope: TerminalQuickCommandScope;
	/** 仅当 scope === "project" 时有效，记录所属本地目录。 */
	readonly projectCwd?: string;
	/** 发送到 PTY 时是否自动追加回车执行；为 false 时仅预填到命令行。 */
	readonly appendEnter: boolean;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface TerminalQuickCommandInput {
	readonly id?: string;
	readonly label: string;
	readonly command: string;
	readonly scope: TerminalQuickCommandScope;
	readonly projectCwd?: string;
	readonly appendEnter?: boolean;
}

export type DiscoveredProjectScriptSource = "package.json" | "makefile" | "worktree-setup";

export interface DiscoveredProjectScript {
	readonly id: string;
	readonly label: string;
	readonly command: string;
	readonly source: DiscoveredProjectScriptSource;
}

export interface TerminalQuickCommandsSnapshot {
	readonly commands: readonly TerminalQuickCommand[];
	readonly discovered: readonly DiscoveredProjectScript[];
}

export const TERMINAL_QUICK_COMMAND_LIMITS = {
	maxLabelLength: 120,
	maxCommandLength: 4096,
	maxSavedCommands: 100,
	maxPackageScripts: 24,
	maxMakefileTargets: 16,
} as const;

/** 规整换行并按 appendEnter 决定是否自动发送回车。 */
export function formatQuickCommandPayload(command: string, appendEnter: boolean): string {
	const normalized = command.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
	if (!appendEnter) return normalized;
	return normalized.endsWith("\r") ? normalized : `${normalized}\r`;
}

export function normalizeQuickCommandCwd(cwd: string): string {
	const trimmed = cwd.trim();
	if (trimmed.length <= 1) return trimmed;
	return trimmed.replace(/[\\/]+$/, "");
}

function sameDirectory(a: string, b: string): boolean {
	return normalizeQuickCommandCwd(a) === normalizeQuickCommandCwd(b);
}

/** 当前目录专属命令排在前面，全局命令紧随其后；各自按更新时间倒序排列。 */
export function filterQuickCommandsForCwd(
	commands: readonly TerminalQuickCommand[],
	cwd?: string,
): TerminalQuickCommand[] {
	const normalizedCwd = cwd?.trim() ? normalizeQuickCommandCwd(cwd) : "";
	const projectMatches: TerminalQuickCommand[] = [];
	const globals: TerminalQuickCommand[] = [];
	for (const item of commands) {
		if (item.scope === "global") {
			globals.push(item);
			continue;
		}
		if (normalizedCwd && item.projectCwd && sameDirectory(item.projectCwd, normalizedCwd)) {
			projectMatches.push(item);
		}
	}
	const byRecent = (left: TerminalQuickCommand, right: TerminalQuickCommand) =>
		right.updatedAt - left.updatedAt || left.label.localeCompare(right.label);
	projectMatches.sort(byRecent);
	globals.sort(byRecent);
	return [...projectMatches, ...globals];
}

export function normalizeQuickCommandRecord(value: unknown): TerminalQuickCommand | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	const label = typeof raw.label === "string" ? raw.label.trim() : "";
	const command = typeof raw.command === "string" ? raw.command.trim() : "";
	const scope = raw.scope === "project" ? "project" : raw.scope === "global" ? "global" : null;
	if (!id || !label || !command || !scope) return null;
	const projectCwd =
		scope === "project" && typeof raw.projectCwd === "string" && raw.projectCwd.trim()
			? normalizeQuickCommandCwd(raw.projectCwd)
			: undefined;
	if (scope === "project" && !projectCwd) return null;
	const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : 0;
	const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
	return {
		id,
		label: label.slice(0, TERMINAL_QUICK_COMMAND_LIMITS.maxLabelLength),
		command: command.slice(0, TERMINAL_QUICK_COMMAND_LIMITS.maxCommandLength),
		scope,
		...(projectCwd ? { projectCwd } : {}),
		appendEnter: raw.appendEnter !== false,
		createdAt,
		updatedAt,
	};
}

export function detectPackageManagerRunPrefix(
	entries: ReadonlySet<string>,
): "bun run" | "pnpm run" | "yarn" | "npm run" {
	if (entries.has("bun.lock") || entries.has("bun.lockb")) return "bun run";
	if (entries.has("pnpm-lock.yaml")) return "pnpm run";
	if (entries.has("yarn.lock")) return "yarn";
	return "npm run";
}

function quoteScriptNameIfNeeded(name: string): string {
	return /^[A-Za-z0-9_.:/-]+$/.test(name) ? name : JSON.stringify(name);
}

export function parsePackageJsonScripts(rawJson: string, runPrefix: string): DiscoveredProjectScript[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return [];
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
	const scripts = Reflect.get(parsed, "scripts");
	if (typeof scripts !== "object" || scripts === null || Array.isArray(scripts)) return [];
	const results: DiscoveredProjectScript[] = [];
	for (const [name, body] of Object.entries(scripts as Record<string, unknown>)) {
		if (results.length >= TERMINAL_QUICK_COMMAND_LIMITS.maxPackageScripts) break;
		if (typeof body !== "string" || !name.trim() || name.startsWith("//")) continue;
		const cleanName = name.trim();
		results.push({
			id: `pkg:${cleanName}`,
			label: cleanName,
			command: `${runPrefix} ${quoteScriptNameIfNeeded(cleanName)}`,
			source: "package.json",
		});
	}
	return results;
}

const MAKEFILE_TARGET_RE = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*:(?![=:])/;

export function parseMakefileTargets(rawMakefile: string): DiscoveredProjectScript[] {
	const seen = new Set<string>();
	const results: DiscoveredProjectScript[] = [];
	for (const line of rawMakefile.split(/\r?\n/)) {
		if (results.length >= TERMINAL_QUICK_COMMAND_LIMITS.maxMakefileTargets) break;
		const match = MAKEFILE_TARGET_RE.exec(line);
		if (!match) continue;
		const target = match[1];
		if (!target || target.startsWith(".") || target.startsWith("_") || seen.has(target)) continue;
		seen.add(target);
		results.push({
			id: `make:${target}`,
			label: `make ${target}`,
			command: `make ${target}`,
			source: "makefile",
		});
	}
	return results;
}
