import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { promisify } from "node:util";
import type { LocalPortScannerTool } from "../../shared/local-ports.js";

const execFileAsync = promisify(execFile);

const COMMAND_TIMEOUT_MS = 4_000;
const COMMAND_MAX_BUFFER_BYTES = 8 * 1024 * 1024;

export interface RawLocalListeningPort {
	readonly host: string;
	readonly port: number;
	readonly pid?: number;
	readonly processName?: string;
	readonly command?: string;
	readonly cwd?: string;
	readonly startedAt?: number;
}

export interface PlatformLocalPortScan {
	readonly tool: LocalPortScannerTool;
	readonly ports: readonly RawLocalListeningPort[];
}

export function connectHostForBindHost(host: string): string {
	if (host === "*" || host === "0.0.0.0" || host === "::" || host === "[::]") return "localhost";
	return host.replace(/^\[|\]$/g, "");
}

export function parseAddressWithPort(value: string): { readonly host: string; readonly port: number } | null {
	const trimmed = value.trim().replace(/\s+\(LISTEN\)$/i, "");
	const bracketed = trimmed.match(/^\[([^\]]+)\]:(\d+)$/);
	if (bracketed) {
		const port = Number.parseInt(bracketed[2] ?? "", 10);
		if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
		return { host: bracketed[1] ?? "", port };
	}
	const match = trimmed.match(/^(.+):(\d+)$/);
	if (!match) return null;
	const port = Number.parseInt(match[2] ?? "", 10);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
	return { host: match[1] ?? "", port };
}

export function dedupeRawListeningPorts(ports: readonly RawLocalListeningPort[]): RawLocalListeningPort[] {
	const seen = new Set<string>();
	const result: RawLocalListeningPort[] = [];
	for (const entry of ports) {
		const key = `${connectHostForBindHost(entry.host)}:${entry.port}:${entry.pid ?? "unknown"}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(entry);
	}
	return result;
}

/** 解码 macOS lsof `-Fn` 输出里的 `\xHH` 字节转义。 */
export function unescapeLsofName(value: string): string {
	if (!value.includes("\\")) return value;
	const bytes: number[] = [];
	for (let index = 0; index < value.length; index += 1) {
		if (value[index] === "\\" && value[index + 1] === "x" && index + 3 < value.length) {
			const hex = value.slice(index + 2, index + 4);
			if (/^[0-9a-fA-F]{2}$/.test(hex)) {
				bytes.push(Number.parseInt(hex, 16));
				index += 3;
				continue;
			}
		}
		if (value[index] === "\\" && value[index + 1] === "\\") {
			bytes.push(0x5c);
			index += 1;
			continue;
		}
		const encoded = Buffer.from(value[index] ?? "", "utf8");
		for (const byte of encoded) bytes.push(byte);
	}
	return Buffer.from(bytes).toString("utf8");
}

export function parseLsofListeningOutput(output: string): RawLocalListeningPort[] {
	const ports: RawLocalListeningPort[] = [];
	let pid: number | undefined;
	let processName: string | undefined;

	for (const line of output.split("\n")) {
		if (!line) continue;
		const tag = line[0];
		const value = line.slice(1);
		if (tag === "p") {
			const parsedPid = Number.parseInt(value, 10);
			pid = Number.isFinite(parsedPid) ? parsedPid : undefined;
			processName = undefined;
		} else if (tag === "c") {
			processName = unescapeLsofName(value) || undefined;
		} else if (tag === "n") {
			const parsed = parseAddressWithPort(value);
			if (parsed) ports.push({ ...parsed, pid, processName });
		}
	}
	return dedupeRawListeningPorts(ports);
}

export function parseDarwinLsofCwdOutput(output: string): Map<number, string> {
	const result = new Map<number, string>();
	let currentPid: number | undefined;
	for (const line of output.split("\n")) {
		if (!line) continue;
		if (line.startsWith("p")) {
			const pid = Number.parseInt(line.slice(1), 10);
			currentPid = Number.isFinite(pid) ? pid : undefined;
		} else if (line.startsWith("n") && currentPid !== undefined) {
			const cwd = unescapeLsofName(line.slice(1)).trim();
			if (cwd) result.set(currentPid, cwd);
		}
	}
	return result;
}

export function parseDarwinPsMetadataOutput(
	output: string,
): Map<number, { readonly startedAt?: number; readonly command?: string }> {
	const result = new Map<number, { readonly startedAt?: number; readonly command?: string }>();
	for (const line of output.split("\n")) {
		// LC_ALL=C 下 BSD ps 的 lstart 恒为 24 字符（如 `Thu Sep  3 16:02:01 2026`）。
		const match = line.match(/^\s*(\d+)\s+(.{24})(?:\s+(.*))?$/);
		if (!match) continue;
		const pid = Number.parseInt(match[1] ?? "", 10);
		if (!Number.isFinite(pid)) continue;
		const startedAt = Date.parse(match[2] ?? "");
		const command = match[3]?.trim() || undefined;
		result.set(pid, {
			...(Number.isFinite(startedAt) ? { startedAt } : {}),
			...(command ? { command } : {}),
		});
	}
	return result;
}

const WINDOWS_LISTENER_FOREIGN = new Set(["0.0.0.0:0", "[::]:0"]);

/**
 * 解析 Windows `netstat -ano` 输出：通过外端通配地址 `0.0.0.0:0` / `[::]:0` 识别监听行，
 * 避免依赖会随系统语言变化的 `LISTENING` / `ABHÖREN` 文案。
 */
export function parseWindowsNetstatOutput(output: string): RawLocalListeningPort[] {
	const ports: RawLocalListeningPort[] = [];
	for (const line of output.split(/\r?\n/)) {
		if (!line.includes(":0")) continue;
		const fields = line.trim().split(/\s+/);
		if (fields.length < 5) continue;
		if (fields[0]?.toUpperCase() !== "TCP") continue;
		if (!WINDOWS_LISTENER_FOREIGN.has(fields[2] ?? "")) continue;
		const parsed = parseAddressWithPort(fields[1] ?? "");
		if (!parsed) continue;
		const pid = Number.parseInt(fields.at(-1) ?? "", 10);
		ports.push({ ...parsed, pid: Number.isFinite(pid) ? pid : undefined });
	}
	const ipv4Keys = new Set(
		ports.filter((entry) => !entry.host.includes(":")).map((entry) => `${entry.pid}:${entry.port}`),
	);
	return dedupeRawListeningPorts(
		ports.filter((entry) => !entry.host.includes(":") || !ipv4Keys.has(`${entry.pid}:${entry.port}`)),
	);
}

export function parseProcAddress(hexAddress: string): { readonly host: string; readonly port: number } | null {
	const [addrHex, portHex] = hexAddress.split(":");
	if (!addrHex || !portHex) return null;
	const port = Number.parseInt(portHex, 16);
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
	if (addrHex.length === 8) {
		const octets = [6, 4, 2, 0].map((offset) => Number.parseInt(addrHex.slice(offset, offset + 2), 16));
		return { host: octets.join("."), port };
	}
	if (addrHex.length === 32) {
		if (addrHex === "00000000000000000000000000000000") return { host: "::", port };
		if (addrHex === "00000000000000000000000001000000") return { host: "::1", port };
		const groups: string[] = [];
		for (let offset = 0; offset < 32; offset += 8) {
			const chunk = addrHex.slice(offset, offset + 8);
			const reversed = chunk.slice(6, 8) + chunk.slice(4, 6) + chunk.slice(2, 4) + chunk.slice(0, 2);
			groups.push(reversed.slice(0, 4), reversed.slice(4, 8));
		}
		return { host: groups.map((group) => group.replace(/^0+/, "") || "0").join(":"), port };
	}
	return null;
}

export interface ProcNetTcpListener {
	readonly host: string;
	readonly port: number;
	readonly inode: string;
}

export function parseProcNetTcp(content: string, ownUid?: number): ProcNetTcpListener[] {
	const listeners: ProcNetTcpListener[] = [];
	const lines = content.split("\n");
	for (let index = 1; index < lines.length; index += 1) {
		const fields = lines[index]?.trim().split(/\s+/);
		if (!fields || fields.length < 10) continue;
		// TCP_LISTEN == 0x0A
		if (fields[3] !== "0A") continue;
		if (ownUid !== undefined) {
			const uid = Number.parseInt(fields[7] ?? "", 10);
			if (Number.isFinite(uid) && uid !== ownUid && uid !== 0) continue;
		}
		const parsed = parseProcAddress(fields[1] ?? "");
		const inode = fields[9];
		if (!parsed || !inode || inode === "0") continue;
		listeners.push({ ...parsed, inode });
	}
	return listeners;
}

async function runCommand(
	file: string,
	args: readonly string[],
	env?: Readonly<Record<string, string | undefined>>,
): Promise<string> {
	const { stdout } = await execFileAsync(file, [...args], {
		timeout: COMMAND_TIMEOUT_MS,
		maxBuffer: COMMAND_MAX_BUFFER_BYTES,
		windowsHide: true,
		...(env ? { env: { ...process.env, ...env } } : {}),
	});
	return String(stdout ?? "");
}

async function scanDarwinPorts(): Promise<PlatformLocalPortScan> {
	const lsofOutput = await runCommand("/usr/sbin/lsof", ["-O", "-l", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]);
	const basePorts = parseLsofListeningOutput(lsofOutput);
	const pids = [...new Set(basePorts.map((entry) => entry.pid).filter((pid): pid is number => pid !== undefined))];
	if (pids.length === 0) {
		return { tool: "lsof", ports: basePorts };
	}
	const pidList = pids.join(",");
	const [cwdMap, psMap] = await Promise.all([
		runCommand("/usr/sbin/lsof", ["-O", "-l", "-a", "-p", pidList, "-d", "cwd", "-Fn"])
			.then(parseDarwinLsofCwdOutput)
			.catch(() => new Map<number, string>()),
		runCommand("/bin/ps", ["-p", pidList, "-o", "pid=", "-o", "lstart=", "-o", "command="], { LC_ALL: "C" })
			.then(parseDarwinPsMetadataOutput)
			.catch(() => new Map<number, { readonly startedAt?: number; readonly command?: string }>()),
	]);
	return {
		tool: "lsof",
		ports: basePorts.map((entry) => {
			const pid = entry.pid;
			const ps = pid !== undefined ? psMap.get(pid) : undefined;
			const cwd = pid !== undefined ? cwdMap.get(pid) : undefined;
			return {
				...entry,
				...(cwd ? { cwd } : {}),
				...(ps?.command ? { command: ps.command } : {}),
				...(ps?.startedAt !== undefined ? { startedAt: ps.startedAt } : {}),
			};
		}),
	};
}

async function scanLinuxPorts(): Promise<PlatformLocalPortScan> {
	const ownUid = process.getuid?.();
	const [tcp4, tcp6] = await Promise.all([
		readFile("/proc/net/tcp", "utf8")
			.then((content) => parseProcNetTcp(content, ownUid))
			.catch(() => []),
		readFile("/proc/net/tcp6", "utf8")
			.then((content) => parseProcNetTcp(content, ownUid))
			.catch(() => []),
	]);
	const sockets = [...tcp4, ...tcp6];
	if (sockets.length === 0) return { tool: "procfs", ports: [] };

	const wantedInodes = new Set(sockets.map((socket) => socket.inode));
	const inodeToPid = new Map<string, number>();
	const procEntries = await readdir("/proc").catch(() => []);
	for (const name of procEntries) {
		if (!/^\d+$/.test(name)) continue;
		const pid = Number.parseInt(name, 10);
		const fds = await readdir(`/proc/${pid}/fd`).catch(() => []);
		for (const fd of fds) {
			const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "");
			const match = target.match(/^socket:\[(\d+)\]$/);
			const inode = match?.[1];
			if (inode && wantedInodes.has(inode) && !inodeToPid.has(inode)) {
				inodeToPid.set(inode, pid);
			}
		}
		if (inodeToPid.size >= wantedInodes.size) break;
	}

	const metadata = new Map<number, Pick<RawLocalListeningPort, "processName" | "command" | "cwd" | "startedAt">>();
	for (const pid of new Set(inodeToPid.values())) {
		const [comm, cmdline, cwd, procStat] = await Promise.all([
			readFile(`/proc/${pid}/comm`, "utf8").catch(() => ""),
			readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => ""),
			readlink(`/proc/${pid}/cwd`).catch(() => ""),
			stat(`/proc/${pid}`).catch(() => null),
		]);
		metadata.set(pid, {
			processName: comm.trim() || undefined,
			command: cmdline.split("\u0000").join(" ").trim() || undefined,
			cwd: cwd || undefined,
			startedAt: procStat?.ctimeMs ? Math.round(procStat.ctimeMs) : undefined,
		});
	}

	return {
		tool: "procfs",
		ports: dedupeRawListeningPorts(
			sockets.map((socket) => {
				const pid = inodeToPid.get(socket.inode);
				return {
					host: socket.host,
					port: socket.port,
					pid,
					...(pid !== undefined ? metadata.get(pid) : {}),
				};
			}),
		),
	};
}

async function scanWindowsPorts(): Promise<PlatformLocalPortScan> {
	const netstatOutput = await runCommand("netstat.exe", ["-ano"]);
	const basePorts = parseWindowsNetstatOutput(netstatOutput);
	const pids = [...new Set(basePorts.map((entry) => entry.pid).filter((pid): pid is number => pid !== undefined))];
	if (pids.length === 0) return { tool: "netstat", ports: basePorts };

	const metadata = new Map<number, { readonly processName?: string; readonly command?: string }>();
	try {
		const filter = pids.map((pid) => `ProcessId=${pid}`).join(" OR ");
		const script = `Get-CimInstance Win32_Process -Filter '${filter}' | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`;
		const raw = await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
		const parsed = JSON.parse(raw || "[]") as unknown;
		const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
		for (const row of rows) {
			if (typeof row !== "object" || row === null) continue;
			const item = row as { ProcessId?: unknown; Name?: unknown; CommandLine?: unknown };
			if (typeof item.ProcessId !== "number") continue;
			metadata.set(item.ProcessId, {
				processName: typeof item.Name === "string" ? item.Name : undefined,
				command: typeof item.CommandLine === "string" ? item.CommandLine : undefined,
			});
		}
	} catch {
		// 进程元信息可选；失败时仍返回端口号与 PID。
	}
	return {
		tool: "netstat",
		ports: basePorts.map((entry) => ({
			...entry,
			...(entry.pid !== undefined ? metadata.get(entry.pid) : {}),
		})),
	};
}

export async function scanPlatformLocalPorts(
	platform: NodeJS.Platform = process.platform,
): Promise<PlatformLocalPortScan> {
	if (platform === "darwin") return scanDarwinPorts();
	if (platform === "linux") return scanLinuxPorts();
	if (platform === "win32") return scanWindowsPorts();
	return { tool: "none", ports: [] };
}
