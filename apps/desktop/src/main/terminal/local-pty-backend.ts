import { accessSync, constants, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import type * as NodePty from "@lydell/node-pty";
import { ACTION_RPC_ENDPOINT_FILE_ENV } from "@vetta/action-rpc";
import { getAgentDir } from "@vetta/coding-agent/config";
import { applyLaunchEnvironmentOverlay } from "../agent-accounts/routing.js";
import { whenPathFixed } from "../fix-path.js";
import { getLocalRpcServerEndpointFilePath } from "../local-rpc/endpoint-file.js";
import { getAppLogger } from "../logger.js";
import { createTerminalEnvironment, resolveTerminalShellAsync } from "./resolve-terminal-shell.js";
import type {
	OpenTerminalBackendOptions,
	TerminalBackend,
	TerminalBackendFactory,
	TerminalExitEvent,
} from "./terminal-backend.js";

/**
 * 指定命令启动失败：可执行文件找不到。
 * 和「进程已经起来、随后以非 0 退出」分开——后者走 {@link TerminalBackend.onExit}。
 * 文件在、但没有执行权限，是另一种错误，不用这个类型。
 */
export class LocalPtyCommandError extends Error {
	readonly code = "ENOENT" as const;
	readonly file: string;

	constructor(file: string) {
		super(`Executable not found: ${file}`);
		this.name = "LocalPtyCommandError";
		this.file = file;
	}
}

export interface TerminalEnvironmentOverlay {
	readonly env: Readonly<Record<string, string>>;
	readonly unsetKeys?: readonly string[];
}

export interface LocalPtyBackendFactoryOptions {
	/** 打开本地终端时按工作区解析账号与 Profile 环境变量补丁。 */
	readonly resolveEnvironmentOverlay?: (
		cwd: string,
	) => Promise<TerminalEnvironmentOverlay | null> | TerminalEnvironmentOverlay | null;
}

export interface OpenLocalPtyCommandOptions {
	/** 绝对路径，或可在本次环境变量 PATH 里解析到的可执行文件名。 */
	readonly file: string;
	/** 原样作为 argv，不经过 shell。 */
	readonly args?: readonly string[];
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	/** 覆盖在终端环境之上；调用方显式给出的键优先。 */
	readonly env?: Readonly<Record<string, string>>;
	/** 在合并 `env` 之前需要从继承环境里剥离的环境变量名（如冲突的 OAuth Token / API Key）。 */
	readonly unsetEnvKeys?: readonly string[];
}

export interface LocalPtyBackendFactory extends TerminalBackendFactory {
	openCommand(options: OpenLocalPtyCommandOptions): Promise<TerminalBackend>;
}

const log = getAppLogger("terminal");

type NodePtyModule = typeof NodePty;

/**
 * node-pty 是原生模块，且真正的 pty.node 在按平台+架构拆分的包里。
 * 懒加载而不是顶层 import：某个平台缺预编译二进制时，应用仍应正常启动，只是终端不可用
 * ——这条降级路径从第一天就要有，否则一个平台的缺包会变成整个应用起不来。
 */
let cached: { module: NodePtyModule } | { error: Error } | undefined;

function loadNodePty(): NodePtyModule {
	if (cached && "module" in cached) return cached.module;
	if (cached && "error" in cached) throw cached.error;
	try {
		const require = createRequire(import.meta.url);
		const module = require("@lydell/node-pty") as NodePtyModule;
		cached = { module };
		return module;
	} catch (cause) {
		const error = cause instanceof Error ? cause : new Error(String(cause));
		cached = { error };
		log.warn(`local pty unavailable: ${error.message}`);
		throw error;
	}
}

export interface LocalPtyAvailability {
	readonly available: boolean;
	readonly reason?: string;
}

export function probeLocalPty(): LocalPtyAvailability {
	try {
		loadNodePty();
		return { available: true };
	} catch (error) {
		return { available: false, reason: error instanceof Error ? error.message : String(error) };
	}
}

/** 仅供测试重置探测缓存。 */
export function resetLocalPtyProbeForTests(): void {
	cached = undefined;
}

class LocalPtyBackend implements TerminalBackend {
	private readonly startupProcess: string;

	constructor(
		private readonly pty: NodePty.IPty,
		startupProcess: string,
	) {
		this.startupProcess = startupProcess;
	}

	write(data: string): void {
		this.pty.write(data);
	}

	resize(cols: number, rows: number): void {
		this.pty.resize(cols, rows);
	}

	foregroundProcess(): string | undefined {
		// node-pty 报的是前台进程标题；与启动 shell 同名时说明没有别的东西在跑。
		const current = this.pty.process;
		if (!current || current === this.startupProcess) return undefined;
		return current;
	}

	kill(): void {
		hangUpPty(this.pty);
	}

	onData(listener: (chunk: string) => void): () => void {
		const subscription = this.pty.onData(listener);
		return () => subscription.dispose();
	}

	onExit(listener: (event: TerminalExitEvent) => void): () => void {
		const subscription = this.pty.onExit(({ exitCode, signal }) => listener({ exitCode, signal }));
		return () => subscription.dispose();
	}
}

/**
 * {@link hangUpPty} 只需要这两个方法，单测不必造一个完整的 IPty。
 *
 * `destroy` 可选：它在 node-pty 的 Unix/Windows 两个实现上都有，却没写进导出的 `IPty`
 * 接口，所以这里按「可能没有」处理，而不是断言它一定在。
 */
export interface HangUpTarget {
	kill(signal?: string): void;
	destroy?: () => void;
}

/**
 * 收掉一个 pty，两步缺一不可。
 *
 * 1. SIGHUP 给 shell：shell 收到后会把 SIGHUP 转给自己作业表里的进程，再自己退出。
 *    正常情况下 dev server 就是这样停下来的。
 * 2. 关掉 pty 主端：shell 卡住、或者作业已经脱离了 shell 的作业表时没人转发，此时内核会
 *    直接把 SIGHUP 发给 pty 的**前台进程组**——用户 `npm run dev` 起的那个 node 正在
 *    那个进程组里。
 *
 * node-pty 的 `kill()` 只做第一步，主端一直开着；`destroy()` 做第二步，但它把补发的
 * SIGHUP 挂在 socket 的 close 回调上，而退出路径上紧跟着就是 `app.exit(0)`，那个回调
 * 不一定还有机会跑。所以这里两步都自己来，且顺序是先同步发信号再关主端。
 *
 * 任一步失败都不影响另一步：进程可能已经自己走了。
 */
export function hangUpPty(target: HangUpTarget): void {
	try {
		target.kill("SIGHUP");
	} catch {
		// 进程已经退出，pid 不存在。
	}
	try {
		target.destroy?.();
	} catch {
		// 主端已经关了。
	}
}

function isRegularFile(candidate: string): boolean {
	try {
		return statSync(candidate).isFile();
	} catch {
		return false;
	}
}

function canExecute(candidate: string): boolean {
	if (process.platform === "win32") return true;
	try {
		accessSync(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function isExecutableFile(candidate: string): boolean {
	return isRegularFile(candidate) && canExecute(candidate);
}

function commandCandidates(file: string, dir: string, env: Record<string, string>): readonly string[] {
	const bare = join(dir, file);
	if (process.platform !== "win32") return [bare];
	const extensions = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((ext) => ext !== "");
	if (extensions.some((ext) => file.toLowerCase().endsWith(ext.toLowerCase()))) return [bare];
	return [bare, ...extensions.map((ext) => join(dir, `${file}${ext}`))];
}

/** 路径形式必须本身可执行；纯文件名只在本次环境的 PATH 里找，找不到就拒绝启动。 */
function resolveCommandFile(file: string, env: Record<string, string>): string {
	if (file.includes("/") || file.includes("\\")) {
		if (!isRegularFile(file)) throw new LocalPtyCommandError(file);
		if (!canExecute(file)) throw new Error(`Not executable: ${file}`);
		return file;
	}
	const pathValue = env.PATH ?? env.Path ?? "";
	for (const dir of pathValue.split(delimiter)) {
		if (dir === "") continue;
		for (const candidate of commandCandidates(file, dir, env)) {
			if (isExecutableFile(candidate)) return candidate;
		}
	}
	throw new LocalPtyCommandError(file);
}

export function augmentHostCliEnvironment(
	baseEnv: Record<string, string>,
	cwd: string,
	callerOverrodePath: boolean,
): Record<string, string> {
	const result: Record<string, string> = { ...baseEnv };
	if (!callerOverrodePath) {
		const agentBinDir = join(getAgentDir(), "bin");
		if (existsSync(agentBinDir)) {
			const pathKey = Object.keys(result).find((k) => k.toLowerCase() === "path") ?? "PATH";
			const currentPath = result[pathKey] ?? "";
			const segments = currentPath.split(delimiter).filter(Boolean);
			if (!segments.includes(agentBinDir)) {
				result[pathKey] = [...segments, agentBinDir].join(delimiter);
			}
		}
	}
	result.VETTA_HOST ??= "1";
	result.VETTA_HOST_CWD ??= cwd;
	result[ACTION_RPC_ENDPOINT_FILE_ENV] ??= getLocalRpcServerEndpointFilePath();
	return result;
}

function commandEnvironment(
	cwd: string,
	overrides: Readonly<Record<string, string>> | undefined,
	unsetEnvKeys?: readonly string[],
): Record<string, string> {
	const callerOverrodePath = Boolean(overrides && ("PATH" in overrides || "Path" in overrides));
	const merged = applyLaunchEnvironmentOverlay(createTerminalEnvironment(), {
		env: overrides ?? {},
		unsetKeys: unsetEnvKeys ?? [],
	});
	return augmentHostCliEnvironment(merged, cwd, callerOverrodePath);
}

export interface SpawnLocalPtyOptions {
	readonly file: string;
	readonly args: readonly string[];
	/** pty 的宿主进程工作目录（必须是 Windows 路径）。远端目录由命令自己 `cd` 或 `--cd` 处理。 */
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	readonly env?: Record<string, string>;
}

/**
 * 在本地 pty 里起一个进程。
 *
 * 本机终端与 WSL 终端共用这一层：两者都是「本机 spawn 一个程序 + ConPTY 提供 tty」，
 * 区别只在文件名与参数。
 */
export function spawnLocalPty(options: SpawnLocalPtyOptions): TerminalBackend {
	const pty = loadNodePty();
	const callerOverrodePath = Boolean(options.env && ("PATH" in options.env || "Path" in options.env));
	const env = augmentHostCliEnvironment(options.env ?? createTerminalEnvironment(), options.cwd, callerOverrodePath);
	const spawned = pty.spawn(options.file, [...options.args], {
		cwd: options.cwd,
		cols: options.cols,
		rows: options.rows,
		env,
		name: "xterm-256color",
	});
	return new LocalPtyBackend(spawned, spawned.process);
}

export function createLocalPtyBackendFactory(
	factoryOptions: LocalPtyBackendFactoryOptions = {},
): LocalPtyBackendFactory {
	return {
		async open(options: OpenTerminalBackendOptions): Promise<TerminalBackend> {
			const shell = await resolveTerminalShellAsync({ customShellPath: options.shellPath });
			let env = createTerminalEnvironment();
			if (factoryOptions.resolveEnvironmentOverlay) {
				try {
					const overlay = await factoryOptions.resolveEnvironmentOverlay(options.cwd);
					if (overlay) {
						env = applyLaunchEnvironmentOverlay(env, {
							env: overlay.env,
							unsetKeys: overlay.unsetKeys ?? [],
						});
					}
				} catch (error) {
					log.warn("failed to resolve workspace account environment overlay for local terminal", error);
				}
			}
			return spawnLocalPty({
				file: shell.file,
				args: shell.args,
				cwd: options.cwd,
				cols: options.cols,
				rows: options.rows,
				env,
			});
		},

		async openCommand(options: OpenLocalPtyCommandOptions): Promise<TerminalBackend> {
			const pty = loadNodePty();
			let env = commandEnvironment(options.cwd, options.env, options.unsetEnvKeys);
			let file: string;
			try {
				file = resolveCommandFile(options.file, env);
			} catch (error) {
				const callerOverrodePath = Boolean(options.env && ("PATH" in options.env || "Path" in options.env));
				if (
					!(error instanceof LocalPtyCommandError) ||
					callerOverrodePath ||
					options.file.includes("/") ||
					options.file.includes("\\")
				) {
					throw error;
				}
				// 冷启动极早期登录 shell PATH 可能尚未写回 process.env：等待单飞修复完成后再解析一次。
				await whenPathFixed();
				env = commandEnvironment(options.cwd, options.env, options.unsetEnvKeys);
				file = resolveCommandFile(options.file, env);
			}
			const spawned = pty.spawn(file, [...(options.args ?? [])], {
				cwd: options.cwd,
				cols: options.cols,
				rows: options.rows,
				env,
				name: "xterm-256color",
			});
			return new LocalPtyBackend(spawned, spawned.process);
		},
	};
}
