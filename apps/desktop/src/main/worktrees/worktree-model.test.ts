import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	mergeSetupCopyPaths,
	normalizeSafeCopyPath,
	parseGitHubRemoteUrl,
	parseOrcaYamlSetupConfig,
	parseSetupConfig,
	parseWorktreeInclude,
	pendingResolved,
	pickGitHubRemote,
	pullRequestBranch,
	setupConfigHash,
	uniqueBranchName,
} from "./worktree-model.js";

describe("GitHub remotes", () => {
	it("reads owner and repository from the URL forms git accepts", () => {
		for (const url of [
			"https://github.com/acme/widgets.git",
			"https://token@github.com/acme/widgets",
			"git@github.com:acme/widgets.git",
			"ssh://git@github.com/acme/widgets.git",
		]) {
			expect(parseGitHubRemoteUrl(url)).toEqual({ owner: "acme", repo: "widgets" });
		}
		expect(parseGitHubRemoteUrl("https://gitlab.com/acme/widgets.git")).toBeNull();
	});

	it("prefers upstream in a fork, then origin, then any GitHub remote", () => {
		const config = [
			"remote.mine.url git@github.com:me/widgets.git",
			"remote.origin.url git@github.com:me/widgets.git",
			"remote.upstream.url https://github.com/acme/widgets.git",
		].join("\n");
		expect(pickGitHubRemote(config)).toEqual({ remote: "upstream", owner: "acme", repo: "widgets" });
		expect(
			pickGitHubRemote("remote.mirror.url https://example.com/x.git\nremote.gh.url git@github.com:a/b.git"),
		).toEqual({ remote: "gh", owner: "a", repo: "b" });
		expect(pickGitHubRemote("remote.origin.url /srv/repo.git")).toBeNull();
	});
});

describe("branch names", () => {
	it("keeps a pull request's own branch name, and puts a fork's on pr/<n>", () => {
		expect(pullRequestBranch({ number: 7, headRef: "feature-x", crossRepository: false })).toBe("feature-x");
		expect(pullRequestBranch({ number: 9, headRef: "main", crossRepository: true })).toBe("pr/9");
	});

	it("numbers a generated name that is taken", () => {
		expect(uniqueBranchName("fix", new Set())).toBe("vetta/fix");
		expect(uniqueBranchName("fix", new Set(["vetta/fix", "vetta/fix-2"]))).toBe("vetta/fix-3");
	});
});

describe("files an apply left to merge", () => {
	const id = (content: Buffer | null) => content?.toString("utf8") ?? null;
	const conflict = { path: "/repo/app.ts", kind: "conflict" as const, contentId: null };
	const unmerged = { path: "/repo/logo.bin", kind: "unmerged" as const, contentId: "as left" };

	it("counts a conflict resolved once no marker line is left, or the file is gone", () => {
		const marked = "<<<<<<< project\nmine\n=======\ntheirs\n>>>>>>> worktree\n";
		expect(pendingResolved(conflict, Buffer.from(marked), id)).toBe(false);
		expect(pendingResolved(conflict, Buffer.from(">>>>>>> worktree\n"), id)).toBe(false);
		expect(pendingResolved(conflict, Buffer.from("mine and theirs\n"), id)).toBe(true);
		// A marker quoted inside a line is not one.
		expect(pendingResolved(conflict, Buffer.from('const s = "<<<<<<< project";\n'), id)).toBe(true);
		expect(pendingResolved(conflict, null, id)).toBe(true);
	});

	it("counts a file that could not be merged line by line handled once it is no longer as the apply left it", () => {
		expect(pendingResolved(unmerged, Buffer.from("as left"), id)).toBe(false);
		expect(pendingResolved(unmerged, Buffer.from("picked a side"), id)).toBe(true);
		expect(pendingResolved(unmerged, null, id)).toBe(true);
	});
});

describe("worktree lifecycle configuration parsing and approval hashing", () => {
	it("normalizes safe relative copy paths and rejects traversal or internal git/worktree directories", () => {
		expect(normalizeSafeCopyPath(".env")).toBe(".env");
		expect(normalizeSafeCopyPath("./apps/web/.env.local/")).toBe("apps/web/.env.local");
		expect(normalizeSafeCopyPath("node_modules")).toBe("node_modules");
		for (const unsafe of [
			"",
			".",
			"./",
			"../.env",
			"a/../b",
			"/etc/passwd",
			"C:\\temp",
			".git",
			".git/hooks",
			".vetta/worktrees",
			".vetta/worktrees/x",
		]) {
			expect(normalizeSafeCopyPath(unsafe)).toBeNull();
		}
	});

	it("parses copy, setup, and archive from .vetta/worktrees.json and preserves legacy hashes when archive is empty", () => {
		const withoutArchive = parseSetupConfig(
			JSON.stringify({ copy: [".env", "./.env", "../bad", ".git/config"], setup: ["bun install"] }),
		);
		expect(withoutArchive).toEqual({ copy: [".env"], setup: ["bun install"], archive: [] });

		const legacyHash = createHash("sha256")
			.update(JSON.stringify({ copy: [".env"], setup: ["bun install"] }))
			.digest("hex");
		expect(setupConfigHash(withoutArchive!)).toBe(legacyHash);

		const withArchive = parseSetupConfig(
			JSON.stringify({ copy: [".env"], setup: ["bun install"], archive: ["docker compose down"] }),
		);
		expect(withArchive).toEqual({
			copy: [".env"],
			setup: ["bun install"],
			archive: ["docker compose down"],
		});
		expect(setupConfigHash(withArchive!)).not.toBe(legacyHash);
	});

	it("parses .worktreeinclude literal paths and orca.yaml lifecycle hooks", () => {
		const include = parseWorktreeInclude(
			["# comment", "", ".env", "./apps/api/.env", "*.secret", "!negated", "../escape", ".env"].join("\n"),
		);
		expect(include).toEqual([".env", "apps/api/.env"]);
		expect(mergeSetupCopyPaths(["node_modules", ".env"], include)).toEqual(["node_modules", ".env", "apps/api/.env"]);

		const orca = parseOrcaYamlSetupConfig(
			[
				"scripts:",
				"  setup: |",
				"    bun install",
				"    bun run db:up",
				"  archive: docker compose down",
				"worktree:",
				"  sharedDirectories:",
				"    - node_modules",
				"  include:",
				"    - .env.local",
				"    - ../outside",
			].join("\n"),
		);
		expect(orca).toEqual({
			copy: ["node_modules", ".env.local"],
			setup: ["bun install\nbun run db:up"],
			archive: ["docker compose down"],
		});
	});
});
