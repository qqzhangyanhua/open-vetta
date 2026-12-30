import { realpath } from "node:fs/promises";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import type {
	LocalAdvertisedUrl,
	LocalListeningPort,
	LocalPortAttribution,
	LocalPortProtocol,
	LocalPortScanResult,
	TerminateLocalProcessResult,
} from "../../shared/local-ports.js";
import {
	AdvertisedUrlRegistry,
	type AdvertisedUrlSourceRegistration,
	isPathAtOrInside,
	normalizeComparableLocalPath,
} from "./advertised-url-registry.js";
import {
	connectHostForBindHost,
	type PlatformLocalPortScan,
	type RawLocalListeningPort,
	scanPlatformLocalPorts,
} from "./platform-port-scanner.js";

const HTTP_PORTS = new Set([80, 3000, 3001, 4173, 4200, 4321, 5000, 5173, 5174, 8000, 8080, 8888]);
const HTTPS_PORTS = new Set([443, 8443]);

const TERMINATE_POLL_INTERVAL_MS = 50;
const TERMINATE_WAIT_MS = 1_200;

function inferProtocol(port: number): LocalPortProtocol {
	if (HTTPS_PORTS.has(port)) return "https";
	if (HTTP_PORTS.has(port)) return "http";
	return "unknown";
}

function commandMentionsWorkspace(command: string, normalizedRoot: string, platform: NodeJS.Platform): boolean {
	if (!command || normalizedRoot.length <= 1) return false;
	const comparable =
		platform === "win32" ? command.replace(/[\\/]+/g, "/").toLowerCase() : command.replace(/\/+/g, "/");
	let fromIndex = 0;
	while (fromIndex < comparable.length) {
		const hit = comparable.indexOf(normalizedRoot, fromIndex);
		if (hit === -1) return false;
		const before = hit === 0 ? " " : (comparable[hit - 1] ?? " ");
		const after = comparable[hit + normalizedRoot.length] ?? " ";
		const boundaryBefore = /[\s="'`(,:]/.test(before);
		const boundaryAfter = /[\s/"'`)},;:]/.test(after);
		if (boundaryBefore && boundaryAfter) return true;
		fromIndex = hit + normalizedRoot.length;
	}
	return false;
}

function attributionRank(attribution: LocalPortAttribution): number {
	switch (attribution) {
		case "cwd":
			return 0;
		case "output":
			return 1;
		case "command":
			return 2;
		case "other":
			return 3;
	}
}

export interface LocalPortsServiceDeps {
	readonly scanPlatform?: () => Promise<PlatformLocalPortScan>;
	readonly resolveRealpath?: (target: string) => Promise<string>;
	readonly killProcess?: (pid: number, signal: NodeJS.Signals | 0) => void;
	readonly ownPid?: number;
	readonly platform?: NodeJS.Platform;
	readonly now?: () => number;
	readonly sleep?: (ms: number) => Promise<void>;
}

export interface LocalPortsService {
	registerOutputSource(registration: AdvertisedUrlSourceRegistration): void;
	ingestOutput(sourceId: string, chunk: string): void;
	unregisterOutputSource(sourceId: string): void;
	listAdvertisedUrls(cwd?: string): readonly LocalAdvertisedUrl[];
	subscribeAdvertisedUrls(listener: () => void): () => void;
	scan(workspaceCwd: string): Promise<LocalPortScanResult>;
	terminateProcess(pid: number, force: boolean): Promise<TerminateLocalProcessResult>;
	dispose(): void;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		timer.unref?.();
	});
}

function defaultKill(pid: number, signal: NodeJS.Signals | 0): void {
	process.kill(pid, signal);
}

function isProcessAlive(kill: (pid: number, signal: NodeJS.Signals | 0) => void, pid: number): boolean {
	try {
		kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		// EPERM 表示进程仍在运行但当前用户无信号权限。
		return code === "EPERM";
	}
}

/**
 * 本机项目 / Worktree 端口探测与终端 URL 嗅探服务。
 * 将跨平台系统监听扫描与 PTY 输出嗅探按工作区路径归属融合，并支持安全终止本机进程。
 */
export function createLocalPortsService(deps: LocalPortsServiceDeps = {}): LocalPortsService {
	const platform = deps.platform ?? process.platform;
	const ownPid = deps.ownPid ?? process.pid;
	const scanPlatform = deps.scanPlatform ?? (() => scanPlatformLocalPorts(platform));
	const resolvePath =
		deps.resolveRealpath ??
		(async (target: string) => {
			try {
				return await realpath(target);
			} catch {
				return target;
			}
		});
	const killProcess = deps.killProcess ?? defaultKill;
	const sleep = deps.sleep ?? defaultSleep;
	const registry = new AdvertisedUrlRegistry({ now: deps.now, platform });

	async function normalizePathWithRealpath(target: string): Promise<string> {
		const resolved = await resolvePath(target);
		return normalizeComparableLocalPath(resolved, platform);
	}

	async function attributeRawPort(
		raw: RawLocalListeningPort,
		workspaceRoots: readonly string[],
	): Promise<LocalPortAttribution> {
		if (raw.cwd) {
			const rawCwdNorm = normalizeComparableLocalPath(raw.cwd, platform);
			const realCwdNorm = await normalizePathWithRealpath(raw.cwd);
			for (const root of workspaceRoots) {
				if (isPathAtOrInside(rawCwdNorm, root, platform) || isPathAtOrInside(realCwdNorm, root, platform)) {
					return "cwd";
				}
			}
		}
		if (raw.command) {
			for (const root of workspaceRoots) {
				if (commandMentionsWorkspace(raw.command, root, platform)) return "command";
			}
		}
		return "other";
	}

	return {
		registerOutputSource(registration) {
			registry.registerSource(registration);
		},
		ingestOutput(sourceId, chunk) {
			registry.ingest(sourceId, chunk);
		},
		unregisterOutputSource(sourceId) {
			registry.unregisterSource(sourceId);
		},
		listAdvertisedUrls(cwd) {
			return cwd ? registry.listForCwd(cwd) : registry.listAll();
		},
		subscribeAdvertisedUrls(listener) {
			return registry.subscribe(listener);
		},
		async scan(workspaceCwd) {
			if (!workspaceCwd || isSshProjectUri(workspaceCwd)) {
				return { tool: "none", ports: [] };
			}
			const rawRoot = normalizeComparableLocalPath(workspaceCwd, platform);
			const realRoot = await normalizePathWithRealpath(workspaceCwd);
			const workspaceRoots = rawRoot === realRoot ? [rawRoot] : [rawRoot, realRoot];

			const advertisedList = registry.listForCwd(workspaceCwd);
			const advertisedByPort = new Map<number, LocalAdvertisedUrl>();
			for (const entry of advertisedList) {
				if (!advertisedByPort.has(entry.port)) advertisedByPort.set(entry.port, entry);
			}

			let platformScan: PlatformLocalPortScan;
			try {
				platformScan = await scanPlatform();
			} catch {
				platformScan = { tool: "none", ports: [] };
			}

			const mergedByPort = new Map<number, LocalListeningPort>();
			for (const raw of platformScan.ports) {
				const advertised = advertisedByPort.get(raw.port);
				let attribution = await attributeRawPort(raw, workspaceRoots);
				if (attribution === "other" && advertised) {
					attribution = "output";
				}
				const sensitive = raw.port < 1024 || raw.pid === ownPid;
				const candidate: LocalListeningPort = {
					port: raw.port,
					address: raw.host,
					connectHost: connectHostForBindHost(raw.host),
					protocol: advertised?.protocol ?? inferProtocol(raw.port),
					...(raw.pid !== undefined ? { pid: raw.pid } : {}),
					...(raw.processName ? { processName: raw.processName } : {}),
					...(raw.command ? { command: raw.command } : {}),
					...(raw.cwd ? { cwd: raw.cwd } : {}),
					...(raw.startedAt !== undefined ? { startedAt: raw.startedAt } : {}),
					...(sensitive ? { sensitive: true } : {}),
					attribution,
					...(advertised
						? {
								advertisedUrl: advertised.url,
								advertisedSourceKind: advertised.sourceKind,
								...(advertised.sourceLabel ? { advertisedSourceLabel: advertised.sourceLabel } : {}),
							}
						: {}),
				};
				const existing = mergedByPort.get(raw.port);
				if (!existing || attributionRank(candidate.attribution) < attributionRank(existing.attribution)) {
					mergedByPort.set(raw.port, candidate);
				}
			}

			// 终端刚刚打印 URL、或系统扫描未覆盖到的端口，直接以 output 候选呈现，确保立即可点预览。
			for (const advertised of advertisedByPort.values()) {
				if (mergedByPort.has(advertised.port)) continue;
				mergedByPort.set(advertised.port, {
					port: advertised.port,
					address: advertised.host,
					connectHost: connectHostForBindHost(advertised.host),
					protocol: advertised.protocol,
					startedAt: advertised.lastSeenAt,
					...(advertised.port < 1024 ? { sensitive: true } : {}),
					attribution: "output",
					advertisedUrl: advertised.url,
					advertisedSourceKind: advertised.sourceKind,
					...(advertised.sourceLabel ? { advertisedSourceLabel: advertised.sourceLabel } : {}),
				});
			}

			const ports = [...mergedByPort.values()].sort((left, right) => {
				const rankDiff = attributionRank(left.attribution) - attributionRank(right.attribution);
				if (rankDiff !== 0) return rankDiff;
				const leftTime = left.startedAt;
				const rightTime = right.startedAt;
				if (leftTime !== undefined && rightTime !== undefined && leftTime !== rightTime) {
					return rightTime - leftTime;
				}
				if (leftTime !== undefined && rightTime === undefined) return -1;
				if (leftTime === undefined && rightTime !== undefined) return 1;
				return left.port - right.port;
			});

			return { tool: platformScan.tool, ports };
		},
		async terminateProcess(pid, force) {
			if (!Number.isInteger(pid) || pid <= 1 || pid === ownPid) {
				throw new Error("Refusing to terminate system or host process");
			}
			const signal: NodeJS.Signals = force ? "SIGKILL" : "SIGTERM";
			try {
				killProcess(pid, signal);
			} catch (error) {
				const code = (error as NodeJS.ErrnoException | undefined)?.code;
				if (code === "ESRCH") return { exited: true };
				throw error;
			}
			const attempts = Math.max(1, Math.ceil(TERMINATE_WAIT_MS / TERMINATE_POLL_INTERVAL_MS));
			for (let index = 0; index < attempts; index += 1) {
				if (!isProcessAlive(killProcess, pid)) return { exited: true };
				await sleep(TERMINATE_POLL_INTERVAL_MS);
			}
			return { exited: !isProcessAlive(killProcess, pid) };
		},
		dispose() {
			registry.clear();
		},
	};
}
