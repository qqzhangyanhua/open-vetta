import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getVettaHomePath } from "@vetta/action-rpc";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { atomicWriteJSONAsync } from "@vetta/toolkit/atomic-write";
import {
	type DiscoveredProjectScript,
	detectPackageManagerRunPrefix,
	filterQuickCommandsForCwd,
	normalizeQuickCommandCwd,
	normalizeQuickCommandRecord,
	parseMakefileTargets,
	parsePackageJsonScripts,
	TERMINAL_QUICK_COMMAND_LIMITS,
	type TerminalQuickCommand,
	type TerminalQuickCommandInput,
	type TerminalQuickCommandsSnapshot,
} from "../../shared/terminal-quick-commands.js";
import { readWorktreeSetup } from "../worktrees/worktree-service.js";

const QUICK_COMMANDS_FILENAME = "terminal-quick-commands.json";

interface PersistedQuickCommandsFile {
	readonly version: 1;
	readonly commands: readonly TerminalQuickCommand[];
}

export interface TerminalQuickCommandsServiceOptions {
	readonly storagePath?: string;
	readonly now?: () => number;
	readonly newId?: () => string;
	readonly readWorktreeSetupCommands?: (cwd: string) => Promise<readonly string[]>;
}

export class TerminalQuickCommandsService {
	private readonly storagePath: string;
	private readonly now: () => number;
	private readonly newId: () => string;
	private readonly readWorktreeSetupCommands: (cwd: string) => Promise<readonly string[]>;
	private cache: TerminalQuickCommand[] | null = null;

	constructor(options: TerminalQuickCommandsServiceOptions = {}) {
		this.storagePath = options.storagePath ?? join(getVettaHomePath(), "desktop-app", QUICK_COMMANDS_FILENAME);
		this.now = options.now ?? Date.now;
		this.newId = options.newId ?? (() => `qc-${randomUUID()}`);
		this.readWorktreeSetupCommands =
			options.readWorktreeSetupCommands ??
			(async (cwd) => {
				const plan = await readWorktreeSetup(cwd).catch(() => null);
				return plan?.setup ?? [];
			});
	}

	async list(cwd?: string): Promise<TerminalQuickCommandsSnapshot> {
		const [allCommands, discovered] = await Promise.all([
			this.loadAll(),
			cwd ? this.discoverProjectScripts(cwd) : Promise.resolve([]),
		]);
		return {
			commands: filterQuickCommandsForCwd(allCommands, cwd),
			discovered,
		};
	}

	async save(input: TerminalQuickCommandInput): Promise<TerminalQuickCommand> {
		const label = input.label.trim();
		const command = input.command.trim();
		if (!label) throw new Error("Quick command label must not be empty");
		if (!command) throw new Error("Quick command body must not be empty");
		if (label.length > TERMINAL_QUICK_COMMAND_LIMITS.maxLabelLength) {
			throw new Error(`Quick command label exceeds ${TERMINAL_QUICK_COMMAND_LIMITS.maxLabelLength} characters`);
		}
		if (command.length > TERMINAL_QUICK_COMMAND_LIMITS.maxCommandLength) {
			throw new Error(`Quick command body exceeds ${TERMINAL_QUICK_COMMAND_LIMITS.maxCommandLength} characters`);
		}
		if (input.scope !== "global" && input.scope !== "project") {
			throw new Error("Quick command scope must be 'global' or 'project'");
		}
		const projectCwd =
			input.scope === "project" && input.projectCwd?.trim() ? normalizeQuickCommandCwd(input.projectCwd) : undefined;
		if (input.scope === "project" && !projectCwd) {
			throw new Error("Project-scoped quick command requires a projectCwd");
		}

		const commands = [...(await this.loadAll())];
		const timestamp = this.now();
		const existingIndex = input.id ? commands.findIndex((item) => item.id === input.id) : -1;
		const existing = existingIndex >= 0 ? commands[existingIndex] : undefined;
		if (!existing && commands.length >= TERMINAL_QUICK_COMMAND_LIMITS.maxSavedCommands) {
			throw new Error(`Maximum of ${TERMINAL_QUICK_COMMAND_LIMITS.maxSavedCommands} quick commands reached`);
		}

		const record: TerminalQuickCommand = {
			id: existing?.id ?? input.id?.trim() ?? this.newId(),
			label,
			command,
			scope: input.scope,
			...(projectCwd ? { projectCwd } : {}),
			appendEnter: input.appendEnter !== false,
			createdAt: existing?.createdAt ?? timestamp,
			updatedAt: timestamp,
		};

		if (existingIndex >= 0) commands[existingIndex] = record;
		else commands.unshift(record);

		await this.persist(commands);
		return record;
	}

	async delete(id: string): Promise<boolean> {
		const trimmed = id.trim();
		if (!trimmed) return false;
		const commands = await this.loadAll();
		const next = commands.filter((item) => item.id !== trimmed);
		if (next.length === commands.length) return false;
		await this.persist(next);
		return true;
	}

	async discoverProjectScripts(cwd: string): Promise<DiscoveredProjectScript[]> {
		const cleanCwd = cwd.trim();
		if (!cleanCwd || isSshProjectUri(cleanCwd)) return [];

		let entrySet: Set<string>;
		try {
			const entries = await readdir(cleanCwd);
			entrySet = new Set(entries);
		} catch {
			return [];
		}

		const discovered: DiscoveredProjectScript[] = [];

		if (entrySet.has("package.json")) {
			try {
				const raw = await readFile(join(cleanCwd, "package.json"), "utf8");
				const runPrefix = detectPackageManagerRunPrefix(entrySet);
				discovered.push(...parsePackageJsonScripts(raw, runPrefix));
			} catch {
				// Ignore unreadable package.json
			}
		}

		const makefileName = entrySet.has("Makefile") ? "Makefile" : entrySet.has("makefile") ? "makefile" : null;
		if (makefileName) {
			try {
				const raw = await readFile(join(cleanCwd, makefileName), "utf8");
				discovered.push(...parseMakefileTargets(raw));
			} catch {
				// Ignore unreadable Makefile
			}
		}

		const setupCommands = await this.readWorktreeSetupCommands(cleanCwd).catch(() => []);
		for (const [index, cmd] of setupCommands.entries()) {
			const trimmed = cmd.trim();
			if (!trimmed) continue;
			discovered.push({
				id: `wt-setup:${index}`,
				label: setupCommands.length === 1 ? "worktree setup" : `worktree setup #${index + 1}`,
				command: trimmed,
				source: "worktree-setup",
			});
		}

		return discovered;
	}

	private async loadAll(): Promise<TerminalQuickCommand[]> {
		if (this.cache) return this.cache;
		try {
			const raw = await readFile(this.storagePath, "utf8");
			const parsed: unknown = JSON.parse(raw);
			const items =
				typeof parsed === "object" && parsed !== null && Array.isArray(Reflect.get(parsed, "commands"))
					? (Reflect.get(parsed, "commands") as unknown[])
					: [];
			const normalized: TerminalQuickCommand[] = [];
			const seenIds = new Set<string>();
			for (const entry of items) {
				const record = normalizeQuickCommandRecord(entry);
				if (!record || seenIds.has(record.id)) continue;
				seenIds.add(record.id);
				normalized.push(record);
			}
			this.cache = normalized;
		} catch {
			this.cache = [];
		}
		return this.cache;
	}

	private async persist(commands: readonly TerminalQuickCommand[]): Promise<void> {
		const payload: PersistedQuickCommandsFile = {
			version: 1,
			commands,
		};
		await atomicWriteJSONAsync(this.storagePath, payload);
		this.cache = [...commands];
	}
}
