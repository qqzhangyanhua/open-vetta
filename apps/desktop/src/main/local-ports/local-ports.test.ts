import { describe, expect, it } from "vitest";
import {
	classifyHost,
	extractUrlCandidates,
	normalizeAdvertisedUrlCandidate,
	PtyUrlLineBuffer,
	shouldReplaceAdvertisedUrl,
	stripTerminalControls,
} from "./advertised-url-parsing.js";
import { AdvertisedUrlRegistry, isPathAtOrInside } from "./advertised-url-registry.js";
import { createLocalPortsService } from "./local-ports-service.js";
import {
	parseDarwinLsofCwdOutput,
	parseDarwinPsMetadataOutput,
	parseLsofListeningOutput,
	parseProcAddress,
	parseProcNetTcp,
	parseWindowsNetstatOutput,
} from "./platform-port-scanner.js";

describe("advertised-url-parsing", () => {
	it("跨 chunk 缓冲终端输出并在换行处提取剥离 ANSI 颜色后的开发地址", () => {
		const buffer = new PtyUrlLineBuffer();

		expect(buffer.ingest("  ➜  Local:   \x1b[36mhttp://local")).toBe("");
		const cleaned = buffer.ingest("host:\x1b[1m5173\x1b[22m/\x1b[39m\r\n");

		const urls = extractUrlCandidates(cleaned).map((url) => normalizeAdvertisedUrlCandidate(url));
		expect(urls).toEqual([
			{
				url: "http://localhost:5173",
				origin: "http://localhost:5173",
				host: "localhost",
				hostKind: "loopback",
				protocol: "http",
				port: 5173,
				wasUnspecified: false,
			},
		]);
	});

	it("flush 会吐出未以换行结尾的残留 URL", () => {
		const buffer = new PtyUrlLineBuffer();
		expect(buffer.ingest("Ready on http://127.0.0.1:4173/preview")).toBe("");

		const flushed = buffer.flush();
		const urls = extractUrlCandidates(flushed).map((url) => normalizeAdvertisedUrlCandidate(url)?.url);
		expect(urls).toEqual(["http://127.0.0.1:4173/preview"]);
		expect(buffer.flush()).toBe("");
	});

	it("清理 OSC 与光标移动序列时不污染紧邻 URL，也不把跨列片段粘成假地址", () => {
		const cleaned = stripTerminalControls(
			"\x1b]8;;http://localhost:3000/\x07http://localhost:3000/\x1b]8;;\x07\x1b[10CReady\n" +
				"http://\x1b[12Clocalhost:8080\n",
		);
		const urls = extractUrlCandidates(cleaned).map((url) => url.href);
		expect(urls).toEqual(["http://localhost:3000/"]);
	});

	it("保留 IPv6 方括号并裁掉括号、句号、引号等末尾标点", () => {
		const urls = extractUrlCandidates(
			"Visit (http://[::1]:5173/), also [http://[::1]], and 'http://127.0.0.1:3000/api?ok=1'.",
		).map((url) => normalizeAdvertisedUrlCandidate(url));

		expect(urls.map((item) => item?.url)).toEqual([
			"http://[::1]:5173",
			"http://[::1]",
			"http://127.0.0.1:3000/api?ok=1",
		]);
	});

	it("仅保留本机开发候选地址并过滤公网文档链接，且将通配地址规整为 localhost", () => {
		const cases = [
			{ raw: "http://0.0.0.0:3000/app", expectedUrl: "http://localhost:3000/app", wasUnspecified: true },
			{ raw: "http://[::]:8000", expectedUrl: "http://localhost:8000", wasUnspecified: true },
			{ raw: "http://192.168.1.42:5173/", expectedUrl: "http://192.168.1.42:5173", wasUnspecified: false },
			{
				raw: "https://web.localhost:8443/docs",
				expectedUrl: "https://web.localhost:8443/docs",
				wasUnspecified: false,
			},
			{ raw: "http://dev.local:4000", expectedUrl: "http://dev.local:4000", wasUnspecified: false },
			{ raw: "https://github.com/vetta/open-vetta", expectedUrl: null, wasUnspecified: false },
			{ raw: "https://docs.example.com:8443/guide", expectedUrl: null, wasUnspecified: false },
			{ raw: "http://8.8.8.8:8080/", expectedUrl: null, wasUnspecified: false },
			{ raw: "http://192.168.1.42/no-port", expectedUrl: null, wasUnspecified: false },
		];

		for (const item of cases) {
			const normalized = normalizeAdvertisedUrlCandidate(new URL(item.raw));
			expect(normalized?.url ?? null).toBe(item.expectedUrl);
			if (normalized) {
				expect(normalized.wasUnspecified).toBe(item.wasUnspecified);
			}
		}
		expect(classifyHost("127.0.0.1")).toBe("loopback");
		expect(classifyHost("10.0.0.12")).toBe("private-ip");
		expect(classifyHost("8.8.8.8")).toBe("public-ip");
	});

	it("同端口替换优先级：自定义域名 > 显式回环 > 通配回环 > 私有 IP，且同类优先 https", () => {
		expect(
			shouldReplaceAdvertisedUrl(
				{ hostKind: "loopback", protocol: "http", lastSeenAt: 10, wasUnspecified: true },
				{ hostKind: "loopback", protocol: "http", lastSeenAt: 11, wasUnspecified: false },
			),
		).toBe(true);
		expect(
			shouldReplaceAdvertisedUrl(
				{ hostKind: "loopback", protocol: "http", lastSeenAt: 10 },
				{ hostKind: "private-ip", protocol: "http", lastSeenAt: 20 },
			),
		).toBe(false);
		expect(
			shouldReplaceAdvertisedUrl(
				{ hostKind: "loopback", protocol: "http", lastSeenAt: 10 },
				{ hostKind: "loopback", protocol: "https", lastSeenAt: 10 },
			),
		).toBe(true);
		expect(
			shouldReplaceAdvertisedUrl(
				{ hostKind: "loopback", protocol: "https", lastSeenAt: 10 },
				{ hostKind: "custom", protocol: "http", lastSeenAt: 10 },
			),
		).toBe(true);
	});
});

describe("platform-port-scanner parsers", () => {
	it("解析 macOS lsof 监听端口、转义后的 cwd 路径和 LC_ALL=C ps 元信息", () => {
		const listeners = parseLsofListeningOutput(
			[
				"p1234",
				"cnode",
				"n*:5173",
				"n[::1]:5173",
				"n127.0.0.1:5173",
				"p2345",
				"cPython\\x20Server",
				"n127.0.0.1:8000 (LISTEN)",
			].join("\n"),
		);
		expect(listeners).toEqual([
			{ host: "*", port: 5173, pid: 1234, processName: "node" },
			{ host: "::1", port: 5173, pid: 1234, processName: "node" },
			{ host: "127.0.0.1", port: 5173, pid: 1234, processName: "node" },
			{ host: "127.0.0.1", port: 8000, pid: 2345, processName: "Python Server" },
		]);

		const cwds = parseDarwinLsofCwdOutput(["p1234", "n/Users/me/My\\x20App/web", "p2345", "n/srv/api"].join("\n"));
		expect(cwds.get(1234)).toBe("/Users/me/My App/web");
		expect(cwds.get(2345)).toBe("/srv/api");

		const ps = parseDarwinPsMetadataOutput(
			[
				" 1234 Thu Sep  3 16:02:01 2026 /usr/local/bin/node /Users/me/My App/web/vite.mjs --port 5173",
				" 2345 Thu Sep  3 15:00:00 2026 python3 -m http.server 8000",
			].join("\n"),
		);
		expect(ps.get(1234)).toEqual({
			startedAt: Date.parse("Thu Sep  3 16:02:01 2026"),
			command: "/usr/local/bin/node /Users/me/My App/web/vite.mjs --port 5173",
		});
		expect(ps.get(2345)?.command).toBe("python3 -m http.server 8000");
	});

	it("解析 Linux /proc/net/tcp 与 tcp6 监听行并过滤非监听状态和其他普通用户", () => {
		expect(parseProcAddress("0100007F:1435")).toEqual({ host: "127.0.0.1", port: 5173 });
		expect(parseProcAddress("00000000000000000000000000000000:0BB8")).toEqual({ host: "::", port: 3000 });
		expect(parseProcAddress("00000000000000000000000001000000:1F40")).toEqual({ host: "::1", port: 8000 });

		const procContent = [
			"  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
			"   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 55501 1 0",
			"   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 10001 1 0",
			"   2: 0100007F:1F90 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 55502 1 0",
			"   3: 0100007F:2328 00000000:0000 0A 00000000:00000000 00:00000000 00000000  2000        0 55503 1 0",
		].join("\n");

		expect(parseProcNetTcp(procContent, 1000)).toEqual([
			{ host: "127.0.0.1", port: 5173, inode: "55501" },
			{ host: "0.0.0.0", port: 22, inode: "10001" },
		]);
	});

	it("解析 Windows netstat -ano 时忽略本地化状态文案并对同 PID 双栈去重", () => {
		const output = [
			"  TCP    0.0.0.0:3000           0.0.0.0:0              ABHÖREN         4242",
			"  TCP    [::]:3000              [::]:0                 ABHÖREN         4242",
			"  TCP    127.0.0.1:5173         0.0.0.0:0              侦听            7777",
			"  TCP    127.0.0.1:5173         127.0.0.1:51000        ESTABLISHED     7777",
		].join("\r\n");

		expect(parseWindowsNetstatOutput(output)).toEqual([
			{ host: "0.0.0.0", port: 3000, pid: 4242 },
			{ host: "127.0.0.1", port: 5173, pid: 7777 },
		]);
	});
});

describe("AdvertisedUrlRegistry & LocalPortsService", () => {
	it("严格隔离相邻 Worktree 目录，并在源退出后自动清理嗅探到的地址", () => {
		let now = 1_000;
		const registry = new AdvertisedUrlRegistry({ now: () => now, platform: "darwin" });
		const snapshotsForRepo: Array<readonly number[]> = [];
		registry.subscribe(() => {
			snapshotsForRepo.push(registry.listForCwd("/work/repo").map((item) => item.port));
		});

		registry.registerSource({ sourceId: "term-a", cwd: "/work/repo/apps/web", sourceKind: "terminal" });
		registry.registerSource({
			sourceId: "ext-b",
			cwd: "/work/repo-wt",
			sourceKind: "external-invocation",
			sourceLabel: "Claude Code",
		});
		registry.registerSource({ sourceId: "remote-ignored", cwd: "ssh://host-1/srv/app", sourceKind: "terminal" });

		registry.ingest("term-a", "Local: http://localhost:5173/\r\n");
		now += 100;
		registry.ingest("ext-b", "Preview ready at http://localhost:5174/preview\r\n");
		registry.ingest("remote-ignored", "http://localhost:9999/\r\n");

		expect(isPathAtOrInside("/work/repo-wt", "/work/repo", "darwin")).toBe(false);
		expect(isPathAtOrInside("/work/repo/apps/web", "/work/repo", "darwin")).toBe(true);
		expect(registry.listForCwd("/work/repo")).toEqual([
			expect.objectContaining({ port: 5173, url: "http://localhost:5173", sourceKind: "terminal" }),
		]);
		expect(registry.listForCwd("/work/repo-wt")).toEqual([
			expect.objectContaining({
				port: 5174,
				url: "http://localhost:5174/preview",
				sourceKind: "external-invocation",
				sourceLabel: "Claude Code",
			}),
		]);

		registry.unregisterSource("term-a");
		expect(registry.listForCwd("/work/repo")).toEqual([]);
		expect(snapshotsForRepo).toEqual([[5173], [5173], []]);
	});

	it("融合 realpath 符号链接归属、命令行归属、终端嗅探与敏感端口保护", async () => {
		const service = createLocalPortsService({
			platform: "darwin",
			ownPid: 9999,
			now: () => 5_000,
			resolveRealpath: async (target) => (target.startsWith("/var/") ? `/private${target}` : target),
			scanPlatform: async () => ({
				tool: "lsof",
				ports: [
					// 通过符号链接后的 realpath 归属到当前 worktree
					{
						host: "127.0.0.1",
						port: 5173,
						pid: 3001,
						processName: "node",
						cwd: "/private/var/repo/apps/web",
						startedAt: 4_000,
					},
					// cwd 在根目录但命令行携带当前 worktree 路径
					{
						host: "0.0.0.0",
						port: 8000,
						pid: 3002,
						processName: "python3",
						cwd: "/",
						command: "python3 /var/repo/server.py --port 8000",
						startedAt: 3_000,
					},
					// 其他 worktree（前缀相似但不是子目录），不能误归属
					{
						host: "127.0.0.1",
						port: 5174,
						pid: 3003,
						processName: "node",
						cwd: "/private/var/repo-wt",
						command: "node /var/repo-wt/vite.mjs",
						startedAt: 4_500,
					},
					// 宿主自身进程与特权端口都必须标记为 sensitive
					{ host: "127.0.0.1", port: 9222, pid: 9999, processName: "Vetta", cwd: "/var/repo" },
					{ host: "0.0.0.0", port: 80, pid: 100, processName: "nginx", cwd: "/etc/nginx" },
				],
			}),
		});

		service.registerOutputSource({
			sourceId: "ext-1",
			cwd: "/var/repo",
			sourceKind: "external-invocation",
			sourceLabel: "Codex",
		});
		service.ingestOutput("ext-1", "Dev server: https://app.localhost:5173/home\r\n");
		// 系统扫描尚未看到的端口也会立即作为 output 候选出现
		service.ingestOutput("ext-1", "Storybook: http://localhost:6006/\r\n");

		const result = await service.scan("/var/repo");
		expect(result.tool).toBe("lsof");
		expect(result.ports.map((item) => [item.port, item.attribution, item.sensitive ?? false])).toEqual([
			[5173, "cwd", false],
			[9222, "cwd", true],
			[6006, "output", false],
			[8000, "command", false],
			[5174, "other", false],
			[80, "other", true],
		]);

		const vite = result.ports.find((item) => item.port === 5173);
		expect(vite).toMatchObject({
			protocol: "https",
			advertisedUrl: "https://app.localhost:5173/home",
			advertisedSourceKind: "external-invocation",
			advertisedSourceLabel: "Codex",
		});
		const storybook = result.ports.find((item) => item.port === 6006);
		expect(storybook).toMatchObject({
			connectHost: "localhost",
			advertisedUrl: "http://localhost:6006",
			advertisedSourceKind: "external-invocation",
			advertisedSourceLabel: "Codex",
		});

		// 远程 SSH 路径直接返回 none，不触碰本机扫描器
		expect(await service.scan("ssh://host-1/srv/app")).toEqual({ tool: "none", ports: [] });
	});

	it("terminateProcess 支持 SIGTERM 轮询退出、顽固进程升级 SIGKILL、ESRCH 幂等并拒绝系统与宿主进程", async () => {
		const signals: Array<[number, NodeJS.Signals | 0]> = [];
		const alive = new Set<number>([4001, 4002]);
		const service = createLocalPortsService({
			ownPid: 9999,
			sleep: async () => {},
			killProcess: (pid, signal) => {
				signals.push([pid, signal]);
				if (!alive.has(pid)) {
					const err = new Error("No such process") as NodeJS.ErrnoException;
					err.code = "ESRCH";
					throw err;
				}
				if (pid === 4001 && signal === "SIGTERM") alive.delete(pid);
				if (pid === 4002 && signal === "SIGKILL") alive.delete(pid);
			},
		});

		await expect(service.terminateProcess(1, false)).rejects.toThrow(/Refusing/i);
		await expect(service.terminateProcess(9999, true)).rejects.toThrow(/Refusing/i);

		expect(await service.terminateProcess(4001, false)).toEqual({ exited: true });
		expect(await service.terminateProcess(4002, false)).toEqual({ exited: false });
		expect(await service.terminateProcess(4002, true)).toEqual({ exited: true });
		// 已退出进程再次终止视作成功（ESRCH）
		expect(await service.terminateProcess(4001, false)).toEqual({ exited: true });

		expect(signals).toContainEqual([4001, "SIGTERM"]);
		expect(signals).toContainEqual([4002, "SIGTERM"]);
		expect(signals).toContainEqual([4002, "SIGKILL"]);
	});
});
