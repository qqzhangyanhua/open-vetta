import { describe, expect, it } from "vitest";
import type { LocalPortsService } from "../local-ports/local-ports-service.js";
import type { TerminalBackend } from "../terminal/terminal-backend.js";
import { TerminalService } from "../terminal/terminal-service.js";
import { createDesktopHostRpcRuntime } from "./host-runtime.js";

function createFakeTerminalBackend(): {
	readonly backend: TerminalBackend;
	readonly emitData: (chunk: string) => void;
	readonly emitExit: (exitCode: number) => void;
	readonly written: string[];
} {
	const dataListeners = new Set<(chunk: string) => void>();
	const exitListeners = new Set<(event: { exitCode: number | null }) => void>();
	const written: string[] = [];
	return {
		written,
		emitData: (chunk) => {
			for (const fn of dataListeners) fn(chunk);
		},
		emitExit: (exitCode) => {
			for (const fn of exitListeners) fn({ exitCode });
		},
		backend: {
			write: (data) => {
				written.push(data);
			},
			resize: () => undefined,
			foregroundProcess: () => "vite",
			kill: () => undefined,
			onData: (fn) => {
				dataListeners.add(fn);
				return () => dataListeners.delete(fn);
			},
			onExit: (fn) => {
				exitListeners.add(fn);
				return () => exitListeners.delete(fn);
			},
		},
	};
}

describe("createDesktopHostRpcRuntime", () => {
	it("coordinates hosted terminals (scoped list, ANSI-stripped tail read, send) and browser preview URLs", async () => {
		const fakeA = createFakeTerminalBackend();
		const fakeB = createFakeTerminalBackend();
		let openIndex = 0;
		const terminalService = new TerminalService({
			probeLocal: () => ({ available: true }),
			newId: () => `term-${++openIndex}`,
			readShellPath: () => undefined,
			localFactory: {
				open: async () => (openIndex === 0 ? fakeA.backend : fakeB.backend),
			},
		});

		await terminalService.open(1, { cwd: "/work/repo/packages/web", cols: 80, rows: 24 });
		await terminalService.open(1, { cwd: "/work/other-project", cols: 80, rows: 24 });

		fakeA.emitData("\u001B[32mVITE v6.0.0\u001B[0m ready in 180 ms\r\n");
		fakeA.emitData("  ➜  Local:   \u001B[36mhttp://localhost:5173/\u001B[0m\r\n");
		fakeA.emitData("line-3\r\n");

		const browserOpened: Array<{ workspaceId: string; url: string }> = [];

		const localPortsStub = {
			scan: async () => ({
				tool: "lsof" as const,
				ports: [
					{
						port: 5173,
						address: "127.0.0.1:5173",
						connectHost: "127.0.0.1",
						protocol: "http" as const,
						pid: 4242,
						processName: "node",
						command: "vite",
						cwd: "/work/repo/packages/web",
						attribution: "cwd" as const,
						advertisedUrl: "http://localhost:5173/",
					},
				],
			}),
			listAdvertisedUrls: () => [
				{
					url: "http://localhost:5173/",
					origin: "http://localhost:5173",
					host: "localhost",
					hostKind: "loopback" as const,
					protocol: "http" as const,
					port: 5173,
					cwd: "/work/repo/packages/web",
					sourceId: "terminal:term-1",
					sourceKind: "terminal" as const,
					lastSeenAt: 1_700_000_000_000,
				},
			],
		} as unknown as LocalPortsService;

		const removedCalls: Array<{ path: string; force: boolean; skipArchive?: boolean }> = [];
		const runtime = createDesktopHostRpcRuntime({
			pid: 9999,
			getTerminals: () => terminalService,
			getLocalPorts: () => localPortsStub,
			openBrowserUrl: (payload) => {
				browserOpened.push(payload);
				return true;
			},
			worktrees: {
				describeProject: async (cwd) => ({
					toplevel: cwd,
					currentBranch: "main",
					branches: ["main"],
					worktrees: [],
					suggestedBranch: "vetta/work-1",
				}),
				describeDetails: async () => [],
				describeSession: async () => null,
				create: async (input) => {
					const worktreePath = `${input.projectCwd}/.vetta/worktrees/${input.branch ?? "auto"}`;
					return {
						worktreePath,
						sessionCwd: worktreePath,
						branch: input.branch ?? "auto",
					};
				},
				copySetupFiles: async () => [".env.local"],
				readSetup: async () => ({
					source: ".vetta/worktrees.json",
					hash: "abc",
					copy: [".env.local"],
					setup: ["bun install"],
					archive: [],
					approved: false,
				}),
				remove: async (worktreePath, force, _projectCwd, _snapshot, options) => {
					removedCalls.push({ path: worktreePath, force, skipArchive: options?.skipArchive });
					return { branchDeleted: true, snapshot: false };
				},
			},
		});

		const ctx = { requestId: "req-1" };

		// Scoped terminal list only returns terminals inside /work/repo
		const listRes = await runtime.call("terminal.list", { cwd: "/work/repo" }, ctx);
		expect(listRes).toEqual({
			terminals: [
				{
					terminalId: "term-1",
					cwd: "/work/repo/packages/web",
					backend: "local",
					busy: true,
					hasExited: false,
					foregroundProcess: "vite",
				},
			],
		});

		// Terminal read strips ANSI codes and honors maxLines
		const readRes = (await runtime.call("terminal.read", { terminalId: "term-1", maxLines: 2 }, ctx)) as {
			text: string;
			truncated: boolean;
		};
		expect(readRes.truncated).toBe(true);
		expect(readRes.text).toBe("line-3\n");

		const fullRead = (await runtime.call("terminal.read", { terminalId: "term-1" }, ctx)) as {
			text: string;
		};
		expect(fullRead.text).toContain("VITE v6.0.0 ready in 180 ms");
		expect(fullRead.text).toContain("http://localhost:5173/");
		expect(fullRead.text).not.toContain("\u001B[");

		// Terminal send appends CR by default
		await runtime.call("terminal.send", { terminalId: "term-1", text: "rs" }, ctx);
		expect(fakeA.written).toEqual(["rs\r"]);

		// Worktree create copies CoW setup files and reports pending setup commands without auto-executing them
		const createdWt = await runtime.call("worktree.create", { cwd: "/work/repo", branch: "feat/host-cli" }, ctx);
		expect(createdWt).toEqual({
			worktreePath: "/work/repo/.vetta/worktrees/feat/host-cli",
			sessionCwd: "/work/repo/.vetta/worktrees/feat/host-cli",
			branch: "feat/host-cli",
			copiedFiles: [".env.local"],
			pendingSetupCommands: ["bun install"],
		});

		// Worktree remove forwards force and skipArchive options accurately
		const removedWt = await runtime.call(
			"worktree.remove",
			{ worktreePath: "/work/repo/.vetta/worktrees/feat/host-cli", force: true, skipArchive: true },
			ctx,
		);
		expect(removedWt).toEqual({
			removed: true,
			worktreePath: "/work/repo/.vetta/worktrees/feat/host-cli",
			branchDeleted: true,
			snapshot: false,
		});
		expect(removedCalls).toEqual([
			{ path: "/work/repo/.vetta/worktrees/feat/host-cli", force: true, skipArchive: true },
		]);

		// Ports scan returns active ports + scanner + advertised URLs
		const portsRes = (await runtime.call("ports.list", { cwd: "/work/repo" }, ctx)) as {
			scanner: string;
			ports: Array<{ port: number }>;
		};
		expect(portsRes.scanner).toBe("lsof");
		expect(portsRes.ports[0]?.port).toBe(5173);

		// Browser open allows http(s) and rejects unsafe schemes
		await expect(
			runtime.call("browser.open", { url: "javascript:alert(1)", cwd: "/work/repo" }, ctx),
		).rejects.toMatchObject({ code: "HOST_INVALID_INPUT" });

		const browserRes = await runtime.call("browser.open", { url: "http://localhost:5173", cwd: "/work/repo" }, ctx);
		expect(browserRes).toEqual({
			opened: true,
			url: "http://localhost:5173/",
			workspaceId: "/work/repo",
		});
		expect(browserOpened).toEqual([{ workspaceId: "/work/repo", url: "http://localhost:5173/" }]);

		terminalService.disposeAll();
	});
});
