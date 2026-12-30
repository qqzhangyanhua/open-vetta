import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatQuickCommandPayload } from "../../shared/terminal-quick-commands.js";
import { TerminalQuickCommandsService } from "./quick-commands-service.js";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await rm(dir, { recursive: true, force: true });
	}
});

describe("TerminalQuickCommandsService", () => {
	it("persists global and project-scoped quick commands, updates, deletes, and discovers project scripts", async () => {
		const dir = await mkdtemp(join(tmpdir(), "vetta-quick-commands-"));
		tempDirs.push(dir);
		const projectDir = join(dir, "repo");
		const otherProjectDir = join(dir, "other");
		const storagePath = join(dir, "terminal-quick-commands.json");

		await writeFile(join(dir, "placeholder"), "");
		const { mkdir } = await import("node:fs/promises");
		await mkdir(projectDir, { recursive: true });
		await mkdir(otherProjectDir, { recursive: true });
		await writeFile(join(projectDir, "bun.lock"), "");
		await writeFile(
			join(projectDir, "package.json"),
			JSON.stringify({
				name: "demo",
				scripts: {
					dev: "vite",
					"test:unit": "vitest run",
					"//comment": "ignored",
				},
			}),
		);
		await writeFile(
			join(projectDir, "Makefile"),
			[
				".PHONY: build clean",
				"build: ## compile binary",
				"\tgo build ./...",
				"_internal:",
				"\techo hidden",
				"clean:",
				"\trm -rf dist",
			].join("\n"),
		);

		let tick = 1000;
		const service = new TerminalQuickCommandsService({
			storagePath,
			now: () => ++tick,
			readWorktreeSetupCommands: async () => ["bun install --frozen-lockfile"],
		});

		const globalCmd = await service.save({
			label: "Compact context",
			command: "/compact",
			scope: "global",
			appendEnter: true,
		});
		const projectCmd = await service.save({
			label: "Git status",
			command: "git status -sb",
			scope: "project",
			projectCwd: `${projectDir}/`,
			appendEnter: false,
		});
		await service.save({
			label: "Other repo command",
			command: "echo other",
			scope: "project",
			projectCwd: otherProjectDir,
		});

		// Fresh instance verifies real JSON persistence on disk
		const reloaded = new TerminalQuickCommandsService({
			storagePath,
			readWorktreeSetupCommands: async () => ["bun install --frozen-lockfile"],
		});
		const snapshot = await reloaded.list(projectDir);

		// Project commands come first, then global; other projects are excluded
		expect(snapshot.commands.map((item) => [item.label, item.scope, item.appendEnter])).toEqual([
			["Git status", "project", false],
			["Compact context", "global", true],
		]);
		expect(snapshot.discovered).toEqual([
			{ id: "pkg:dev", label: "dev", command: "bun run dev", source: "package.json" },
			{ id: "pkg:test:unit", label: "test:unit", command: "bun run test:unit", source: "package.json" },
			{ id: "make:build", label: "make build", command: "make build", source: "makefile" },
			{ id: "make:clean", label: "make clean", command: "make clean", source: "makefile" },
			{
				id: "wt-setup:0",
				label: "worktree setup",
				command: "bun install --frozen-lockfile",
				source: "worktree-setup",
			},
		]);

		// Updating keeps id and updates command text
		const updated = await reloaded.save({
			id: projectCmd.id,
			label: "Git status short",
			command: "git status --short",
			scope: "project",
			projectCwd: projectDir,
			appendEnter: true,
		});
		expect(updated.id).toBe(projectCmd.id);
		expect(updated.command).toBe("git status --short");

		// Deleting removes the command
		expect(await reloaded.delete(globalCmd.id)).toBe(true);
		expect(await reloaded.delete("nonexistent")).toBe(false);
		const afterDelete = await reloaded.list(projectDir);
		expect(afterDelete.commands.map((item) => item.id)).toEqual([projectCmd.id]);

		// Payload formatting honors appendEnter and normalizes LF to CR
		expect(formatQuickCommandPayload("echo hi\necho bye", true)).toBe("echo hi\recho bye\r");
		expect(formatQuickCommandPayload("git commit -m '", false)).toBe("git commit -m '");
	});
});
