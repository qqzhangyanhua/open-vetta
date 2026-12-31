import { tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import type { ActionCliCommand } from "./action-command.js";
import { parseActionCliCommand, runActionCliCommand } from "./action-command.js";
import { parseAgentRpcCommand, runAgentRpcCommand } from "./agent-rpc-command.js";
import type { HelpCliCommand } from "./help-command.js";
import { parseHelpCliCommand, runHelpCliCommand } from "./help-command.js";
import type { OcrCliCommand } from "./ocr-command.js";
import { parseOcrCliCommand, runOcrCliCommand } from "./ocr-command.js";
import type { PdfCliCommand } from "./pdf-command.js";
import { parsePdfCliCommand, runPdfCliCommand } from "./pdf-command.js";

// 主进程的无界面一次性模式：main.ts 顶层判定一次，whenReady 里分发后即退出。
// 和各 cli 命令一样不依赖 logger（logger/process-role.ts 在 logger 求值期间就要用这些 parser）。

export type CliMode =
	| { readonly kind: "ocr"; readonly command: OcrCliCommand }
	| { readonly kind: "action"; readonly command: ActionCliCommand }
	| { readonly kind: "pdf"; readonly command: PdfCliCommand }
	| { readonly kind: "help"; readonly command: HelpCliCommand }
	| { readonly kind: "agent-rpc"; readonly args: string[] };

/** 判别顺序 ocr > action > pdf > help > agent-rpc；都不命中时返回 null（GUI 启动）。 */
export function parseCliMode(argv: string[]): CliMode | null {
	// Command-specific parsers run before the top-level help parser so commands
	// like `action -h` and `ocr -h` can render their own help text.
	const ocr = parseOcrCliCommand(argv);
	if (ocr !== null) return { kind: "ocr", command: ocr };
	const action = parseActionCliCommand(argv);
	if (action !== null) return { kind: "action", command: action };
	const pdf = parsePdfCliCommand(argv);
	if (pdf !== null) return { kind: "pdf", command: pdf };
	const help = parseHelpCliCommand(argv);
	if (help !== null) return { kind: "help", command: help };
	const agentRpcArgs = parseAgentRpcCommand(argv);
	if (agentRpcArgs !== null) return { kind: "agent-rpc", args: agentRpcArgs };
	return null;
}

/** CLI 进程的 userData 目录名（位于系统临时目录下）。 */
export function cliUserDataDirName(mode: CliMode, pid: number): string {
	switch (mode.kind) {
		case "ocr":
			return "vetta-ocr-cli";
		case "pdf":
			return "vetta-pdf-cli";
		case "action":
			return `vetta-action-cli-${pid}`;
		case "help":
			return `vetta-help-cli-${pid}`;
		case "agent-rpc":
			return `vetta-agent-rpc-${pid}`;
	}
}

/** ready 之前调用：给 CLI 进程独立的临时 userData 与无界面运行所需的 Chromium 开关。 */
export function configureCliModeProcess(mode: CliMode): void {
	app.setPath("userData", join(tmpdir(), cliUserDataDirName(mode, process.pid)));
	app.commandLine.appendSwitch("disable-gpu");
	app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
	app.commandLine.appendSwitch("disk-cache-size", "0");
	// Linux: the CLI/agent-rpc child is a headless Electron spawned from
	// within the parent Electron (im-gateway → coding-agent-spec bin =
	// process.execPath + --agent-rpc). Chromium's setuid/namespace sandbox
	// frequently fails to initialize for such a nested spawn (no suid
	// chrome-sandbox, restricted unprivileged user namespaces), and
	// `app.whenReady()` then never resolves — the IM host sees a 10s
	// "handshake timed out" with no child stderr because runAgentRpcCommand
	// runs inside whenReady(). The child renders no untrusted web content,
	// so disabling the sandbox here is safe. `disable-dev-shm-usage` avoids
	// the related /dev/shm-too-small hang on minimal Linux setups.
	if (process.platform === "linux") {
		app.commandLine.appendSwitch("no-sandbox");
		app.commandLine.appendSwitch("disable-dev-shm-usage");
	}
	// CLI mode is agent-driven: keep stderr clean of Electron's dev-time
	// security advisories so callers can rely on stderr being structured
	// NDJSON progress + errors only.
	process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = "true";
}

/** agent-rpc 模式的 stdout 只留给 coding-agent 的 RPC NDJSON：console 全部改写到 stderr。 */
export function prepareAgentRpcStdio(): void {
	const writeStderr = (level: string, args: unknown[]) => {
		const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a, null, 0))).join(" ");
		process.stderr.write(`[${level}] ${line}\n`);
	};
	console.log = (...args: unknown[]) => writeStderr("log", args);
	console.info = (...args: unknown[]) => writeStderr("info", args);
	console.warn = (...args: unknown[]) => writeStderr("warn", args);
	console.error = (...args: unknown[]) => writeStderr("error", args);
	console.debug = (...args: unknown[]) => writeStderr("debug", args);
	// Quietly swallow stdin errors so a parent-side EPIPE / ECONNRESET
	// doesn't surface as a Node unhandledException before readline has
	// a chance to attach its own listeners. Deliberately do NOT call
	// resume() here — that would drain bytes the downstream readline
	// expects to read as the handshake line.
	if (process.stdin) {
		process.stdin.on("error", () => {});
	}
}

/** whenReady 之后执行 CLI 命令并以其退出码结束进程。 */
export async function runCliMode(mode: CliMode): Promise<void> {
	switch (mode.kind) {
		case "pdf": {
			const exitCode = await runPdfCliCommand(mode.command);
			// `app.quit()` does not honour `process.exitCode` reliably on macOS —
			// the graceful-quit flow can race with stdio flush and end up reporting
			// 0. Use `app.exit()` for headless one-shot CLI invocations.
			app.exit(exitCode);
			return;
		}
		case "ocr": {
			const exitCode = await runOcrCliCommand(mode.command);
			app.exit(exitCode);
			return;
		}
		case "action": {
			const exitCode = await runActionCliCommand(mode.command);
			app.exit(exitCode);
			return;
		}
		case "help": {
			const exitCode = runHelpCliCommand();
			app.exit(exitCode);
			return;
		}
		case "agent-rpc": {
			const exitCode = await runAgentRpcCommand(mode.args);
			app.exit(exitCode);
			return;
		}
	}
}
