import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextLastRunFields, type ScheduledTask } from "./task-storage.js";

const disk = vi.hoisted(() => ({ unreadable: new Set<string>(), unmovable: new Set<string>() }));

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	const named = (path: unknown, names: ReadonlySet<string>) => [...names].some((name) => String(path).endsWith(name));
	const tooManyFiles = () => Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" });
	return {
		...actual,
		readFile: async (...args: Parameters<typeof actual.readFile>) => {
			if (named(args[0], disk.unreadable)) throw tooManyFiles();
			return await actual.readFile(...args);
		},
		rename: async (...args: Parameters<typeof actual.rename>) => {
			if (named(args[0], disk.unmovable)) throw tooManyFiles();
			await actual.rename(...args);
		},
	};
});

describe("updateTaskLastRun fields", () => {
	it("keeps the previous lastRunStatus when a run is skipped while still recording the time", () => {
		expect(nextLastRunFields({ lastRunAt: 10, lastRunStatus: "success" }, "skipped", 20)).toEqual({
			lastRunAt: 20,
			lastRunStatus: "success",
		});
		expect(nextLastRunFields({ lastRunAt: 10, lastRunStatus: null }, "skipped", 20)).toEqual({
			lastRunAt: 20,
			lastRunStatus: null,
		});
	});

	it("replaces the status after an executed run succeeds or fails", () => {
		expect(nextLastRunFields({ lastRunAt: 10, lastRunStatus: "failed" }, "success", 20)).toEqual({
			lastRunAt: 20,
			lastRunStatus: "success",
		});
		expect(nextLastRunFields({ lastRunAt: 10, lastRunStatus: "success" }, "failed", 20)).toEqual({
			lastRunAt: 20,
			lastRunStatus: "failed",
		});
	});
});

describe("task store on disk", () => {
	let home: string;
	let store: typeof import("./task-storage.js");
	const tasksFile = () => join(home, "automations.json");
	const savedTaskIds = () =>
		(JSON.parse(readFileSync(tasksFile(), "utf-8")) as { tasks: ScheduledTask[] }).tasks.map((task) => task.id);
	const task = (id: string) => ({ id, name: id, enabled: true }) as ScheduledTask;
	const add = (id: string) =>
		store.mutateTasks((tasks) => {
			tasks.push(task(id));
		});

	beforeEach(async () => {
		home = mkdtempSync(join(tmpdir(), "vetta-task-storage-"));
		vi.stubEnv("VETTA_HOME", home);
		vi.resetModules();
		store = await import("./task-storage.js");
	});

	afterEach(() => {
		disk.unreadable.clear();
		disk.unmovable.clear();
		vi.unstubAllEnvs();
		rmSync(home, { recursive: true, force: true });
	});

	it("starts empty when nothing has been saved, and keeps what is added", async () => {
		expect(await store.loadTasks()).toEqual([]);
		await add("first");
		await add("second");
		expect((await store.loadTasks()).map((item) => item.id)).toEqual(["first", "second"]);
	});

	it("refuses to save over existing tasks it could not read, and works again once they are readable", async () => {
		await add("mine");
		disk.unreadable.add("automations.json");
		await expect(add("new")).rejects.toThrow("EMFILE");
		expect(savedTaskIds()).toEqual(["mine"]);

		disk.unreadable.clear();
		await add("new");
		expect(savedTaskIds()).toEqual(["mine", "new"]);
	});

	it("keeps the app running with no tasks while the file cannot be read", async () => {
		await add("mine");
		disk.unreadable.add("automations.json");
		expect(await store.loadTasks()).toEqual([]);
		expect(savedTaskIds()).toEqual(["mine"]);
	});

	it.each([
		["broken JSON", "{ not json"],
		["a task list of the wrong shape", JSON.stringify({ version: 2, tasks: { mine: {} } })],
	])("sets %s aside before saving new tasks", async (_case, content) => {
		writeFileSync(tasksFile(), content);
		expect(await store.loadTasks()).toEqual([]);
		await add("new");
		expect(savedTaskIds()).toEqual(["new"]);
		const backups = readdirSync(home).filter((name) => name.startsWith("automations.json.corrupt-"));
		expect(backups.map((name) => readFileSync(join(home, name), "utf-8"))).toEqual([content]);
	});

	it("does not save over a damaged file it could not set aside", async () => {
		writeFileSync(tasksFile(), "{ not json");
		disk.unmovable.add("automations.json");
		await expect(add("new")).rejects.toThrow("EMFILE");
		expect(readFileSync(tasksFile(), "utf-8")).toBe("{ not json");
	});

	it("retries moving the old task list over when it could not be read the first time", async () => {
		writeFileSync(
			join(home, "scheduled-tasks.json"),
			JSON.stringify([
				{
					id: "old",
					name: "Daily",
					prompt: "hi",
					cron: "0 9 * * *",
					enabled: true,
					createdAt: 1,
					updatedAt: 1,
					lastRunAt: null,
					lastRunStatus: null,
				},
			]),
		);
		disk.unreadable.add("scheduled-tasks.json");
		await expect(add("new")).rejects.toThrow("EMFILE");

		disk.unreadable.clear();
		await add("new");
		expect(savedTaskIds()).toEqual(["old", "new"]);
	});
});
