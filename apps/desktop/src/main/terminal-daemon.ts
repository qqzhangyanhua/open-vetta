import { createRequire } from "node:module";
import { join } from "node:path";
import type * as NodePty from "@lydell/node-pty";
import { getVettaHomePath } from "@vetta/action-rpc";
import { generateDaemonToken } from "./terminal/daemon-endpoint.js";
import { DEFAULT_DAEMON_IDLE_TIMEOUT_MS, TerminalDaemonServer } from "./terminal/daemon-server.js";

function readArg(flag: string): string | undefined {
	const index = process.argv.indexOf(flag);
	if (index < 0 || index + 1 >= process.argv.length) return undefined;
	return process.argv[index + 1];
}

function loadNodePty(): typeof NodePty {
	const require = createRequire(import.meta.url);
	return require("@lydell/node-pty") as typeof NodePty;
}

async function main(): Promise<void> {
	// 脱离父进程后忽略 SIGHUP，防止桌面端退出或重启时连带中断守护进程。
	if (process.platform !== "win32") {
		process.on("SIGHUP", () => undefined);
	}

	const stateDir = readArg("--state-dir") ?? join(getVettaHomePath(), "desktop-app");
	const rawIdle = readArg("--idle-timeout-ms");
	const parsedIdle = rawIdle !== undefined ? Number.parseInt(rawIdle, 10) : DEFAULT_DAEMON_IDLE_TIMEOUT_MS;
	const idleTimeoutMs = Number.isFinite(parsedIdle) && parsedIdle >= 0 ? parsedIdle : DEFAULT_DAEMON_IDLE_TIMEOUT_MS;

	const nodePty = loadNodePty();
	const server = new TerminalDaemonServer({
		stateDir,
		token: generateDaemonToken(),
		idleTimeoutMs,
		spawnPty: (input) =>
			nodePty.spawn(input.file, [...input.args], {
				cwd: input.cwd,
				cols: input.cols,
				rows: input.rows,
				env: { ...input.env },
				name: "xterm-256color",
			}),
		onIdleShutdown: () => process.exit(0),
	});

	const shutdown = () => {
		void server.stop({ killPtys: true }).finally(() => process.exit(0));
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);

	await server.start();
}

void main().catch((error: unknown) => {
	process.stderr.write(
		`[vetta-terminal-daemon] fatal: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
	);
	process.exit(1);
});
