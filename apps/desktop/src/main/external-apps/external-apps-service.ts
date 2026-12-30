import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, posix, win32 } from "node:path";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import type {
	DetectedExternalApp,
	ExternalAppId,
	ExternalAppKind,
	OpenExternalAppRequest,
	OpenExternalAppResult,
} from "../../shared/external-apps.js";
import { resolveLoginShellPathAsync } from "../fix-path.js";

const DETECT_CACHE_TTL_MS = 60_000;

export type ExternalAppLaunchPlan = {
	readonly command: string;
	readonly args: readonly string[];
	readonly useWindowsShell?: boolean;
};

interface ExternalAppCatalogDefinition {
	readonly id: ExternalAppId;
	readonly label: string;
	readonly kind: ExternalAppKind;
	readonly macBundles?: readonly string[];
	readonly macSystemBundles?: readonly string[];
	readonly macBundledClis?: readonly {
		readonly bundle: string;
		readonly relativeCli: string;
		readonly buildArgs?: (targetPath: string) => readonly string[];
	}[];
	readonly winPaths?: (env: Readonly<Record<string, string | undefined>>) => readonly string[];
	readonly cliCommands?: readonly string[];
	readonly buildCliArgs?: (targetPath: string, resolvedExecutable: string) => readonly string[];
}

const EXTERNAL_APP_CATALOG: readonly ExternalAppCatalogDefinition[] = [
	{
		id: "cursor",
		label: "Cursor",
		kind: "editor",
		macBundles: ["Cursor.app", "Grok Build.app"],
		macBundledClis: [
			{
				bundle: "Cursor.app",
				relativeCli: "Contents/Resources/app/bin/cursor",
				buildArgs: (targetPath) => ["--new-window", targetPath],
			},
			{
				bundle: "Grok Build.app",
				relativeCli: "Contents/Resources/app/bin/cursor",
				buildArgs: (targetPath) => ["--new-window", targetPath],
			},
		],
		winPaths: (env) => [
			...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Programs", "cursor", "Cursor.exe")] : []),
			...(env.ProgramFiles ? [win32.join(env.ProgramFiles, "Cursor", "Cursor.exe")] : []),
		],
		cliCommands: ["cursor"],
		buildCliArgs: (targetPath) => ["--new-window", targetPath],
	},
	{
		id: "vscode",
		label: "VS Code",
		kind: "editor",
		macBundles: ["Visual Studio Code.app"],
		macBundledClis: [
			{
				bundle: "Visual Studio Code.app",
				relativeCli: "Contents/Resources/app/bin/code",
			},
		],
		winPaths: (env) => [
			...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe")] : []),
			...(env.ProgramFiles ? [win32.join(env.ProgramFiles, "Microsoft VS Code", "Code.exe")] : []),
		],
		cliCommands: ["code"],
	},
	{
		id: "vscode-insiders",
		label: "VS Code Insiders",
		kind: "editor",
		macBundles: ["Visual Studio Code - Insiders.app"],
		macBundledClis: [
			{
				bundle: "Visual Studio Code - Insiders.app",
				relativeCli: "Contents/Resources/app/bin/code",
			},
		],
		winPaths: (env) => [
			...(env.LOCALAPPDATA
				? [win32.join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code Insiders", "Code - Insiders.exe")]
				: []),
		],
		cliCommands: ["code-insiders"],
	},
	{
		id: "zed",
		label: "Zed",
		kind: "editor",
		macBundles: ["Zed.app", "Zed Preview.app", "Zed Nightly.app"],
		macBundledClis: [
			{ bundle: "Zed.app", relativeCli: "Contents/MacOS/cli" },
			{ bundle: "Zed Preview.app", relativeCli: "Contents/MacOS/cli" },
			{ bundle: "Zed Nightly.app", relativeCli: "Contents/MacOS/cli" },
		],
		winPaths: (env) => [...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Programs", "Zed", "Zed.exe")] : [])],
		cliCommands: ["zed", "zeditor"],
	},
	{
		id: "windsurf",
		label: "Windsurf",
		kind: "editor",
		macBundles: ["Windsurf.app"],
		macBundledClis: [
			{
				bundle: "Windsurf.app",
				relativeCli: "Contents/Resources/app/bin/windsurf",
			},
		],
		winPaths: (env) => [
			...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Programs", "Windsurf", "Windsurf.exe")] : []),
		],
		cliCommands: ["windsurf"],
	},
	{
		id: "antigravity",
		label: "Antigravity",
		kind: "editor",
		macBundles: ["Antigravity.app"],
		winPaths: (env) => [
			...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Programs", "Antigravity", "Antigravity.exe")] : []),
		],
		cliCommands: ["antigravity-ide"],
	},
	{
		id: "trae",
		label: "Trae",
		kind: "editor",
		macBundles: ["Trae.app"],
		winPaths: (env) => [...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Programs", "Trae", "Trae.exe")] : [])],
		cliCommands: ["trae"],
	},
	{
		id: "sublime",
		label: "Sublime Text",
		kind: "editor",
		macBundles: ["Sublime Text.app"],
		macBundledClis: [
			{
				bundle: "Sublime Text.app",
				relativeCli: "Contents/SharedSupport/bin/subl",
			},
		],
		winPaths: (env) => [...(env.ProgramFiles ? [win32.join(env.ProgramFiles, "Sublime Text", "subl.exe")] : [])],
		cliCommands: ["subl"],
	},
	{
		id: "xcode",
		label: "Xcode",
		kind: "editor",
		macBundles: ["Xcode.app"],
	},
	{
		id: "android-studio",
		label: "Android Studio",
		kind: "editor",
		macBundles: ["Android Studio.app"],
		winPaths: (env) => [
			...(env.ProgramFiles
				? [win32.join(env.ProgramFiles, "Android", "Android Studio", "bin", "studio64.exe")]
				: []),
		],
		cliCommands: ["studio"],
	},
	{
		id: "intellij-idea",
		label: "IntelliJ IDEA",
		kind: "editor",
		macBundles: ["IntelliJ IDEA.app", "IntelliJ IDEA CE.app"],
		cliCommands: ["idea"],
	},
	{
		id: "webstorm",
		label: "WebStorm",
		kind: "editor",
		macBundles: ["WebStorm.app"],
		cliCommands: ["webstorm"],
	},
	{
		id: "pycharm",
		label: "PyCharm",
		kind: "editor",
		macBundles: ["PyCharm.app", "PyCharm CE.app"],
		cliCommands: ["pycharm"],
	},
	{
		id: "goland",
		label: "GoLand",
		kind: "editor",
		macBundles: ["GoLand.app"],
		cliCommands: ["goland"],
	},
	{
		id: "rustrover",
		label: "RustRover",
		kind: "editor",
		macBundles: ["RustRover.app"],
		cliCommands: ["rustrover"],
	},
	{
		id: "ghostty",
		label: "Ghostty",
		kind: "terminal",
		macBundles: ["Ghostty.app"],
		cliCommands: ["ghostty"],
		buildCliArgs: (targetPath) => [`--working-directory=${targetPath}`],
	},
	{
		id: "iterm2",
		label: "iTerm2",
		kind: "terminal",
		macBundles: ["iTerm.app"],
	},
	{
		id: "warp",
		label: "Warp",
		kind: "terminal",
		macBundles: ["Warp.app"],
	},
	{
		id: "kitty",
		label: "kitty",
		kind: "terminal",
		macBundles: ["kitty.app"],
		cliCommands: ["kitty"],
		buildCliArgs: (targetPath) => ["--directory", targetPath],
	},
	{
		id: "alacritty",
		label: "Alacritty",
		kind: "terminal",
		macBundles: ["Alacritty.app"],
		cliCommands: ["alacritty"],
		buildCliArgs: (targetPath) => ["--working-directory", targetPath],
	},
	{
		id: "wezterm",
		label: "WezTerm",
		kind: "terminal",
		macBundles: ["WezTerm.app"],
		cliCommands: ["wezterm"],
		buildCliArgs: (targetPath) => ["start", "--cwd", targetPath],
	},
	{
		id: "windows-terminal",
		label: "Windows Terminal",
		kind: "terminal",
		winPaths: (env) => [
			...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "wt.exe")] : []),
		],
		cliCommands: ["wt"],
		buildCliArgs: (targetPath) => ["-d", targetPath],
	},
	{
		id: "macos-terminal",
		label: "Terminal",
		kind: "terminal",
		macSystemBundles: ["/System/Applications/Utilities/Terminal.app"],
	},
];

export function findExternalAppDefinition(id: string): ExternalAppCatalogDefinition | undefined {
	return EXTERNAL_APP_CATALOG.find((item) => item.id === id);
}

export interface ExternalAppsServiceDeps {
	readonly platform?: NodeJS.Platform;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly homedir?: () => string;
	readonly now?: () => number;
	readonly resolvePathEnv?: () => Promise<string>;
	readonly pathExists?: (candidate: string) => Promise<boolean>;
	readonly canExecute?: (candidate: string) => Promise<boolean>;
	readonly isDirectory?: (candidate: string) => Promise<boolean>;
	readonly launchPlan?: (plan: ExternalAppLaunchPlan) => Promise<void>;
}

export interface ExternalAppsService {
	list(options?: { readonly forceRefresh?: boolean }): Promise<readonly DetectedExternalApp[]>;
	open(request: OpenExternalAppRequest): Promise<OpenExternalAppResult>;
	invalidate(): void;
}

function uniquePathDirectories(pathValue: string, platform: NodeJS.Platform): readonly string[] {
	const sep = platform === "win32" ? ";" : delimiter;
	const seen = new Set<string>();
	const result: string[] = [];
	for (const part of pathValue.split(sep)) {
		const trimmed = part.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		result.push(trimmed);
	}
	return result;
}

function expandExecutableNames(names: readonly string[], platform: NodeJS.Platform): readonly string[] {
	if (platform !== "win32") return names;
	return names.flatMap((name) => [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name]);
}

function defaultPathExists(): (candidate: string) => Promise<boolean> {
	return async (candidate) => {
		try {
			await access(candidate, constants.F_OK);
			return true;
		} catch {
			return false;
		}
	};
}

function defaultCanExecute(platform: NodeJS.Platform): (candidate: string) => Promise<boolean> {
	return async (candidate) => {
		try {
			if (platform === "win32") {
				const info = await stat(candidate);
				return info.isFile();
			}
			await access(candidate, constants.X_OK);
			return true;
		} catch {
			return false;
		}
	};
}

async function defaultIsDirectory(candidate: string): Promise<boolean> {
	try {
		return (await stat(candidate)).isDirectory();
	} catch {
		return false;
	}
}

function defaultLaunchPlan(plan: ExternalAppLaunchPlan): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		let settled = false;
		const child = spawn(plan.command, [...plan.args], {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
			shell: plan.useWindowsShell === true,
		});
		const finish = (cb: () => void): void => {
			if (settled) return;
			settled = true;
			cb();
		};
		child.once("error", (err) => finish(() => reject(err)));
		child.once("spawn", () => {
			child.unref();
			finish(resolve);
		});
	});
}

function macBundleCandidates(bundleName: string, userHome: string): readonly string[] {
	return [posix.join("/Applications", bundleName), posix.join(userHome, "Applications", bundleName)];
}

export function createExternalAppsService(deps: ExternalAppsServiceDeps = {}): ExternalAppsService {
	const platform = deps.platform ?? process.platform;
	const env = deps.env ?? process.env;
	const getHomeDir = deps.homedir ?? homedir;
	const now = deps.now ?? Date.now;
	const resolvePathEnv = deps.resolvePathEnv ?? (() => resolveLoginShellPathAsync());
	const pathExists = deps.pathExists ?? defaultPathExists();
	const canExecute = deps.canExecute ?? defaultCanExecute(platform);
	const isDirectory = deps.isDirectory ?? defaultIsDirectory;
	const executeLaunchPlan = deps.launchPlan ?? defaultLaunchPlan;

	type ResolvedLauncher =
		| {
				readonly kind: "cli";
				readonly executable: string;
				readonly buildArgs?: (targetPath: string, executable: string) => readonly string[];
		  }
		| {
				readonly kind: "mac-bundle";
				readonly bundlePath: string;
		  };

	let cached: {
		readonly expiresAt: number;
		readonly apps: readonly DetectedExternalApp[];
		readonly launchers: ReadonlyMap<ExternalAppId, ResolvedLauncher>;
	} | null = null;
	let inFlight: Promise<{
		readonly apps: readonly DetectedExternalApp[];
		readonly launchers: ReadonlyMap<ExternalAppId, ResolvedLauncher>;
	}> | null = null;

	async function resolveEntryLauncher(
		def: ExternalAppCatalogDefinition,
		directories: readonly string[],
		userHome: string,
	): Promise<ResolvedLauncher | null> {
		if (platform === "darwin") {
			if (def.macBundledClis) {
				for (const bundled of def.macBundledClis) {
					for (const bundleRoot of macBundleCandidates(bundled.bundle, userHome)) {
						const cliPath = posix.join(bundleRoot, bundled.relativeCli);
						if (await canExecute(cliPath)) {
							return {
								kind: "cli",
								executable: cliPath,
								buildArgs: bundled.buildArgs
									? (targetPath) => bundled.buildArgs!(targetPath)
									: def.buildCliArgs,
							};
						}
					}
				}
			}
			const bundlePaths = [
				...(def.macBundles?.flatMap((bundle) => macBundleCandidates(bundle, userHome)) ?? []),
				...(def.macSystemBundles ?? []),
			];
			for (const bundlePath of bundlePaths) {
				if (await pathExists(bundlePath)) {
					return { kind: "mac-bundle", bundlePath };
				}
			}
		}

		if (platform === "win32" && def.winPaths) {
			for (const winExe of def.winPaths(env)) {
				if (await canExecute(winExe)) {
					return {
						kind: "cli",
						executable: winExe,
						buildArgs: def.buildCliArgs,
					};
				}
			}
		}

		if (def.cliCommands && def.cliCommands.length > 0 && directories.length > 0) {
			if (platform === "win32" && def.id === "windows-terminal" && directories.length === 0) {
				return null;
			}
			if (platform !== "win32" && def.id === "windows-terminal") {
				return null;
			}
			const joinPath = platform === "win32" ? win32.join : posix.join;
			const names = expandExecutableNames(def.cliCommands, platform);
			const candidates: string[] = [];
			for (const name of names) {
				for (const dir of directories) {
					candidates.push(joinPath(dir, name));
				}
			}
			const checks = await Promise.all(candidates.map((candidate) => canExecute(candidate)));
			const idx = checks.findIndex(Boolean);
			if (idx >= 0 && candidates[idx]) {
				return {
					kind: "cli",
					executable: candidates[idx]!,
					buildArgs: def.buildCliArgs,
				};
			}
		}

		return null;
	}

	async function scanAll(): Promise<{
		readonly apps: readonly DetectedExternalApp[];
		readonly launchers: ReadonlyMap<ExternalAppId, ResolvedLauncher>;
	}> {
		const pathEnv = await resolvePathEnv();
		const directories = uniquePathDirectories(pathEnv, platform);
		const userHome = getHomeDir();

		const resolved = await Promise.all(
			EXTERNAL_APP_CATALOG.map(async (def) => ({
				def,
				launcher: await resolveEntryLauncher(def, directories, userHome),
			})),
		);

		const apps: DetectedExternalApp[] = [];
		const launchers = new Map<ExternalAppId, ResolvedLauncher>();
		for (const item of resolved) {
			if (!item.launcher) continue;
			apps.push({
				id: item.def.id,
				label: item.def.label,
				kind: item.def.kind,
			});
			launchers.set(item.def.id, item.launcher);
		}
		cached = {
			expiresAt: now() + DETECT_CACHE_TTL_MS,
			apps,
			launchers,
		};
		return { apps, launchers };
	}

	async function ensureDetected(forceRefresh = false) {
		if (!forceRefresh && cached && now() < cached.expiresAt) {
			return cached;
		}
		if (!forceRefresh && inFlight) {
			return inFlight;
		}
		const pending = scanAll().finally(() => {
			if (inFlight === pending) inFlight = null;
		});
		inFlight = pending;
		return pending;
	}

	function buildPlan(launcher: ResolvedLauncher, targetPath: string): ExternalAppLaunchPlan {
		if (launcher.kind === "mac-bundle") {
			return {
				command: "/usr/bin/open",
				args: ["-a", launcher.bundlePath, targetPath],
			};
		}
		const args = launcher.buildArgs ? launcher.buildArgs(targetPath, launcher.executable) : [targetPath];
		const useWindowsShell = platform === "win32" && /\.(?:cmd|bat)$/i.test(launcher.executable);
		return {
			command: launcher.executable,
			args,
			...(useWindowsShell ? { useWindowsShell: true } : {}),
		};
	}

	return {
		async list(options) {
			const snapshot = await ensureDetected(options?.forceRefresh === true);
			return snapshot.apps;
		},

		async open(request) {
			const targetPath = request.targetPath?.trim();
			const isValidAbsolute =
				Boolean(targetPath) &&
				!isSshProjectUri(targetPath) &&
				(platform === "win32" ? win32.isAbsolute(targetPath) : isAbsolute(targetPath));
			if (!isValidAbsolute) {
				return { ok: false, error: "Target path must be a local absolute path" };
			}
			if (!(await isDirectory(targetPath))) {
				return { ok: false, error: "Target directory does not exist" };
			}

			let snapshot = await ensureDetected(false);
			let launcher = snapshot.launchers.get(request.appId);
			if (!launcher) {
				snapshot = await ensureDetected(true);
				launcher = snapshot.launchers.get(request.appId);
			}
			if (!launcher) {
				return { ok: false, error: `Application not available: ${request.appId}` };
			}

			try {
				await executeLaunchPlan(buildPlan(launcher, targetPath));
				return { ok: true };
			} catch (err) {
				return {
					ok: false,
					error: err instanceof Error ? err.message : String(err),
				};
			}
		},

		invalidate() {
			cached = null;
		},
	};
}
