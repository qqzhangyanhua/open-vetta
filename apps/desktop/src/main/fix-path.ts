import { spawn, spawnSync } from "node:child_process";
import { delimiter } from "node:path";
import { getAppLogger } from "./logger.js";

const log = getAppLogger("fix-path");

// 唯一标记,把 $PATH 从登录 shell 的输出里精确截出来,规避 profile 里的 banner/echo 污染。
const MARKER = "__VETTA_PATH_MARKER__";
const FIX_PATH_TIMEOUT_MS = 5000;

let inFlightFixPath: Promise<void> | null = null;
let fixPathSettled = false;
let cachedLoginShellPath: string | null = null;

function extractAndApplyPath(stdout: string, shell: string): void {
	const start = stdout.indexOf(MARKER);
	const end = stdout.indexOf(MARKER, start + MARKER.length);
	if (start === -1 || end === -1 || end <= start) return;
	const resolved = stdout.slice(start + MARKER.length, end).trim();
	if (!resolved) return;
	cachedLoginShellPath = resolved;

	const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
	const existing = (process.env[pathKey] ?? "").split(delimiter).filter(Boolean);
	const seen = new Set(existing);
	const appended = resolved.split(delimiter).filter((p) => p && !seen.has(p));
	if (appended.length === 0) return;

	process.env[pathKey] = [...existing, ...appended].join(delimiter);
	log.info("PATH fixed from login shell", { shell, added: appended });
}

/**
 * 异步修复 macOS/Linux GUI 进程的 PATH，避免在 `app.whenReady()` 前用 `spawnSync` 阻塞主进程冷启动。
 *
 * 从 Finder/Dock 启动的 GUI 应用不会继承终端 shell 的 PATH,只拿到系统精简 PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin),不含 homebrew(/opt/homebrew/bin)等用户安装路径。
 * 而 coding-agent 的 bash 工具用的是 `bash -c`(非登录非交互),不会 source 任何
 * profile,也补不回这些路径,导致 brew 及一切 brew 安装的命令找不到。
 *
 * 进程级单飞且幂等：启动早期与外部 CLI 探测共享同一次登录 shell 探测，不再重复拉起
 * 多个 `$SHELL -ilc` 竞争冷启动 CPU。失败静默，不影响启动。
 */
export function fixPathAsync(): Promise<void> {
	// Windows GUI 进程能正常继承系统 PATH,无需修复。
	if (process.platform === "win32") {
		fixPathSettled = true;
		return Promise.resolve();
	}
	if (fixPathSettled) return Promise.resolve();
	if (inFlightFixPath) return inFlightFixPath;

	const shell = process.env.SHELL || "/bin/zsh";
	const pending = new Promise<void>((resolve) => {
		let settled = false;
		const done = (): void => {
			if (settled) return;
			settled = true;
			fixPathSettled = true;
			if (inFlightFixPath === pending) inFlightFixPath = null;
			resolve();
		};
		try {
			const child = spawn(shell, ["-ilc", `printf '%s%s%s' '${MARKER}' "$PATH" '${MARKER}'`], {
				// 关掉 stdin,避免交互式 shell 阻塞等待输入。
				stdio: ["ignore", "pipe", "ignore"],
			});
			let stdout = "";
			child.stdout?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				stdout += chunk;
			});
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				log.warn("login shell PATH probe timed out", { shell });
				done();
			}, FIX_PATH_TIMEOUT_MS);
			timer.unref?.();
			child.on("error", (err) => {
				clearTimeout(timer);
				log.warn("fixPathAsync failed", err);
				done();
			});
			child.on("close", (status) => {
				clearTimeout(timer);
				if (status !== 0 || !stdout) {
					log.warn("login shell PATH probe failed", { shell, status });
					done();
					return;
				}
				extractAndApplyPath(stdout, shell);
				done();
			});
		} catch (err) {
			log.warn("fixPathAsync failed", err);
			done();
		}
	});
	inFlightFixPath = pending;
	return pending;
}

/** 等待正在进行的冷启动 PATH 修复完成；若尚未启动或已完成则立即返回。 */
export function whenPathFixed(): Promise<void> {
	return inFlightFixPath ?? Promise.resolve();
}

/**
 * 复用冷启动的单飞登录 shell PATH 结果，避免外部 CLI 探测重复启动第二个 `$SHELL -ilc`。
 * 合并缓存的登录 PATH 与当前进程 PATH（例如托管运行时动态注入的 bin 目录）。
 */
export async function resolveLoginShellPathAsync(env: NodeJS.ProcessEnv = process.env): Promise<string> {
	if (process.platform === "win32") return env.PATH ?? env.Path ?? "";
	if (!fixPathSettled) await fixPathAsync();
	const current = env.PATH ?? env.Path ?? "";
	if (!cachedLoginShellPath) return current;
	const parts: string[] = [];
	const seen = new Set<string>();
	for (const segment of `${cachedLoginShellPath}${delimiter}${current}`.split(delimiter)) {
		if (!segment || seen.has(segment)) continue;
		seen.add(segment);
		parts.push(segment);
	}
	return parts.join(delimiter);
}

/** 仅供测试重置单飞缓存。 */
export function resetFixPathCacheForTests(): void {
	inFlightFixPath = null;
	fixPathSettled = false;
	cachedLoginShellPath = null;
}

/**
 * 同步版本保留供需要阻塞语义的调用方/测试使用；桌面冷启动入口使用 {@link fixPathAsync}。
 */
export function fixPath(): void {
	// Windows GUI 进程能正常继承系统 PATH,无需修复。
	if (process.platform === "win32") return;

	const shell = process.env.SHELL || "/bin/zsh";
	try {
		const res = spawnSync(shell, ["-ilc", `printf '%s%s%s' '${MARKER}' "$PATH" '${MARKER}'`], {
			encoding: "utf-8",
			timeout: FIX_PATH_TIMEOUT_MS,
			// 关掉 stdin,避免交互式 shell 阻塞等待输入。
			stdio: ["ignore", "pipe", "ignore"],
		});
		if (res.status !== 0 || !res.stdout) {
			log.warn("login shell PATH probe failed", { shell, status: res.status });
			return;
		}
		extractAndApplyPath(res.stdout, shell);
	} catch (err) {
		log.warn("fixPath failed", err);
	}
}
