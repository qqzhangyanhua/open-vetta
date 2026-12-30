import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { getVettaHomePath } from "@vetta/action-rpc";
import { atomicWriteJSONAsync } from "@vetta/toolkit/atomic-write";
import {
	type DetectedExternalTerminalConfig,
	type ExternalTerminalConfigKind,
	type ExternalTerminalImportResult,
	normalizeTerminalAppearance,
	parseExternalTerminalConfig,
	type TerminalAppearanceSettings,
} from "../../shared/terminal-appearance.js";

const APPEARANCE_FILENAME = "terminal-appearance.json";
const MAX_CONFIG_FILE_BYTES = 512 * 1024;
const MAX_WARP_THEMES = 8;

export interface TerminalAppearanceServiceOptions {
	readonly storagePath?: string;
	readonly homedir?: () => string;
	readonly platform?: NodeJS.Platform;
	readonly now?: () => number;
	readonly onChanged?: (settings: TerminalAppearanceSettings) => void;
}

async function isReadableFile(path: string): Promise<boolean> {
	try {
		const info = await stat(path);
		return info.isFile();
	} catch {
		return false;
	}
}

export class TerminalAppearanceService {
	private readonly storagePath: string;
	private readonly getHomeDir: () => string;
	private readonly platform: NodeJS.Platform;
	private readonly now: () => number;
	private readonly onChanged: ((settings: TerminalAppearanceSettings) => void) | undefined;
	private cache: TerminalAppearanceSettings | null = null;

	constructor(options: TerminalAppearanceServiceOptions = {}) {
		this.storagePath = options.storagePath ?? join(getVettaHomePath(), "desktop-app", APPEARANCE_FILENAME);
		this.getHomeDir = options.homedir ?? homedir;
		this.platform = options.platform ?? process.platform;
		this.now = options.now ?? Date.now;
		this.onChanged = options.onChanged;
	}

	async get(): Promise<TerminalAppearanceSettings> {
		if (this.cache) return this.cache;
		try {
			const raw = await readFile(this.storagePath, "utf8");
			this.cache = normalizeTerminalAppearance(JSON.parse(raw));
		} catch {
			this.cache = {};
		}
		return this.cache;
	}

	async set(next: TerminalAppearanceSettings): Promise<TerminalAppearanceSettings> {
		const normalized = normalizeTerminalAppearance(next);
		await atomicWriteJSONAsync(this.storagePath, normalized);
		this.cache = normalized;
		this.onChanged?.(normalized);
		return normalized;
	}

	async detectExternalConfigs(): Promise<DetectedExternalTerminalConfig[]> {
		const home = this.getHomeDir();
		const detected: DetectedExternalTerminalConfig[] = [];

		// Ghostty
		const ghosttyCandidates = [
			join(home, ".config", "ghostty", "config"),
			...(this.platform === "darwin"
				? [join(home, "Library", "Application Support", "com.mitchellh.ghostty", "config")]
				: []),
		];
		for (const candidate of ghosttyCandidates) {
			if (await isReadableFile(candidate)) {
				detected.push({ kind: "ghostty", label: "Ghostty", configPath: candidate });
				break;
			}
		}

		// Kitty
		const kittyPath = join(home, ".config", "kitty", "kitty.conf");
		if (await isReadableFile(kittyPath)) {
			detected.push({ kind: "kitty", label: "Kitty", configPath: kittyPath });
		}

		// Warp themes (.yaml / .yml)
		const warpDirs = [join(home, ".warp", "themes"), join(home, ".local", "share", "warp-terminal", "themes")];
		let warpCount = 0;
		for (const dir of warpDirs) {
			if (warpCount >= MAX_WARP_THEMES) break;
			let entries: string[];
			try {
				entries = await readdir(dir);
			} catch {
				continue;
			}
			for (const entry of entries.sort()) {
				if (warpCount >= MAX_WARP_THEMES) break;
				const ext = extname(entry).toLowerCase();
				if (ext !== ".yaml" && ext !== ".yml") continue;
				const fullPath = join(dir, entry);
				if (!(await isReadableFile(fullPath))) continue;
				const base = basename(entry, ext);
				detected.push({ kind: "warp", label: `Warp · ${base}`, configPath: fullPath });
				warpCount += 1;
			}
		}

		return detected;
	}

	async importFromFile(kind: ExternalTerminalConfigKind, configPath: string): Promise<ExternalTerminalImportResult> {
		const trimmedPath = configPath.trim();
		if (!trimmedPath) return { ok: false, error: "Config path must not be empty" };
		try {
			const info = await stat(trimmedPath);
			if (!info.isFile()) return { ok: false, error: "Selected path is not a file" };
			if (info.size > MAX_CONFIG_FILE_BYTES) return { ok: false, error: "Config file exceeds 512 KiB limit" };
			const raw = await readFile(trimmedPath, "utf8");
			const parsed = parseExternalTerminalConfig(kind, raw);
			if (parsed.appliedFields.length === 0) {
				return { ok: false, error: "No supported font or color settings found in this config" };
			}
			const current = await this.get();
			const defaultLabel = kind === "ghostty" ? "Ghostty" : kind === "kitty" ? "Kitty" : "Warp";
			const label = parsed.themeName ? `${defaultLabel} · ${parsed.themeName}` : defaultLabel;
			const merged: TerminalAppearanceSettings = {
				...current,
				...parsed.patch,
				...(parsed.patch.palette ? { palette: parsed.patch.palette } : {}),
				importedFrom: {
					kind,
					label,
					configPath: trimmedPath,
					importedAt: this.now(),
				},
			};
			const saved = await this.set(merged);
			return {
				ok: true,
				settings: saved,
				appliedFields: parsed.appliedFields,
				configPath: trimmedPath,
			};
		} catch (error) {
			return {
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}
}
