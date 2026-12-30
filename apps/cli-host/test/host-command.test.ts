import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ACTION_RPC_ENDPOINT_FILE_ENV, ActionRpcError, type JsonValue, startLocalRpcServer } from "@vetta/action-rpc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseHostCommand, runHostCommand } from "../src/host-command.js";

describe("vetta host CLI commands", () => {
	let directory: string;
	let endpointPath: string;

	beforeEach(async () => {
		directory = await mkdtemp(join(tmpdir(), "vetta-host-cli-"));
		endpointPath = join(directory, "action-server.json");
		vi.stubEnv(ACTION_RPC_ENDPOINT_FILE_ENV, endpointPath);
		vi.stubEnv("VETTA_HOST_CWD", "/work/from-host-env");
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await rm(directory, { recursive: true, force: true });
	});

	it("parses worktree, terminal, ports, status, and browser subcommands using VETTA_HOST_CWD by default", () => {
		expect(parseHostCommand(["host", "--help"])).toEqual({ type: "help" });

		expect(parseHostCommand(["host", "status"])).toEqual({
			type: "call",
			command: "status",
			input: { cwd: resolve("/work/from-host-env") },
		});

		expect(parseHostCommand(["host", "worktree", "create", "--branch", "feat/x", "--base", "main"])).toEqual({
			type: "call",
			command: "worktree.create",
			input: {
				cwd: resolve("/work/from-host-env"),
				branch: "feat/x",
				startPoint: "main",
			},
		});

		expect(parseHostCommand(["host", "terminal", "read", "term-7", "--lines", "40"])).toEqual({
			type: "call",
			command: "terminal.read",
			input: { terminalId: "term-7", maxLines: 40 },
		});

		expect(parseHostCommand(["host", "terminal", "send", "term-7", "bun test", "--no-newline"])).toEqual({
			type: "call",
			command: "terminal.send",
			input: { terminalId: "term-7", text: "bun test", appendNewline: false },
		});

		expect(parseHostCommand(["host", "browser", "open", "http://localhost:3000"])).toEqual({
			type: "call",
			command: "browser.open",
			input: {
				url: "http://localhost:3000",
				cwd: resolve("/work/from-host-env"),
			},
		});
	});

	it("returns exit code 2 on invalid arguments and 3 when no Desktop host RPC server is running", async () => {
		const badCmd = parseHostCommand(["host", "terminal", "read"]);
		expect(badCmd?.type).toBe("error");
		expect(await runHostCommand(badCmd!)).toBe(2);

		const okCmd = parseHostCommand(["host", "ports"])!;
		expect(await runHostCommand(okCmd)).toBe(3);
	});

	it("executes host RPC calls end-to-end against a local RPC server and maps RPC errors to exit code 4", async () => {
		const calls: Array<{ command: string; input: unknown }> = [];
		const server = await startLocalRpcServer(
			{
				actions: {
					search: async () => [],
					describe: async () => ({}),
					run: async () => ({}),
				},
				host: {
					call: async (command, input): Promise<JsonValue> => {
						calls.push({ command, input });
						if (command === "terminal.read") {
							throw new ActionRpcError("HOST_TERMINAL_NOT_FOUND", "missing terminal");
						}
						return { okFromHost: command };
					},
				},
			},
			{ host: "127.0.0.1", port: 0, token: "host-test-token" },
		);

		try {
			await writeFile(endpointPath, JSON.stringify(server.endpoint), "utf8");

			const openCmd = parseHostCommand([
				"host",
				"browser",
				"open",
				"http://localhost:5173",
				"--cwd",
				"/work/project-a",
			])!;
			expect(await runHostCommand(openCmd)).toBe(0);
			expect(calls[0]).toEqual({
				command: "browser.open",
				input: { url: "http://localhost:5173", cwd: resolve("/work/project-a") },
			});

			const missingTermCmd = parseHostCommand(["host", "terminal", "read", "term-404"])!;
			expect(await runHostCommand(missingTermCmd)).toBe(4);
		} finally {
			await server.close();
		}
	});
});
