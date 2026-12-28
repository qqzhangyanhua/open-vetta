import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { RuntimeToolResult } from "@vetta/runtime-core/kernel";
import { createLoopbackSshConnection } from "@vetta/ssh-transport/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSshCodingToolEnvironment } from "./ssh-tool-environment.js";

function hasCommand(name: string): boolean {
	return spawnSync("/bin/sh", ["-c", `command -v ${name}`], { stdio: "ignore" }).status === 0;
}

/**
 * 仅在测试宿主机未预装 `fd`/`fdfind` 时往临时 PATH 目录放一份极简 Node 实现，
 * 让回环 SSH 仍完整走 `command -v fd` 探测、参数引用与子进程输出解析，不跳过测试。
 */
function ensureFdShimOnPath(): () => void {
	if (hasCommand("fd") || hasCommand("fdfind")) return () => {};
	const shimDir = mkdtempSync(join(tmpdir(), "vetta-fd-shim-"));
	const fdPath = join(shimDir, "fd");
	writeFileSync(
		fdPath,
		[
			`#!${process.execPath}`,
			'const fs = require("node:fs");',
			'const path = require("node:path");',
			"const args = process.argv.slice(2);",
			"let typeFilter = null;",
			"let globMode = false;",
			"let maxDepth = Infinity;",
			"const positional = [];",
			"for (let i = 0; i < args.length; i += 1) {",
			"  const a = args[i];",
			'  if (a === "--type" || a === "-t") { typeFilter = args[++i]; continue; }',
			'  if (a === "--max-depth" || a === "-d") { maxDepth = Number(args[++i]); continue; }',
			'  if (a === "--max-results" || a === "--exclude" || a === "-E") { i += 1; continue; }',
			'  if (a === "--glob") { globMode = true; continue; }',
			'  if (a.startsWith("-")) continue;',
			"  positional.push(a);",
			"}",
			'const pattern = positional[0] || ".";',
			'const root = positional[1] || ".";',
			"const regex = globMode",
			'  ? new RegExp("^" + pattern.replace(/[.+^{$}()|[\\]\\\\]/g, "\\\\$&").replace(/\\*/g, ".*").replace(/\\?/g, ".") + "$")',
			'  : pattern === "." ? null : new RegExp(pattern);',
			"function walk(dir, depth) {",
			"  if (depth > maxDepth) return;",
			"  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {",
			"    const full = path.join(dir, entry.name);",
			"    const isDir = entry.isDirectory();",
			'    const okType = !typeFilter || (typeFilter === "d" || typeFilter === "dir" ? isDir : !isDir);',
			"    const okName = !regex || regex.test(entry.name);",
			"    if (okType && okName) process.stdout.write(full + '\\n');",
			"    if (isDir) walk(full, depth + 1);",
			"  }",
			"}",
			"walk(root, 1);",
			"",
		].join("\n"),
	);
	chmodSync(fdPath, 0o755);
	const previousPath = process.env.PATH;
	process.env.PATH = previousPath ? `${shimDir}${delimiter}${previousPath}` : shimDir;
	return () => {
		if (previousPath === undefined) delete process.env.PATH;
		else process.env.PATH = previousPath;
		rmSync(shimDir, { recursive: true, force: true });
	};
}

function createProject(): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "vetta-remote-project-")));
	mkdirSync(join(root, "src/it's here"), { recursive: true });
	writeFileSync(join(root, "src/server.ts"), "const port = 3000;\nexport const cost = '$HOME';\n");
	writeFileSync(join(root, "src/it's here/notes.md"), "port forwarding\n");
	writeFileSync(join(root, "README.md"), "# demo\n");
	return root;
}

function createTools(remoteCwd: string) {
	const environment = createSshCodingToolEnvironment({
		connection: createLoopbackSshConnection(),
		remoteCwd,
		editPathPolicy: { getRejectionReason: () => undefined },
		writePathPolicy: { getRejectionReason: () => undefined },
	});
	return async (name: string, input: Record<string, unknown>): Promise<string> => {
		const tool = environment.registrations.find((item) => item.tool.name === name)?.tool;
		if (!tool) throw new Error(`tool not registered: ${name}`);
		const result: RuntimeToolResult = await tool.execute({
			sessionId: "s",
			turnId: "t",
			toolCallId: "c",
			input,
			signal: new AbortController().signal,
		} as never);
		return result.content.map((item) => (item.type === "text" ? item.text : "")).join("");
	};
}

describe("远程项目里的搜索工具（经回环 SSH 跑在真实 shell 上）", () => {
	let cleanupFdShim = () => {};
	beforeAll(() => {
		cleanupFdShim = ensureFdShimOnPath();
	});
	afterAll(() => {
		cleanupFdShim();
	});

	it("grep 搜的是远端项目，命中按 path:line: text 返回", async () => {
		const run = createTools(createProject());
		const output = await run("grep", { pattern: "port" });
		expect(output).toMatch(/^src\/server\.ts:1: const port = 3000;$/m);
		expect(output).toContain("src/it's here/notes.md:1:");
	});

	it("搜索模式里的 shell 元字符按字面量到达 ripgrep，不会被远端 shell 展开", async () => {
		const run = createTools(createProject());
		const output = await run("grep", { pattern: "'$HOME'", literal: true });
		expect(output).toContain("src/server.ts:2:");
	});

	it("glob、find 与 dir_tree 列出的是远端的文件", async () => {
		const run = createTools(createProject());
		expect((await run("glob", { pattern: "**/*.ts" })).trim()).toBe("src/server.ts");
		expect(await run("find", { pattern: "*.md" })).toContain("README.md");
		const tree = await run("dir_tree", {});
		expect(tree).toContain("src");
		expect(tree).toContain("server.ts");
	});

	it("路径不存在时照常报找不到，而不是静默给出空结果", async () => {
		const run = createTools(createProject());
		await expect(run("grep", { pattern: "x", path: "missing" })).rejects.toThrow(/Path not found/);
	});
});
