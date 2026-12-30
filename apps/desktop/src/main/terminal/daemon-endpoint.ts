import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getVettaHomePath } from "@vetta/action-rpc";

export const TERMINAL_DAEMON_METADATA_FILE = "terminal-daemon-v1.json";
export const TERMINAL_DAEMON_SOCKET_FILE = "terminal-daemon-v1.sock";
/** macOS sun_path 上限 104 字节；超出安全阈值时改落到 tmpdir 短路径。 */
const MAX_UNIX_SOCKET_PATH_BYTES = 96;

export interface TerminalDaemonMetadata {
	readonly version: 1;
	readonly protocolVersion: number;
	readonly pid: number;
	readonly endpoint: string;
	readonly token: string;
	readonly startedAt: number;
}

export interface TerminalDaemonPaths {
	readonly stateDir: string;
	readonly metadataPath: string;
	readonly endpoint: string;
	readonly isNamedPipe: boolean;
}

function shortHash(value: string): string {
	return createHash("sha256").update(resolve(value)).digest("hex").slice(0, 16);
}

export function resolveTerminalDaemonPaths(
	stateDir = join(getVettaHomePath(), "desktop-app"),
	platform: NodeJS.Platform = process.platform,
): TerminalDaemonPaths {
	const resolvedDir = resolve(stateDir);
	const metadataPath = join(resolvedDir, TERMINAL_DAEMON_METADATA_FILE);
	if (platform === "win32") {
		return {
			stateDir: resolvedDir,
			metadataPath,
			endpoint: `\\\\.\\pipe\\vetta-terminal-daemon-v1-${shortHash(resolvedDir)}`,
			isNamedPipe: true,
		};
	}
	const preferredSocket = join(resolvedDir, TERMINAL_DAEMON_SOCKET_FILE);
	const endpoint =
		Buffer.byteLength(preferredSocket, "utf8") <= MAX_UNIX_SOCKET_PATH_BYTES
			? preferredSocket
			: join(tmpdir(), `vetta-td-${shortHash(resolvedDir)}.sock`);
	return {
		stateDir: resolvedDir,
		metadataPath,
		endpoint,
		isNamedPipe: false,
	};
}

export function generateDaemonToken(): string {
	return randomBytes(32).toString("hex");
}

export function verifyDaemonToken(expected: string, candidate: unknown): boolean {
	if (typeof candidate !== "string" || candidate.length === 0) return false;
	const a = createHash("sha256").update(expected, "utf8").digest();
	const b = createHash("sha256").update(candidate, "utf8").digest();
	return timingSafeEqual(a, b);
}

export function writeDaemonMetadata(metadataPath: string, metadata: TerminalDaemonMetadata): void {
	const dir = dirname(metadataPath);
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
	const tmpPath = `${metadataPath}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tmpPath, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	try {
		chmodSync(tmpPath, 0o600);
	} catch {
		// Windows does not enforce POSIX mode bits.
	}
	writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	try {
		chmodSync(metadataPath, 0o600);
	} catch {
		// Best effort.
	}
	try {
		rmSync(tmpPath, { force: true });
	} catch {
		// Ignore cleanup failure.
	}
}

export function readDaemonMetadata(metadataPath: string): TerminalDaemonMetadata | null {
	try {
		const raw = readFileSync(metadataPath, "utf8");
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		const rec = parsed as Record<string, unknown>;
		if (
			rec.version !== 1 ||
			typeof rec.protocolVersion !== "number" ||
			typeof rec.pid !== "number" ||
			!Number.isInteger(rec.pid) ||
			rec.pid <= 0 ||
			typeof rec.endpoint !== "string" ||
			!rec.endpoint.trim() ||
			typeof rec.token !== "string" ||
			!rec.token.trim() ||
			typeof rec.startedAt !== "number"
		) {
			return null;
		}
		return {
			version: 1,
			protocolVersion: rec.protocolVersion,
			pid: rec.pid,
			endpoint: rec.endpoint,
			token: rec.token,
			startedAt: rec.startedAt,
		};
	} catch {
		return null;
	}
}

export function removeDaemonMetadata(metadataPath: string, expectedPid?: number): void {
	if (expectedPid !== undefined) {
		const current = readDaemonMetadata(metadataPath);
		if (current && current.pid !== expectedPid) return;
	}
	try {
		rmSync(metadataPath, { force: true });
	} catch {
		// Ignore vanished file.
	}
}

export function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "EPERM";
	}
}
