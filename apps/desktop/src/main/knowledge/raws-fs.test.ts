import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 知识库根落在每个用例自己的临时目录；日志与主进程 i18n 加载时会碰真实的 Vetta 主目录和 Electron，一并替换。
const layout = vi.hoisted(() => ({ root: "" }));
vi.mock("./knowledge-layout.js", () => ({ getKnowledgeRoot: () => layout.root }));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ info: () => {}, warn: () => {} }) }));
vi.mock("../i18n/index.js", () => ({ mainT: (key: string) => key }));

import { deleteKnowledgeBase, deleteKnowledgeEntry } from "./raws-fs.js";
import { beginRound, endRound } from "./raws-lock.js";

/** 加工锁靠权限位生效：Windows 上不加锁，root 不受权限位限制。 */
const permissionsEnforced = process.platform !== "win32" && process.getuid?.() !== 0;

async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
	for (const [relPath, content] of Object.entries(files)) {
		await mkdir(dirname(join(dir, relPath)), { recursive: true });
		await writeFile(join(dir, relPath), content);
	}
}

async function modeOf(path: string): Promise<number> {
	return (await stat(path)).mode & 0o777;
}

async function namesIn(dir: string): Promise<string[]> {
	return (await readdir(dir)).sort();
}

describe.skipIf(!permissionsEnforced)("deleting from raws/ while a processing round holds the lock", () => {
	let raws = "";

	beforeEach(async () => {
		layout.root = await mkdtemp(join(tmpdir(), "vetta-raws-lock-"));
		raws = join(layout.root, "raws");
		await writeFiles(raws, {
			"team/notes.md": "notes",
			"team/docs/guide.md": "guide",
			"team/docs/drafts/plan.md": "plan",
			"archive/readme.md": "readme",
			"archive/2025/report.md": "report",
		});
	});

	afterEach(async () => {
		// endRound 清掉进程内的轮次标记，并把 raws 整树恢复可写（用例中途失败时还锁着），之后才删得掉临时目录。
		await endRound();
		await rm(layout.root, { recursive: true, force: true });
	});

	it("deletes a non-empty folder and locks the rest of the knowledge base again", async () => {
		await beginRound();

		await deleteKnowledgeEntry("team", "docs");

		expect(await namesIn(join(raws, "team"))).toEqual(["notes.md"]);
		expect(await modeOf(join(raws, "team"))).toBe(0o555);
		expect(await modeOf(join(raws, "team", "notes.md"))).toBe(0o444);
	});

	it("deletes a whole non-empty knowledge base and locks the others again", async () => {
		await beginRound();

		await deleteKnowledgeBase("archive");

		expect(await namesIn(raws)).toEqual(["team"]);
		expect(await modeOf(raws)).toBe(0o555);
		expect(await modeOf(join(raws, "team", "docs", "drafts"))).toBe(0o555);
		expect(await modeOf(join(raws, "team", "docs", "drafts", "plan.md"))).toBe(0o444);
	});

	it("keeps the user's own permissions when no round is running", async () => {
		await chmod(join(raws, "team", "notes.md"), 0o600);
		await chmod(join(raws, "team"), 0o700);

		await deleteKnowledgeEntry("team", "docs");

		expect(await namesIn(join(raws, "team"))).toEqual(["notes.md"]);
		expect(await modeOf(join(raws, "team"))).toBe(0o700);
		expect(await modeOf(join(raws, "team", "notes.md"))).toBe(0o600);
	});

	it("deletes a symlinked folder without changing the permissions of the folder it points to", async () => {
		const outside = join(layout.root, "outside");
		await writeFiles(outside, { "secret.md": "secret" });
		await chmod(join(outside, "secret.md"), 0o600);
		await chmod(outside, 0o700);
		await symlink(outside, join(raws, "team", "linked"));
		await beginRound();

		await deleteKnowledgeEntry("team", "linked");

		expect(await namesIn(join(raws, "team"))).toEqual(["docs", "notes.md"]);
		expect(await namesIn(outside)).toEqual(["secret.md"]);
		expect(await modeOf(outside)).toBe(0o700);
		expect(await modeOf(join(outside, "secret.md"))).toBe(0o600);
	});
});
