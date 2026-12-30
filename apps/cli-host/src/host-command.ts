import { writeSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { ActionRpcError, createHostRpcClient, readActionRpcEndpoint } from "@vetta/action-rpc";

export type HostCommand =
	| { readonly type: "help" }
	| { readonly type: "error"; readonly code: string; readonly exitCode: number; readonly message: string }
	| { readonly type: "call"; readonly command: string; readonly input: Record<string, unknown> };

const HELP_TEXT = `penguin host command line interface

Usage:
  vetta host status [--cwd <dir>]
  vetta host worktree list [--cwd <dir>]
  vetta host worktree status [--cwd <dir>]
  vetta host worktree create [--branch <name>] [--base <ref>] [--cwd <dir>]
  vetta host worktree remove <worktree-path> [--force] [--skip-archive]
  vetta host terminal list [--cwd <dir>]
  vetta host terminal read <terminal-id> [--lines <n>]
  vetta host terminal send <terminal-id> <text> [--no-newline]
  vetta host ports [--cwd <dir>]
  vetta host browser open <url> [--cwd <dir>]
  vetta host -h | --help

Description:
  Coordinate workspace worktrees, hosted PTY terminals, local dev ports, and
  the built-in preview browser of the running penguin Desktop app from any
  hosted terminal or external CLI agent (Claude Code, Codex, Grok, Cursor, etc.).

Output:
  stdout contains one JSON object:
    {"ok":true,"result":...}
    {"ok":false,"error":{"code":"...","message":"..."}}

Exit codes:
  0  Success or help displayed.
  2  Invalid command line arguments.
  3  Running Desktop host RPC server not found or unreachable.
  4  Host RPC execution error.
`;

function writeJson(response: unknown): void {
	writeSync(1, `${JSON.stringify(response)}\n`);
}

function argumentError(message: string): Extract<HostCommand, { type: "error" }> {
	return {
		type: "error",
		code: "ARGUMENT_ERROR",
		exitCode: 2,
		message,
	};
}

function resolveTargetCwd(explicitCwd?: string): string {
	const base = explicitCwd?.trim() || process.env.VETTA_HOST_CWD?.trim() || process.cwd();
	return resolve(base);
}

function formatParseError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function parseCwdOnly(args: string[], commandName: string): HostCommand {
	try {
		const parsed = parseArgs({
			args,
			allowPositionals: true,
			options: { cwd: { type: "string" } },
			strict: true,
		});
		if (parsed.positionals.length > 0) {
			return argumentError(`Unexpected argument: ${parsed.positionals[0]}`);
		}
		return {
			type: "call",
			command: commandName,
			input: { cwd: resolveTargetCwd(parsed.values.cwd) },
		};
	} catch (error) {
		return argumentError(formatParseError(error));
	}
}

function parseWorktreeSubcommand(args: string[]): HostCommand {
	const sub = args[0];
	if (!sub || sub === "-h" || sub === "--help") return { type: "help" };
	const rest = args.slice(1);

	if (sub === "list") return parseCwdOnly(rest, "worktree.list");
	if (sub === "status") return parseCwdOnly(rest, "worktree.status");

	if (sub === "create") {
		try {
			const parsed = parseArgs({
				args: rest,
				allowPositionals: true,
				options: {
					branch: { type: "string", short: "b" },
					base: { type: "string" },
					cwd: { type: "string" },
				},
				strict: true,
			});
			if (parsed.positionals.length > 0) {
				return argumentError(`Unexpected argument: ${parsed.positionals[0]}`);
			}
			return {
				type: "call",
				command: "worktree.create",
				input: {
					cwd: resolveTargetCwd(parsed.values.cwd),
					...(parsed.values.branch ? { branch: parsed.values.branch } : {}),
					...(parsed.values.base ? { startPoint: parsed.values.base } : {}),
				},
			};
		} catch (error) {
			return argumentError(formatParseError(error));
		}
	}

	if (sub === "remove") {
		try {
			const parsed = parseArgs({
				args: rest,
				allowPositionals: true,
				options: {
					force: { type: "boolean", short: "f" },
					"skip-archive": { type: "boolean" },
				},
				strict: true,
			});
			const [target, extra] = parsed.positionals;
			if (!target) return argumentError("Missing <worktree-path>");
			if (extra !== undefined) return argumentError(`Unexpected argument: ${extra}`);
			return {
				type: "call",
				command: "worktree.remove",
				input: {
					worktreePath: resolve(target),
					force: parsed.values.force === true,
					skipArchive: parsed.values["skip-archive"] === true,
				},
			};
		} catch (error) {
			return argumentError(formatParseError(error));
		}
	}

	return argumentError(`Unknown worktree subcommand: ${sub}`);
}

function parseTerminalSubcommand(args: string[]): HostCommand {
	const sub = args[0];
	if (!sub || sub === "-h" || sub === "--help") return { type: "help" };
	const rest = args.slice(1);

	if (sub === "list") {
		try {
			const parsed = parseArgs({
				args: rest,
				allowPositionals: true,
				options: {
					cwd: { type: "string" },
					all: { type: "boolean" },
				},
				strict: true,
			});
			if (parsed.positionals.length > 0) {
				return argumentError(`Unexpected argument: ${parsed.positionals[0]}`);
			}
			const cwd = parsed.values.all ? undefined : parsed.values.cwd ? resolve(parsed.values.cwd) : undefined;
			return {
				type: "call",
				command: "terminal.list",
				input: cwd ? { cwd } : {},
			};
		} catch (error) {
			return argumentError(formatParseError(error));
		}
	}

	if (sub === "read") {
		try {
			const parsed = parseArgs({
				args: rest,
				allowPositionals: true,
				options: {
					lines: { type: "string", short: "n" },
				},
				strict: true,
			});
			const [terminalId, extra] = parsed.positionals;
			if (!terminalId) return argumentError("Missing <terminal-id>");
			if (extra !== undefined) return argumentError(`Unexpected argument: ${extra}`);
			let maxLines: number | undefined;
			if (parsed.values.lines !== undefined) {
				const num = Number.parseInt(parsed.values.lines, 10);
				if (!Number.isFinite(num) || num <= 0) {
					return argumentError("--lines must be a positive integer");
				}
				maxLines = num;
			}
			return {
				type: "call",
				command: "terminal.read",
				input: {
					terminalId,
					...(maxLines !== undefined ? { maxLines } : {}),
				},
			};
		} catch (error) {
			return argumentError(formatParseError(error));
		}
	}

	if (sub === "send") {
		try {
			const parsed = parseArgs({
				args: rest,
				allowPositionals: true,
				options: {
					"no-newline": { type: "boolean" },
				},
				strict: true,
			});
			const [terminalId, text, extra] = parsed.positionals;
			if (!terminalId) return argumentError("Missing <terminal-id>");
			if (text === undefined) return argumentError("Missing <text>");
			if (extra !== undefined) return argumentError(`Unexpected argument: ${extra}`);
			return {
				type: "call",
				command: "terminal.send",
				input: {
					terminalId,
					text,
					appendNewline: parsed.values["no-newline"] !== true,
				},
			};
		} catch (error) {
			return argumentError(formatParseError(error));
		}
	}

	return argumentError(`Unknown terminal subcommand: ${sub}`);
}

function parseBrowserSubcommand(args: string[]): HostCommand {
	const sub = args[0];
	if (!sub || sub === "-h" || sub === "--help") return { type: "help" };
	const rest = args.slice(1);

	if (sub === "open") {
		try {
			const parsed = parseArgs({
				args: rest,
				allowPositionals: true,
				options: {
					cwd: { type: "string" },
				},
				strict: true,
			});
			const [url, extra] = parsed.positionals;
			if (!url) return argumentError("Missing <url>");
			if (extra !== undefined) return argumentError(`Unexpected argument: ${extra}`);
			return {
				type: "call",
				command: "browser.open",
				input: {
					url,
					cwd: resolveTargetCwd(parsed.values.cwd),
				},
			};
		} catch (error) {
			return argumentError(formatParseError(error));
		}
	}

	return argumentError(`Unknown browser subcommand: ${sub}`);
}

export function parseHostCommand(args: string[]): HostCommand | undefined {
	if (args[0] !== "host") return undefined;
	const subcommand = args[1];
	if (subcommand === undefined || subcommand === "-h" || subcommand === "--help") {
		return { type: "help" };
	}

	const rest = args.slice(2);
	switch (subcommand) {
		case "status":
			return parseCwdOnly(rest, "status");
		case "worktree":
			return parseWorktreeSubcommand(rest);
		case "terminal":
			return parseTerminalSubcommand(rest);
		case "ports":
			return parseCwdOnly(rest, "ports.list");
		case "browser":
			return parseBrowserSubcommand(rest);
		default:
			return argumentError(`Unknown host subcommand: ${subcommand}`);
	}
}

function isConnectionError(error: unknown): boolean {
	return error instanceof Error && (error.message.includes("ECONNREFUSED") || error.message.includes("fetch failed"));
}

export async function runHostCommand(command: HostCommand): Promise<number> {
	if (command.type === "help") {
		writeSync(1, HELP_TEXT);
		return 0;
	}
	if (command.type === "error") {
		writeJson({ ok: false, error: { code: command.code, message: command.message } });
		return command.exitCode;
	}

	try {
		const client = createHostRpcClient(await readActionRpcEndpoint());
		const result = await client.call(command.command, command.input);
		writeJson({ ok: true, result });
		return 0;
	} catch (error) {
		if (error instanceof ActionRpcError) {
			writeJson({ ok: false, error: { code: error.code, message: error.message } });
			return error.code === "ACTION_RPC_UNREACHABLE" ? 3 : 4;
		}
		const message = error instanceof Error ? error.message : String(error);
		const code = isConnectionError(error) ? "HOST_SERVER_UNREACHABLE" : "HOST_SERVER_NOT_FOUND";
		writeJson({ ok: false, error: { code, message } });
		return 3;
	}
}
