import { isAbsolute, relative, resolve } from "node:path";
import { ActionRpcError, type HostRpcRuntime, type JsonValue } from "@vetta/action-rpc";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import type { LocalPortsService } from "../local-ports/local-ports-service.js";
import type { TerminalService } from "../terminal/terminal-service.js";
import {
	copyWorktreeSetupFiles,
	createProjectWorktree,
	describeProjectWorktrees,
	describeSessionWorktree,
	describeWorktreeDetails,
	readWorktreeSetup,
	removeWorktree,
} from "../worktrees/worktree-service.js";

const ANSI_CSI_OSC_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g;
const MAX_TERMINAL_SEND_BYTES = 64 * 1024;
const DEFAULT_READ_LINES = 80;
const MAX_READ_LINES = 1_000;

export interface DesktopHostRpcDeps {
	readonly pid?: number;
	readonly getTerminals: () => TerminalService | undefined;
	readonly getLocalPorts: () => LocalPortsService;
	readonly openBrowserUrl: (payload: { readonly workspaceId: string; readonly url: string }) => boolean;
	readonly worktrees?: {
		readonly describeProject: typeof describeProjectWorktrees;
		readonly describeDetails: typeof describeWorktreeDetails;
		readonly describeSession: typeof describeSessionWorktree;
		readonly create: typeof createProjectWorktree;
		readonly copySetupFiles: typeof copyWorktreeSetupFiles;
		readonly readSetup: typeof readWorktreeSetup;
		readonly remove: typeof removeWorktree;
	};
}

function asRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return value as Record<string, unknown>;
}

function requireLocalPath(value: unknown, field: string): string {
	if (typeof value !== "string" || value.trim().length === 0 || isSshProjectUri(value)) {
		throw new ActionRpcError("HOST_INVALID_INPUT", `${field} must be a non-empty local path`);
	}
	const trimmed = value.trim();
	if (!isAbsolute(trimmed)) {
		throw new ActionRpcError("HOST_INVALID_INPUT", `${field} must be an absolute path`);
	}
	return trimmed;
}

function optionalLocalPath(value: unknown): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	return requireLocalPath(value, "cwd");
}

function isInsideOrSameDirectory(candidate: string, root: string): boolean {
	const rel = relative(resolve(root), resolve(candidate));
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function stripTerminalAnsi(raw: string): string {
	return raw.replace(ANSI_CSI_OSC_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function toJsonValue(value: unknown): JsonValue {
	return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}

export function createDesktopHostRpcRuntime(deps: DesktopHostRpcDeps): HostRpcRuntime {
	const wt = deps.worktrees ?? {
		describeProject: describeProjectWorktrees,
		describeDetails: describeWorktreeDetails,
		describeSession: describeSessionWorktree,
		create: createProjectWorktree,
		copySetupFiles: copyWorktreeSetupFiles,
		readSetup: readWorktreeSetup,
		remove: removeWorktree,
	};

	return {
		async call(command, rawInput): Promise<JsonValue> {
			const input = asRecord(rawInput);

			switch (command) {
				case "status": {
					const cwd = optionalLocalPath(input.cwd);
					const terminals = deps.getTerminals()?.listSessions() ?? [];
					const scopedTerminals = cwd
						? terminals.filter((term) => isInsideOrSameDirectory(term.cwd, cwd))
						: terminals;
					const worktree = cwd ? await wt.describeSession(cwd).catch(() => null) : null;
					const advertisedUrls = deps.getLocalPorts().listAdvertisedUrls(cwd);
					return toJsonValue({
						host: "vetta-desktop",
						pid: deps.pid ?? process.pid,
						cwd: cwd ?? null,
						worktree,
						terminalsCount: scopedTerminals.length,
						advertisedUrls,
					});
				}

				case "worktree.list": {
					const cwd = requireLocalPath(input.cwd, "cwd");
					const overview = await wt.describeProject(cwd);
					if (!overview) {
						return toJsonValue({
							isGitRepo: false,
							projectRoot: null,
							currentBranch: null,
							worktrees: [],
						});
					}
					const details = (await wt.describeDetails(overview.toplevel)) ?? [];
					return toJsonValue({
						isGitRepo: true,
						projectRoot: overview.toplevel,
						currentBranch: overview.currentBranch,
						worktrees: details.length > 0 ? details : overview.worktrees,
					});
				}

				case "worktree.status": {
					const cwd = requireLocalPath(input.cwd, "cwd");
					const [sessionWorktree, overview] = await Promise.all([
						wt.describeSession(cwd),
						wt.describeProject(cwd),
					]);
					return toJsonValue({
						cwd,
						isGitRepo: overview !== null,
						projectRoot: overview?.toplevel ?? null,
						currentBranch: overview?.currentBranch ?? null,
						worktree: sessionWorktree,
					});
				}

				case "worktree.create": {
					const cwd = requireLocalPath(input.cwd, "cwd");
					const branch = typeof input.branch === "string" && input.branch.trim() ? input.branch.trim() : undefined;
					const startPoint =
						typeof input.startPoint === "string" && input.startPoint.trim() ? input.startPoint.trim() : undefined;
					const created = await wt.create({
						projectCwd: cwd,
						...(branch ? { branch } : {}),
						...(startPoint ? { startPoint } : {}),
					});
					const copiedFiles = await wt.copySetupFiles(created.worktreePath);
					const setupPlan = await wt.readSetup(created.worktreePath).catch(() => null);
					return toJsonValue({
						...created,
						copiedFiles,
						pendingSetupCommands: setupPlan?.setup ?? [],
					});
				}

				case "worktree.remove": {
					const worktreePath = requireLocalPath(input.worktreePath, "worktreePath");
					const force = input.force === true;
					const skipArchive = input.skipArchive === true;
					const removed = await wt.remove(worktreePath, force, undefined, false, { skipArchive });
					return toJsonValue({
						removed: true,
						worktreePath,
						branchDeleted: removed.branchDeleted,
						snapshot: removed.snapshot,
					});
				}

				case "terminal.list": {
					const cwd = optionalLocalPath(input.cwd);
					const all = deps.getTerminals()?.listSessions() ?? [];
					const terminals = cwd ? all.filter((term) => isInsideOrSameDirectory(term.cwd, cwd)) : all;
					return toJsonValue({ terminals });
				}

				case "terminal.read": {
					const terminalId = typeof input.terminalId === "string" ? input.terminalId.trim() : "";
					if (!terminalId) {
						throw new ActionRpcError("HOST_INVALID_INPUT", "terminalId is required");
					}
					const terminals = deps.getTerminals();
					const session = terminals?.get(terminalId);
					if (!session) {
						throw new ActionRpcError("HOST_TERMINAL_NOT_FOUND", `Hosted terminal not found: ${terminalId}`);
					}
					const requestedLines =
						typeof input.maxLines === "number" && Number.isFinite(input.maxLines)
							? Math.max(1, Math.min(MAX_READ_LINES, Math.trunc(input.maxLines)))
							: DEFAULT_READ_LINES;
					const replay = session.replay();
					const plain = stripTerminalAnsi(replay.data);
					const allLines = plain.split("\n");
					const tailLines =
						allLines.length > requestedLines ? allLines.slice(allLines.length - requestedLines) : allLines;
					return toJsonValue({
						terminalId,
						busy: session.isBusy,
						hasExited: session.hasExited,
						foregroundProcess: session.foregroundProcess() ?? null,
						truncated: replay.truncated || allLines.length > requestedLines,
						lines: tailLines.length,
						text: tailLines.join("\n"),
					});
				}

				case "terminal.send": {
					const terminalId = typeof input.terminalId === "string" ? input.terminalId.trim() : "";
					if (!terminalId) {
						throw new ActionRpcError("HOST_INVALID_INPUT", "terminalId is required");
					}
					if (typeof input.text !== "string") {
						throw new ActionRpcError("HOST_INVALID_INPUT", "text must be a string");
					}
					const payload = input.appendNewline === false ? input.text : `${input.text}\r`;
					if (Buffer.byteLength(payload, "utf8") > MAX_TERMINAL_SEND_BYTES) {
						throw new ActionRpcError("HOST_INVALID_INPUT", "terminal input exceeds 64 KiB limit");
					}
					const session = deps.getTerminals()?.get(terminalId);
					if (!session) {
						throw new ActionRpcError("HOST_TERMINAL_NOT_FOUND", `Hosted terminal not found: ${terminalId}`);
					}
					if (session.hasExited) {
						throw new ActionRpcError("HOST_TERMINAL_EXITED", `Hosted terminal has already exited: ${terminalId}`);
					}
					session.write(payload);
					return toJsonValue({
						terminalId,
						sentBytes: Buffer.byteLength(payload, "utf8"),
					});
				}

				case "ports.list": {
					const cwd = requireLocalPath(input.cwd, "cwd");
					const [scanResult, advertisedUrls] = await Promise.all([
						deps.getLocalPorts().scan(cwd),
						Promise.resolve(deps.getLocalPorts().listAdvertisedUrls(cwd)),
					]);
					return toJsonValue({
						cwd,
						scanner: scanResult.tool,
						scannedAt: Date.now(),
						ports: scanResult.ports,
						advertisedUrls,
					});
				}

				case "browser.open": {
					const rawUrl = typeof input.url === "string" ? input.url.trim() : "";
					let parsedUrl: URL;
					try {
						parsedUrl = new URL(rawUrl);
					} catch {
						throw new ActionRpcError("HOST_INVALID_INPUT", "url must be a valid HTTP(S) URL");
					}
					if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
						throw new ActionRpcError(
							"HOST_INVALID_INPUT",
							"Only http:// and https:// URLs can be opened in the built-in browser",
						);
					}
					const cwd = optionalLocalPath(input.cwd) ?? "";
					const normalizedUrl = parsedUrl.toString();
					const delivered = deps.openBrowserUrl({
						workspaceId: cwd,
						url: normalizedUrl,
					});
					if (!delivered) {
						throw new ActionRpcError(
							"HOST_WINDOW_UNAVAILABLE",
							"Desktop window is not currently available to open the built-in browser",
						);
					}
					return toJsonValue({
						opened: true,
						url: normalizedUrl,
						workspaceId: cwd || null,
					});
				}

				default:
					throw new ActionRpcError("HOST_UNKNOWN_COMMAND", `Unknown host command: ${command}`);
			}
		},
	};
}
