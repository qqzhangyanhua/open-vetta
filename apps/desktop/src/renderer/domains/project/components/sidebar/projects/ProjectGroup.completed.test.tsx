// @vitest-environment jsdom
import { activeSessionAtom, type Project, sidebarSessionViewAtom } from "@shared/store/atoms";
import { clearExternalRecipients, externalRecipientFor } from "@shared/store/external-recipient";
import { runningSessionPathsAtom } from "@shared/store/running-sessions-atoms";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider } from "jotai";
import type { JSX } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import chat from "@/shared/i18n/locales/en/chat.json";
import common from "@/shared/i18n/locales/en/common.json";
import project from "@/shared/i18n/locales/en/project.json";
import type { SidebarConversationInfo } from "../../../services/sidebar-conversation-projection";

// 侧栏的会话都是 Vetta 会话，「恢复」不会走到终端续跑；替掉它免得拉进整套终端依赖。
vi.mock("@domains/conversation/components/external-invocation/launch-history-resume-terminal", () => ({
	launchExternalHistoryResumeTerminal: () => undefined,
}));

import { ProjectGroup } from "./ProjectGroup";

const i18n = createInstance();
await i18n.init({ lng: "en", fallbackLng: "en", resources: { en: { chat, common, project } } });

const CWD = "/w/alpha";
const PROJECT: Project = { cwd: CWD, name: "alpha", sessionCount: 4, type: "normal" };

function session(id: string, name: string, minutesAgo: number): SidebarConversationInfo {
	return {
		kind: "conversation",
		id,
		path: `/s/${id}.jsonl`,
		cwd: CWD,
		name,
		firstMessage: "",
		modifiedAt: Date.now() - minutesAgo * 60_000,
	};
}

// a3 还在跑；其余都跑完看过了。
const SESSIONS = [
	session("a1", "Fix login", 2),
	session("a2", "Draft spec", 3),
	session("a3", "Ship release", 1),
	session("a4", "Tidy notes", 4),
];

// 记下侧栏交出去的两种打开：「恢复」走 onSelectSession，点一行走 onViewSession。
const selected: string[][] = [];
const viewed: string[][] = [];

function sidebarStore(scope: "active" | "all" = "active"): ReturnType<typeof createStore> {
	const store = createStore();
	store.set(sidebarSessionViewAtom, { scope });
	store.set(runningSessionPathsAtom, new Set(["/s/a3.jsonl"]));
	return store;
}

function group(
	store: ReturnType<typeof createStore>,
	{ activeSessionPath = "", sessions = SESSIONS }: { activeSessionPath?: string; sessions?: SidebarConversationInfo[] } = {},
): JSX.Element {
	return (
		<I18nextProvider i18n={i18n}>
			<Provider store={store}>
				<ProjectGroup
					activeSessionPath={activeSessionPath}
					isExpanded
					project={PROJECT}
					scrollParent={null}
					sessions={sessions}
					sessionsLoading={false}
					onCollapse={() => undefined}
					onExpand={() => undefined}
					onNavigateProject={() => undefined}
					onNewSession={() => undefined}
					onRenameSession={() => undefined}
					onSelectSession={(cwd, item) => {
						selected.push([cwd, item.path]);
					}}
					onViewSession={(cwd, item) => {
						viewed.push([cwd, item.path]);
					}}
				/>
			</Provider>
		</I18nextProvider>
	);
}

const foldTrigger = (): HTMLElement => screen.getByRole("button", { name: /^Completed/ });

function foldContent(): HTMLElement {
	const id = foldTrigger().getAttribute("aria-controls");
	const content = id ? document.getElementById(id) : null;
	if (!content) throw new Error("「已完成」的内容区不见了");
	return content;
}

/** `scope` 里会话行的标题；顺序不是这里要验的，排好序再比。 */
function rowLabels(scope: ParentNode): string[] {
	return [...scope.querySelectorAll('[data-session-row="true"]')]
		.map((row) => row.querySelector("button")?.textContent ?? "")
		.sort();
}

beforeEach(() => {
	selected.length = 0;
	viewed.length = 0;
	clearExternalRecipients();
	vi.stubGlobal("vetta", {
		externalInvocations: {
			sessionAgents: async () => [
				{ sessionId: "a1", agentId: "grok", externalSessionId: "grok-7" },
				{ sessionId: "a2", agentId: "agy", externalSessionId: null },
			],
		},
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	// 改显示范围会写进本机偏好。
	localStorage.removeItem("vetta-sidebar-session-view");
});

describe("ProjectGroup completed fold", () => {
	it("lists in-progress sessions and folds the rest under a collapsed Completed row", async () => {
		const user = userEvent.setup();
		render(group(sidebarStore()));

		expect(rowLabels(document.body)).toEqual(["Ship release"]);
		expect(foldTrigger().textContent).toBe("Completed 3");
		expect(foldTrigger().getAttribute("aria-expanded")).toBe("false");
		// 收起来的不算没有会话。
		expect(screen.queryByText("No sessions")).toBeNull();

		await user.click(foldTrigger());
		expect(foldTrigger().getAttribute("aria-expanded")).toBe("true");
		expect(rowLabels(foldContent())).toEqual(["Draft spec", "Fix login", "Tidy notes"]);
	});

	it("views a folded session read-only and resumes it with the agent it belongs to", async () => {
		const user = userEvent.setup();
		render(group(sidebarStore()));
		await user.click(foldTrigger());

		await user.click(within(foldContent()).getByRole("button", { name: /^Fix login/ }));
		expect(viewed).toEqual([[CWD, "/s/a1.jsonl"]]);
		expect(selected).toEqual([]);

		// 交给过 Grok 的会话：打开后「发给」切到 Grok，下一条消息续接它。
		await user.click(await screen.findByRole("button", { name: "Resume “Fix login” with Grok" }));
		expect(selected).toEqual([[CWD, "/s/a1.jsonl"]]);
		expect(externalRecipientFor("/s/a1.jsonl")).toBe("grok");

		// 没交给过外部 Agent 的由内置 Agent 接着聊。
		await user.click(screen.getByRole("button", { name: /^Resume “Tidy notes” with / }));
		expect(selected).toEqual([
			[CWD, "/s/a1.jsonl"],
			[CWD, "/s/a4.jsonl"],
		]);
		// agy 没记下外部会话，接不上，只能点开查看。
		expect(screen.queryByRole("button", { name: /^Resume “Draft spec”/ })).toBeNull();
		expect(viewed).toEqual([[CWD, "/s/a1.jsonl"]]);
	});

	it("opens the fold once for the session being viewed, then leaves it to the user", async () => {
		const user = userEvent.setup();
		const store = sidebarStore();
		const { rerender } = render(group(store, { activeSessionPath: "/s/a2.jsonl" }));

		await waitFor(() => expect(foldTrigger().getAttribute("aria-expanded")).toBe("true"));
		expect(rowLabels(foldContent())).toEqual(["Draft spec", "Fix login", "Tidy notes"]);

		await user.click(foldTrigger());
		rerender(group(store, { activeSessionPath: "/s/a2.jsonl", sessions: [...SESSIONS] }));
		expect(foldTrigger().getAttribute("aria-expanded")).toBe("false");
	});

	it("keeps the session open in the chat above the fold, so it does not jump away once it finishes", () => {
		const store = sidebarStore();
		store.set(activeSessionAtom, { cwd: CWD, sessionPath: "/s/a1.jsonl", runtimeId: "runtime-a1" });
		render(group(store));

		expect(rowLabels(document.body)).toEqual(["Fix login", "Ship release"]);
		expect(foldTrigger().textContent).toBe("Completed 2");
	});

	it("says there are no sessions only when nothing is folded either", () => {
		const store = sidebarStore();
		render(group(store, { sessions: SESSIONS.slice(0, 2) }));
		expect(rowLabels(document.body)).toEqual([]);
		expect(foldTrigger().textContent).toBe("Completed 2");
		expect(screen.queryByText("No sessions")).toBeNull();
		cleanup();

		render(group(store, { sessions: [] }));
		expect(screen.getByText("No sessions")).toBeTruthy();
		expect(screen.queryByRole("button", { name: /^Completed/ })).toBeNull();
	});

	it("lists every session without a fold when the sidebar shows all sessions", () => {
		render(group(sidebarStore("all")));

		expect(rowLabels(document.body)).toEqual(["Draft spec", "Fix login", "Ship release", "Tidy notes"]);
		expect(screen.queryByRole("button", { name: /^Completed/ })).toBeNull();
	});

	it("visually separates running conversations from completed sessions across folded and all-sessions views", async () => {
		const user = userEvent.setup();
		const store = sidebarStore("active");
		const { rerender } = render(group(store));

		const runningRow = screen.getByRole("button", { name: "Ship release" });
		const runningAgentIcon = runningRow.querySelector("[data-session-agent-icon]");
		const runningStatusIcon = runningRow.querySelector('[data-session-status-icon="true"]');
		expect(runningAgentIcon?.className).not.toContain("grayscale");
		expect(runningStatusIcon?.className).toContain("text-emerald-600");
		expect(runningStatusIcon?.className).toContain("dark:text-emerald-400");

		// 展开「已完成」后，其中的条目图标统一去色弱化，与上方正在对话中的条目一眼区分。
		await user.click(foldTrigger());
		const completedRow = within(foldContent()).getByRole("button", { name: /^Fix login/ });
		const completedIcon = completedRow.querySelector("[data-session-agent-icon]");
		const completedTitle = completedRow.querySelector('[data-session-title="true"]');
		expect(completedIcon?.className).toContain("grayscale");
		expect(completedIcon?.className).toContain("opacity-45");
		expect(completedTitle?.className).toContain("text-muted-foreground");

		// 只读点开「已完成」里的会话后，图标仍保留去色语义但适度提亮。
		rerender(group(store, { activeSessionPath: "/s/a1.jsonl" }));
		const viewedRow = within(foldContent()).getByRole("button", { name: /^Fix login/ });
		expect(viewedRow.querySelector("[data-session-agent-icon]")?.className).toContain("grayscale");
		expect(viewedRow.querySelector("[data-session-agent-icon]")?.className).toContain("opacity-75");

		// 切换到「显示全部会话」时，不依赖折叠标题也能靠图标色一眼分辨运行中与已完成。
		const allStore = sidebarStore("all");
		rerender(group(allStore));
		const runningAllRow = screen.getByRole("button", { name: "Ship release" });
		const finishedAllRow = screen.getByRole("button", { name: "Fix login" });
		expect(runningAllRow.querySelector("[data-session-agent-icon]")?.className).not.toContain("grayscale");
		expect(runningAllRow.querySelector('[data-session-status-icon="true"]')?.className).toContain("text-emerald-600");
		expect(finishedAllRow.querySelector("[data-session-agent-icon]")?.className).toContain("grayscale");
		expect(finishedAllRow.querySelector('[data-session-title="true"]')?.className).toContain("text-muted-foreground");
	});
});
