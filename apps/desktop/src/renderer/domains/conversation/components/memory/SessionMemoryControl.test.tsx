// @vitest-environment jsdom

import type { DesktopMemoryApi, GenerateGlobalMemoryResult, SaveMemoryCandidate } from "@/shared/memory";
import { i18n, initI18n } from "@shared/i18n";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionMemoryElements } from "./sessionMemoryElements";
import { useMemoryReviewModel } from "./useMemoryReviewModel";

class ResizeObserverStub {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}

beforeEach(async () => {
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches: false,
		media: query,
		onchange: null,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		addListener: vi.fn(),
		removeListener: vi.fn(),
		dispatchEvent: vi.fn(() => true),
	}));
	HTMLElement.prototype.scrollIntoView = vi.fn();
	HTMLElement.prototype.hasPointerCapture = () => false;
	HTMLElement.prototype.setPointerCapture = vi.fn();
	HTMLElement.prototype.releasePointerCapture = () => undefined;
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function reviewClient(client: Pick<DesktopMemoryApi, "generate" | "save">): DesktopMemoryApi {
	return {
		listGlobal: async () => [],
		listProjects: async () => [],
		generate: client.generate,
		save: client.save,
		getReadEnabled: async () => true,
		setReadEnabled: async (enabled) => enabled,
		getProjectReadEnabled: async () => true,
		setProjectReadEnabled: async (enabled) => enabled,
		getModelOverride: async () => null,
		setModelOverride: async () => undefined,
		listModels: async () => [],
		updateEntry: async () => undefined,
		deleteEntry: async () => undefined,
		setPinned: async (input) => ({
			id: input.id,
			text: "unused",
			category: "other",
			recordedAt: "2026-10-28",
		}),
		listKnownProjects: async () => [],
		deleteOrphanedProjectMemory: async () => [],
		reattachOrphanedProjectMemory: async () => [],
	};
}

function Harness({
	client,
	runtimeId,
}: {
	readonly client: DesktopMemoryApi | null;
	readonly runtimeId: string | null;
}): JSX.Element {
	const model = useMemoryReviewModel(runtimeId, client);
	const { menu, panel } = sessionMemoryElements(model);
	return (
		<div>
			{menu}
			{panel}
			<button type="button">发送</button>
		</div>
	);
}

const CANDIDATE = {
	id: "11111111-1111-4111-8111-111111111111",
	text: "我住在昆山",
	category: "location" as const,
	scope: "global" as const,
};

async function openMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
	await user.click(screen.getByRole("button", { name: "更多" }));
	await user.click(await screen.findByRole("menuitem", { name: "生成记忆" }));
}

describe("会话记忆审阅", () => {
	it("打开后先显示正在读取，改完候选再保存，会话仍可使用", async () => {
		const user = userEvent.setup();
		let release: (result: GenerateGlobalMemoryResult) => void = () => undefined;
		const requestedRuntimes: string[] = [];
		const generate = (runtimeId: string) =>
			new Promise<GenerateGlobalMemoryResult>((resolve) => {
				expect(screen.getByText("正在通读这个会话…")).toBeTruthy();
				requestedRuntimes.push(runtimeId);
				release = resolve;
			});
		const saved: (readonly SaveMemoryCandidate[])[] = [];
		const save = async (candidates: readonly SaveMemoryCandidate[]) => {
			saved.push(candidates);
			return [];
		};
		render(
			<Harness
				runtimeId="runtime-1"
				client={reviewClient({ generate, save })}
			/>,
		);

		await openMenu(user);
		await waitFor(() => expect(requestedRuntimes).toEqual(["runtime-1"]));
		expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(false);
		expect(screen.getByText("正在通读这个会话…")).toBeTruthy();
		await waitFor(() => {
			expect(document.body.style.pointerEvents).not.toBe("none");
		});

		release({
			status: "candidates",
			candidates: [
				CANDIDATE,
				{ ...CANDIDATE, id: "22222222-2222-4222-8222-222222222222", text: "孩子要上小学", category: "family" },
			],
		});
		expect((await screen.findByRole("checkbox", { name: "我住在昆山" })).getAttribute("aria-checked")).toBe("true");
		const candidateList = screen.getByRole("list");
		expect(candidateList.className).toContain("overflow-y-auto");
		expect(candidateList.className).toContain("max-h-");
		const review = screen.getByRole("region", { name: "审阅记忆" });
		const saveButton = screen.getByRole("button", { name: "保存" });
		const closeButton = screen.getByRole("button", { name: "关闭" });
		expect(review.contains(saveButton)).toBe(true);
		expect(review.contains(closeButton)).toBe(true);
		expect(candidateList.contains(saveButton)).toBe(false);
		expect(candidateList.contains(closeButton)).toBe(false);

		await user.click(screen.getByRole("checkbox", { name: "孩子要上小学" }));
		const boxes = screen.getAllByRole("textbox");
		await user.clear(boxes[0]!);
		await user.type(boxes[0]!, "住在昆山");
		await user.click(screen.getAllByRole("combobox", { name: "分类" })[0]!);
		await user.click(await screen.findByRole("option", { name: "工作" }));
		await user.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() => {
			expect(saved).toEqual([[{ id: CANDIDATE.id, text: "住在昆山", category: "work", scope: "global" }]]);
		});
		await waitFor(() => {
			expect(screen.queryByRole("region", { name: "审阅记忆" })).toBeNull();
		});
		expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(false);
	});

	it("可以把模型建议的项目范围改成全局后再保存", async () => {
		const user = userEvent.setup();
		const saved: (readonly SaveMemoryCandidate[])[] = [];
		const save = async (candidates: readonly SaveMemoryCandidate[]) => {
			saved.push(candidates);
			return [];
		};
		render(
			<Harness
				runtimeId="runtime-1"
				client={reviewClient({
					generate: vi.fn(async (): Promise<GenerateGlobalMemoryResult> => ({
						status: "candidates",
						candidates: [
							{ ...CANDIDATE, scope: "project", text: "这个仓库用 bun", category: "work" },
							{ ...CANDIDATE, id: "22222222-2222-4222-8222-222222222222", text: "住在昆山" },
						],
					})),
					save,
				})}
			/>,
		);
		await openMenu(user);
		const scopeSelects = await screen.findAllByRole("combobox", { name: "范围" });
		expect(scopeSelects[0]?.textContent).toContain("这个项目");
		expect(scopeSelects[1]?.textContent).toContain("全局");
		await user.click(scopeSelects[0]!);
		await user.click(await screen.findByRole("option", { name: "全局" }));
		await user.click(scopeSelects[1]!);
		await user.click(await screen.findByRole("option", { name: "这个项目" }));
		await user.click(screen.getByRole("button", { name: "保存" }));
		await waitFor(() => {
			expect(saved).toEqual([
				[
					{ id: CANDIDATE.id, text: "这个仓库用 bun", category: "work", scope: "global" },
					{
						id: "22222222-2222-4222-8222-222222222222",
						text: "住在昆山",
						category: "location",
						scope: "project",
					},
				],
			]);
		});
	});

	it("生成失败可以重试，关闭会丢掉还没保存的候选", async () => {
		const user = userEvent.setup();
		const requestedRuntimes: string[] = [];
		const generate: DesktopMemoryApi["generate"] = async (runtimeId) => {
			requestedRuntimes.push(runtimeId);
			if (requestedRuntimes.length === 1) throw new Error("memory:generation-failed");
			return { status: "empty" };
		};
		const saved: (readonly SaveMemoryCandidate[])[] = [];
		const save = async (candidates: readonly SaveMemoryCandidate[]) => {
			saved.push(candidates);
			return [];
		};
		render(<Harness runtimeId="runtime-1" client={reviewClient({ generate, save })} />);

		await openMenu(user);
		expect((await screen.findByRole("alert")).textContent).toContain("生成失败，没有写入任何内容");
		expect(saved).toEqual([]);

		await user.click(screen.getByRole("button", { name: "重试" }));
		expect(await screen.findByText("没有可保存的新记忆")).toBeTruthy();
		expect(requestedRuntimes).toEqual(["runtime-1", "runtime-1"]);

		await user.click(screen.getByRole("button", { name: "关闭" }));
		expect(screen.queryByRole("region", { name: "审阅记忆" })).toBeNull();
		expect(saved).toEqual([]);
	});

	it("关闭后迟到的候选不会再打开面板", async () => {
		const user = userEvent.setup();
		let release: (result: GenerateGlobalMemoryResult) => void = () => undefined;
		const pending = new Promise<GenerateGlobalMemoryResult>((resolve) => {
			release = resolve;
		});
		const requestedRuntimes: string[] = [];
		const generate = (runtimeId: string) => {
			requestedRuntimes.push(runtimeId);
			return pending;
		};
		render(<Harness runtimeId="runtime-1" client={reviewClient({ generate, save: vi.fn() })} />);
		await openMenu(user);
		await waitFor(() => expect(requestedRuntimes).toEqual(["runtime-1"]));
		expect(screen.getByText("正在通读这个会话…")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "关闭" }));
		await act(async () => {
			release({ status: "candidates", candidates: [CANDIDATE] });
			await pending;
		});
		expect(screen.queryByRole("region", { name: "审阅记忆" })).toBeNull();
		expect(screen.queryByText("我住在昆山")).toBeNull();
	});

	it("保存失败时留下草稿", async () => {
		const user = userEvent.setup();
		const save = vi.fn(async () => {
			throw new Error("memory:store-rejected");
		});
		render(
			<Harness
				runtimeId="runtime-1"
				client={reviewClient({
					generate: vi.fn(async (): Promise<GenerateGlobalMemoryResult> => ({
						status: "candidates",
						candidates: [CANDIDATE],
					})),
					save,
				})}
			/>,
		);
		await openMenu(user);
		expect((await screen.findByRole("checkbox", { name: "我住在昆山" })).getAttribute("aria-checked")).toBe("true");
		await user.click(screen.getByRole("button", { name: "保存" }));
		expect((await screen.findByRole("alert")).textContent).toContain("记忆文件无法读取，已保持原样");
		expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("我住在昆山");
	});

	it("识别 Electron 包过的保存错误码", async () => {
		const user = userEvent.setup();
		const save = vi.fn(async () => {
			throw new Error("Error invoking remote method 'memory:save': Error: memory:store-rejected");
		});
		render(
			<Harness
				runtimeId="runtime-1"
				client={reviewClient({
					generate: vi.fn(async (): Promise<GenerateGlobalMemoryResult> => ({
						status: "candidates",
						candidates: [CANDIDATE],
					})),
					save,
				})}
			/>,
		);
		await openMenu(user);
		await user.click(await screen.findByRole("button", { name: "保存" }));
		expect((await screen.findByRole("alert")).textContent).toContain("记忆文件无法读取，已保持原样");
		expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("我住在昆山");
	});

	it("换会话后丢掉上一份候选", async () => {
		const user = userEvent.setup();
		const client: DesktopMemoryApi = reviewClient({
			generate: vi.fn(async (): Promise<GenerateGlobalMemoryResult> => ({
				status: "candidates",
				candidates: [CANDIDATE],
			})),
			save: vi.fn(async () => []),
		});
		function Switchable(): JSX.Element {
			const [runtimeId, setRuntimeId] = useState("runtime-1");
			return (
				<div>
					<button type="button" onClick={() => setRuntimeId("runtime-2")}>
						切换
					</button>
					<Harness runtimeId={runtimeId} client={client} />
				</div>
			);
		}
		render(<Switchable />);
		await openMenu(user);
		expect(await screen.findByText("我住在昆山")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "切换" }));
		await waitFor(() => {
			expect(screen.queryByRole("region", { name: "审阅记忆" })).toBeNull();
		});
	});

	it("更新候选对照旧内容和新内容，保存时替换原条目", async () => {
		const user = userEvent.setup();
		const replacesId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
		const saved: (readonly SaveMemoryCandidate[])[] = [];
		const save = async (candidates: readonly SaveMemoryCandidate[]) => {
			saved.push(candidates);
			return [];
		};
		render(
			<Harness
				runtimeId="runtime-1"
				client={reviewClient({
					generate: vi.fn(async (): Promise<GenerateGlobalMemoryResult> => ({
						status: "candidates",
						candidates: [
							{
								...CANDIDATE,
								text: "搬到上海",
								replacesId,
								previousText: "住在昆山",
							},
							{
								...CANDIDATE,
								id: "22222222-2222-4222-8222-222222222222",
								text: "喜欢喝茶",
								category: "preference",
							},
						],
					})),
					save,
				})}
			/>,
		);
		await openMenu(user);
		expect(await screen.findByText("旧 住在昆山 → 新 搬到上海")).toBeTruthy();
		expect(screen.getAllByText(/^旧 /)).toHaveLength(1);
		expect(screen.getByRole("checkbox", { name: "喜欢喝茶" })).toBeTruthy();
		const boxes = screen.getAllByRole("textbox");
		await user.clear(boxes[0]!);
		await user.type(boxes[0]!, "搬到上海市");
		expect(screen.getByText("旧 住在昆山 → 新 搬到上海市")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "保存" }));
		await waitFor(() => {
			expect(saved).toEqual([
				[
					{ id: CANDIDATE.id, text: "搬到上海市", category: "location", scope: "global", replacesId },
					{
						id: "22222222-2222-4222-8222-222222222222",
						text: "喜欢喝茶",
						category: "preference",
						scope: "global",
					},
				],
			]);
		});
	});
});
