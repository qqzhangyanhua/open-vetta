import { describe, expect, it } from "vitest";
import { buildWorkspaceStatusBarSummary } from "./workspace-status-bar-model";

describe("buildWorkspaceStatusBarSummary", () => {
	it("reports no signal when workspace has no active ports, tasks, todos, or context usage", () => {
		const summary = buildWorkspaceStatusBarSummary({
			surface: "conversation",
			advertisedUrls: [],
			sshForwards: [],
			backgroundTasks: [],
			activeSubagentCount: 0,
			todoItems: [],
			contextUsage: null,
			isCompacting: false,
		});
		expect(summary).toEqual({
			portCount: 0,
			runningTaskCount: 0,
			todos: null,
			context: null,
			hasAnySignal: false,
		});
	});

	it("deduplicates ports across advertised URLs, SSH forwards, and running task output and aggregates tasks/todos/context", () => {
		const summary = buildWorkspaceStatusBarSummary({
			surface: "conversation",
			advertisedUrls: [
				{
					url: "http://localhost:5173",
					origin: "http://localhost:5173",
					host: "localhost",
					hostKind: "loopback",
					protocol: "http",
					port: 5173,
					cwd: "/work/open-vetta",
					sourceKind: "terminal",
					sourceId: "t-1",
					lastSeenAt: 2,
				},
			],
			sshForwards: [
				{
					hostId: "h1",
					remotePort: 5173,
					localPort: 5173,
					source: "manual",
					status: "active",
					createdAt: 1,
				},
				{
					hostId: "h1",
					remotePort: 8080,
					localPort: 8080,
					source: "manual",
					status: "active",
					createdAt: 1,
				},
				{
					hostId: "h1",
					remotePort: 9000,
					localPort: 9000,
					source: "manual",
					status: "failed",
					createdAt: 1,
				},
			],
			backgroundTasks: [
				{
					id: "task-1",
					command: "bun run dev",
					cwd: "/work/open-vetta",
					status: "running",
					outputFile: "/tmp/task-1.log",
					exitCode: undefined,
					startedAt: 1,
					tail: "Listening on http://localhost:5173 and http://127.0.0.1:3000",
				},
				{
					id: "task-2",
					command: "echo done",
					cwd: "/work/open-vetta",
					status: "completed",
					outputFile: "/tmp/task-2.log",
					exitCode: 0,
					startedAt: 1,
					tail: "http://localhost:4000",
				},
			],
			activeSubagentCount: 2,
			todoItems: [
				{ id: 1, content: "Step 1", status: "done" },
				{ id: 2, content: "Step 2", status: "in_progress" },
				{ id: 3, content: "Step 3", status: "pending" },
			],
			contextUsage: { percent: 92, contextTokens: 184_000, contextWindow: 200_000 },
			isCompacting: false,
		});

		// 5173 去重 + 8080（listening SSH）+ 3000（running task 输出）= 3；已结束任务 4000 与 failed SSH 9000 不计入。
		expect(summary.portCount).toBe(3);
		expect(summary.runningTaskCount).toBe(3);
		expect(summary.todos).toEqual({ done: 1, total: 3 });
		expect(summary.context).toMatchObject({
			percent: 92,
			percentLabel: "92%",
			critical: true,
			compacting: false,
		});
		expect(summary.hasAnySignal).toBe(true);
	});

	it("omits conversation context usage in external-terminal surface while still reporting ports", () => {
		const summary = buildWorkspaceStatusBarSummary({
			surface: "external-terminal",
			advertisedUrls: [
				{
					url: "http://localhost:3000",
					origin: "http://localhost:3000",
					host: "localhost",
					hostKind: "loopback",
					protocol: "http",
					port: 3000,
					cwd: "/work/open-vetta",
					sourceKind: "external-invocation",
					sourceId: "inv-1",
					lastSeenAt: 2,
				},
			],
			sshForwards: [],
			backgroundTasks: [],
			activeSubagentCount: 0,
			todoItems: [],
			contextUsage: { percent: 45, contextTokens: 90_000, contextWindow: 200_000 },
			isCompacting: false,
		});

		expect(summary.portCount).toBe(1);
		expect(summary.context).toBeNull();
		expect(summary.hasAnySignal).toBe(true);
	});
});
