import { describe, expect, it } from "vitest";
import { createExternalInvocationProgramStatusNotifier } from "./program-status-notifications.js";

describe("createExternalInvocationProgramStatusNotifier", () => {
	it("notifies on blocked entry, deduplicates identical blocked reports, and re-notifies after recovery or new prompt", () => {
		const blocked: Array<Record<string, unknown>> = [];
		const completed: Array<Record<string, unknown>> = [];
		const notifier = createExternalInvocationProgramStatusNotifier({
			getSessionPath: (sessionId) => (sessionId === "s1" ? "/sessions/s1.jsonl" : null),
			notifyBlocked: (input) => blocked.push(input),
			notifyTurnComplete: (input) => completed.push(input),
		});

		const working = { state: "working" as const, message: "Editing", observedAt: 1 };
		const permA = { state: "blocked" as const, kind: "permission" as const, message: "approve Write", observedAt: 2 };
		const permB = { state: "blocked" as const, kind: "permission" as const, message: "approve Bash", observedAt: 3 };

		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			cwd: "/work/app",
			previous: working,
			current: permA,
		});
		// 相同阻塞签名重复推送时不刷屏。
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			cwd: "/work/app",
			previous: permA,
			current: { ...permA, observedAt: 20 },
		});
		expect(blocked).toEqual([
			{
				sessionPath: "/sessions/s1.jsonl",
				cwd: "/work/app",
				agentLabel: "Claude Code",
				kind: "permission",
				message: "approve Write",
			},
		]);

		// 换成另一条审批提示会再次提醒。
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			cwd: "/work/app",
			previous: permA,
			current: permB,
		});
		expect(blocked).toHaveLength(2);

		// 恢复 working 后再次遇到同一条审批提示，也会重新提醒。
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			cwd: "/work/app",
			previous: permB,
			current: working,
		});
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			cwd: "/work/app",
			previous: working,
			current: permB,
		});
		expect(blocked).toHaveLength(3);
		expect(completed).toEqual([]);
	});

	it("notifies turn completion/error only when transitioning out of active work and stays silent on idle or exit", () => {
		const blocked: Array<Record<string, unknown>> = [];
		const completed: Array<Record<string, unknown>> = [];
		const notifier = createExternalInvocationProgramStatusNotifier({
			getSessionPath: () => "/sessions/s1.jsonl",
			notifyBlocked: (input) => blocked.push(input),
			notifyTurnComplete: (input) => completed.push(input),
		});

		const idle = { state: "idle" as const, observedAt: 1 };
		const working = { state: "working" as const, observedAt: 2 };
		const done = { state: "done" as const, message: "Turn complete in 12s", observedAt: 3 };
		const error = { state: "error" as const, message: "Command failed", observedAt: 4 };

		// 初始直接 idle / done 不误报。
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "grok",
			agentLabel: "Grok",
			cwd: "/work/app",
			previous: null,
			current: idle,
		});
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "grok",
			agentLabel: "Grok",
			cwd: "/work/app",
			previous: idle,
			current: done,
		});
		expect(completed).toEqual([]);

		// working -> done 通知完成。
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "grok",
			agentLabel: "Grok",
			cwd: "/work/app",
			previous: working,
			current: done,
		});
		// working -> error 通知出错。
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "grok",
			agentLabel: "Grok",
			cwd: "/work/app",
			previous: working,
			current: error,
		});
		// 进程退出清空状态时不误报。
		notifier.handle({
			sessionId: "s1",
			invocationId: "inv-1",
			agentId: "grok",
			agentLabel: "Grok",
			cwd: "/work/app",
			previous: working,
			current: null,
		});

		expect(completed).toEqual([
			{
				sessionPath: "/sessions/s1.jsonl",
				cwd: "/work/app",
				agentLabel: "Grok",
				outcome: "completed",
				message: "Turn complete in 12s",
			},
			{
				sessionPath: "/sessions/s1.jsonl",
				cwd: "/work/app",
				agentLabel: "Grok",
				outcome: "error",
				message: "Command failed",
			},
		]);
		expect(blocked).toEqual([]);
	});
});
