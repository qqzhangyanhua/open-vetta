import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyWorktreeEntry } from "./worktree-cow-copy.js";

let scratch: string;
let mainDir: string;
let worktreeDir: string;
let outsideDir: string;

function write(filePath: string, content: string): void {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, content, "utf8");
}

beforeEach(() => {
	scratch = realpathSync(mkdtempSync(join(tmpdir(), "vetta-cow-copy-")));
	mainDir = join(scratch, "main");
	worktreeDir = join(scratch, "main", ".vetta", "worktrees", "feature");
	outsideDir = join(scratch, "outside");
	mkdirSync(mainDir, { recursive: true });
	mkdirSync(worktreeDir, { recursive: true });
	mkdirSync(outsideDir, { recursive: true });
});

afterEach(() => {
	rmSync(scratch, { recursive: true, force: true });
});

describe("Copy-on-Write worktree file and directory cloning", () => {
	it("clones single files and directories with Copy-on-Write isolation, preserving modes and intra-repo symlinks", async () => {
		write(join(mainDir, ".env"), "DATABASE_URL=postgres://localhost/dev\n");
		write(join(mainDir, "scripts", "boot.sh"), "#!/bin/sh\necho ok\n");
		if (process.platform !== "win32") {
			chmodSync(join(mainDir, "scripts", "boot.sh"), 0o755);
		}
		write(join(mainDir, "node_modules", "pkg-a", "index.js"), "export const v = 1;\n");
		mkdirSync(join(mainDir, "node_modules", ".bin"), { recursive: true });
		if (process.platform !== "win32") {
			symlinkSync("../pkg-a/index.js", join(mainDir, "node_modules", ".bin", "pkg-a"));
		}

		const envEntry = await copyWorktreeEntry(mainDir, worktreeDir, ".env");
		const scriptEntry = await copyWorktreeEntry(mainDir, worktreeDir, "scripts/boot.sh");
		const modulesEntry = await copyWorktreeEntry(mainDir, worktreeDir, "node_modules");

		expect(envEntry?.path).toBe(".env");
		expect(["cow", "copy"]).toContain(envEntry?.strategy);
		expect(scriptEntry?.path).toBe("scripts/boot.sh");
		expect(modulesEntry?.path).toBe("node_modules");
		if (process.platform === "darwin") {
			expect(envEntry?.strategy).toBe("cow");
			expect(modulesEntry?.strategy).toBe("cow");
		}

		expect(readFileSync(join(worktreeDir, ".env"), "utf8")).toBe("DATABASE_URL=postgres://localhost/dev\n");
		expect(readFileSync(join(worktreeDir, "node_modules", "pkg-a", "index.js"), "utf8")).toBe(
			"export const v = 1;\n",
		);
		if (process.platform !== "win32") {
			expect(statSync(join(worktreeDir, "scripts", "boot.sh")).mode & 0o111).not.toBe(0);
			expect(lstatSync(join(worktreeDir, "node_modules", ".bin", "pkg-a")).isSymbolicLink()).toBe(true);
			expect(readlinkSync(join(worktreeDir, "node_modules", ".bin", "pkg-a"))).toBe("../pkg-a/index.js");
		}

		// Mutating cloned files in the worktree must never mutate the main checkout (CoW != hardlink/symlink).
		write(join(worktreeDir, ".env"), "DATABASE_URL=postgres://localhost/worktree\n");
		write(join(worktreeDir, "node_modules", "pkg-a", "index.js"), "export const v = 2;\n");
		expect(readFileSync(join(mainDir, ".env"), "utf8")).toBe("DATABASE_URL=postgres://localhost/dev\n");
		expect(readFileSync(join(mainDir, "node_modules", "pkg-a", "index.js"), "utf8")).toBe("export const v = 1;\n");
	});

	it("falls back cleanly to regular copy when the filesystem does not support CoW", async () => {
		const payload = createHash("sha256").update("seed").digest("hex").repeat(32);
		write(join(mainDir, ".env.local"), payload);
		write(join(mainDir, "vendor", "lib", "data.txt"), "fallback-tree\n");
		if (process.platform !== "win32") {
			mkdirSync(join(mainDir, "vendor", "bin"), { recursive: true });
			symlinkSync("../lib/data.txt", join(mainDir, "vendor", "bin", "data-link"));
			write(join(outsideDir, "secret.txt"), "TOP_SECRET\n");
			symlinkSync(join(outsideDir, "secret.txt"), join(mainDir, "vendor", "bin", "escape-link"));
		}

		const enotsup = () => Promise.reject(Object.assign(new Error("Operation not supported"), { code: "ENOTSUP" }));
		const fileResult = await copyWorktreeEntry(mainDir, worktreeDir, ".env.local", {
			cloneSingleFile: enotsup,
		});
		const dirResult = await copyWorktreeEntry(mainDir, worktreeDir, "vendor", {
			runDirectoryCow: async () => false,
			cloneSingleFile: enotsup,
		});

		expect(fileResult).toEqual({ path: ".env.local", strategy: "copy" });
		expect(dirResult).toEqual({ path: "vendor", strategy: "copy" });
		expect(readFileSync(join(worktreeDir, ".env.local"), "utf8")).toBe(payload);
		expect(readFileSync(join(worktreeDir, "vendor", "lib", "data.txt"), "utf8")).toBe("fallback-tree\n");
		if (process.platform !== "win32") {
			expect(lstatSync(join(worktreeDir, "vendor", "bin", "data-link")).isSymbolicLink()).toBe(true);
			// Escaping symlink inside fallback directory tree is skipped.
			expect(existsSync(join(worktreeDir, "vendor", "bin", "escape-link"))).toBe(false);
		}
	});

	it("blocks path traversal, .git, .vetta/worktrees, and source or destination symlinks escaping their roots", async () => {
		write(join(outsideDir, "id_rsa"), "PRIVATE_KEY\n");
		write(join(mainDir, ".git", "config"), "[core]\n");
		write(join(worktreeDir, ".git"), "gitdir: /fake/gitdir\n");
		write(join(mainDir, "config", "app.env"), "SAFE=1\n");

		for (const forbidden of [
			"../outside/id_rsa",
			".",
			"./",
			".git",
			".git/config",
			".vetta/worktrees",
			".vetta/worktrees/feature",
			"missing-file.env",
		]) {
			expect(await copyWorktreeEntry(mainDir, worktreeDir, forbidden)).toBeNull();
		}
		// Worktree's `.git` pointer file was not overwritten.
		expect(readFileSync(join(worktreeDir, ".git"), "utf8")).toBe("gitdir: /fake/gitdir\n");

		if (process.platform !== "win32") {
			// 1. Top-level symlink in main pointing outside main.
			symlinkSync(join(outsideDir, "id_rsa"), join(mainDir, ".env.leak"));
			expect(await copyWorktreeEntry(mainDir, worktreeDir, ".env.leak")).toBeNull();
			expect(existsSync(join(worktreeDir, ".env.leak"))).toBe(false);

			// 2. Intermediate directory symlink in main pointing outside main.
			symlinkSync(outsideDir, join(mainDir, "linked-outside"));
			expect(await copyWorktreeEntry(mainDir, worktreeDir, "linked-outside/id_rsa")).toBeNull();
			expect(existsSync(join(worktreeDir, "linked-outside"))).toBe(false);

			// 3. Untrusted branch/PR in worktree placed a directory symlink `config -> outsideDir`;
			// copying `config/app.env` from main must NOT follow `worktree/config` to write into `outsideDir`!
			symlinkSync(outsideDir, join(worktreeDir, "config"));
			expect(await copyWorktreeEntry(mainDir, worktreeDir, "config/app.env")).toBeNull();
			expect(existsSync(join(outsideDir, "app.env"))).toBe(false);
		}
	});
});
