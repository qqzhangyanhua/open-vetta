import { describe, expect, it, vi } from "vitest";
import type {
	PluginAiApi,
	PluginAiCompleteRequest,
	PluginAiCompleteResult,
	PluginAiStreamOptions,
} from "@vetta-org/plugin-sdk";
import {
	TASK_REFINEMENT_SYSTEM_PROMPT,
	TaskRefinementService,
} from "../src/task-refinement";

function aiResult(text: string): PluginAiCompleteResult {
	return {
		modelKey: "default",
		text,
		stopReason: "stop",
		usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
	};
}

function fakeAi(
	stream: (
		request: PluginAiCompleteRequest,
		options?: PluginAiStreamOptions,
	) => Promise<PluginAiCompleteResult>,
): PluginAiApi & { requests: PluginAiCompleteRequest[] } {
	const requests: PluginAiCompleteRequest[] = [];
	return {
		requests,
		listModels: async () => ({ defaultModel: null, models: [] }),
		complete: async () => {
			throw new Error("complete is unused");
		},
		stream: (request, options) => {
			requests.push(request);
			return stream(request, options);
		},
		chat: async () => {
			throw new Error("chat is unused");
		},
	};
}

describe("TaskRefinementService", () => {
	it("aggregates the streamed Markdown brief from the host default model", async () => {
		const brief = [
			"## 背景/目标",
			"",
			"修复登录按钮点击无响应。",
			"",
			"## 验收标准",
			"",
			"- 点击登录后进入首页",
			"",
			"## 实现建议",
			"",
			"检查点击处理函数是否被禁用。",
		].join("\n");
		const ai = fakeAi(async () => aiResult(`\n${brief}\n`));
		const service = new TaskRefinementService(ai);

		await expect(service.refine("  登录按钮点了没反应  ")).resolves.toBe(brief);
		expect(ai.requests).toEqual([
			{
				systemPrompt: TASK_REFINEMENT_SYSTEM_PROMPT,
				prompt: "登录按钮点了没反应",
				temperature: 0.3,
			},
		]);
		expect(TASK_REFINEMENT_SYSTEM_PROMPT).toContain("背景/目标");
		expect(TASK_REFINEMENT_SYSTEM_PROMPT).toContain("验收标准");
		expect(TASK_REFINEMENT_SYSTEM_PROMPT).toContain("实现建议");
	});

	it("sends the current conversation model when one is selected", async () => {
		const ai = fakeAi(async () => aiResult("## 背景/目标\n修好登录"));
		const service = new TaskRefinementService(ai);

		await expect(
			service.refine("fix login", { modelKey: "  grok/grok-4.6  " }),
		).resolves.toBe("## 背景/目标\n修好登录");
		expect(ai.requests).toEqual([
			{
				modelKey: "grok/grok-4.6",
				systemPrompt: TASK_REFINEMENT_SYSTEM_PROMPT,
				prompt: "fix login",
				temperature: 0.3,
			},
		]);
	});

	it("forwards incremental text snapshots in order", async () => {
		const seen: string[] = [];
		const stream = vi.fn(
			async (_request: PluginAiCompleteRequest, options?: PluginAiStreamOptions) => {
				let text = "";
				for (const delta of ["## 背景", "/目标\n", "修好登录"]) {
					text += delta;
					options?.onTextDelta?.({ delta, text });
				}
				return aiResult(text);
			},
		);
		const service = new TaskRefinementService(fakeAi(stream));

		await expect(
			service.refine("fix login", { onTextDelta: (text) => seen.push(text) }),
		).resolves.toBe("## 背景/目标\n修好登录");
		expect(seen).toEqual(["## 背景", "## 背景/目标\n", "## 背景/目标\n修好登录"]);
	});

	it("throws before calling the model when the draft is empty", async () => {
		const ai = fakeAi(async () => aiResult("unused"));
		const service = new TaskRefinementService(ai);

		await expect(service.refine("   \n\t")).rejects.toThrow("task draft is empty");
		expect(ai.requests).toEqual([]);
	});

	it("throws when the model returns only whitespace", async () => {
		const service = new TaskRefinementService(
			fakeAi(async () => aiResult("  \n\t")),
		);

		await expect(service.refine("fix login")).rejects.toThrow(
			"task refinement returned empty content",
		);
	});

	it("propagates stream failures", async () => {
		const failure = new Error("provider unavailable");
		const service = new TaskRefinementService(
			fakeAi(async () => {
				throw failure;
			}),
		);

		await expect(service.refine("fix login")).rejects.toBe(failure);
	});
});
