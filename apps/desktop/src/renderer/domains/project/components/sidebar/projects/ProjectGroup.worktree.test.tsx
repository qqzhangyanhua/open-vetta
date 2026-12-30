// @vitest-environment jsdom

import { type Project, sidebarSessionViewAtom } from "@shared/store/atoms";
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
import { ProjectGroup } from "./ProjectGroup";

vi.mock("@domains/conversation/components/external-invocation/launch-history-resume-terminal", () => ({
	launchExternalHistoryResumeTerminal: () => undefined,
}));

const testI18n = createInstance();
await testI18n.init({ lng: "en", fallbackLng: "en", resources: { en: { chat, common, project } } });

const PROJECT_CWD = "/work/open-vetta";
const WT_FEAT = "/work/open-vetta/.vetta/worktrees/feat-multi";
const PROJECT: Project = { cwd: PROJECT_CWD, name: "open-vetta", sessionCount: 3, type: "normal" };

function makeSession(id: string, name: string, cwd: string, minutesAgo: number): SidebarConversationInfo {
	return {
		kind: "conversation",
		id,
		path: `/sessions/${id}.jsonl`,
		cwd,
		name,
		firstMessage: "",
		modifiedAt: Date.now() - minutesAgo * 60_000,
	};
}

function renderGroup(options: {
	readonly sessions: SidebarConversationInfo[];
	readonly activeSessionPath?: string;
	readonly runningPaths?: readonly string[];
	readonly onSelect?: (cwd: string, session: SidebarConversationInfo) => void;
}) {
	const store = createStore();
	store.set(sidebarSessionViewAtom, { scope: "all" });
	store.set(runningSessionPathsAtom, new Set(options.runningPaths ?? []));
	const renderElement = (activeSessionPath = options.activeSessionPath ?? ""): JSX.Element => (
		<I18nextProvider i18n={testI18n}>
			<Provider store={store}>
				<ProjectGroup
					activeSessionPath={activeSessionPath}
					isExpanded
					project={PROJECT}
					scrollParent={null}
					sessions={options.sessions}
					sessionsLoading={false}
					onCollapse={() => undefined}
					onExpand={() => undefined}
					onNavigateProject={() => undefined}
					onNewSession={() => undefined}
					onRenameSession={() => undefined}
					onSelectSession={(cwd, item) => options.onSelect?.(cwd, item)}
					onViewSession={() => undefined}
				/>
			</Provider>
		</I18nextProvider>
	);
	return {
		store,
		...render(renderElement()),
		rerenderWithActive: (activeSessionPath: string) => renderElement(activeSessionPath),
	};
}

beforeEach(() => {
	vi.stubGlobal("vetta", {
		externalInvocations: { sessionAgents: async () => [] },
		worktrees: {
			describeProject: async () => ({
				toplevel: PROJECT_CWD,
				currentBranch: "main",
				branches: ["main", "feat/multi-agent"],
				worktrees: [
					{
						path: WT_FEAT,
						branch: "feat/multi-agent",
						managed: true,
						sessionCwd: WT_FEAT,
					},
				],
				suggestedBranch: "vetta/next",
			}),
			onChanged: () => () => undefined,
		},
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.removeItem("vetta-sidebar-session-view");
});

describe("ProjectGroup worktree grouping", () => {
	it("groups sessions under Main and Worktree branches, folds/expands groups, shows collapsed running dot, and reveals active session", async () => {
		const user = userEvent.setup();
		const selected: string[] = [];
		const sessions = [
			makeSession("main-1", "Fix sidebar", PROJECT_CWD, 2),
			makeSession("wt-1", "Build multi-agent", WT_FEAT, 1),
			makeSession("wt-2", "Add tests", WT_FEAT, 3),
		];

		const view = renderGroup({
			sessions,
			runningPaths: ["/sessions/wt-1.jsonl"],
			onSelect: (_cwd, session) => selected.push(session.path),
		});

		// 等待按需 describeProject 解析出真实分支名。
		const mainGroupButton = await screen.findByRole("button", { name: /^main\s*1$/ });
		const featGroupButton = await screen.findByRole("button", { name: /^feat\/multi-agent\s*2$/ });

		expect(mainGroupButton.getAttribute("aria-expanded")).toBe("true");
		expect(featGroupButton.getAttribute("aria-expanded")).toBe("true");

		const featContainer = document.querySelector<HTMLElement>(`[data-worktree-group="${WT_FEAT}"]`);
		expect(featContainer).not.toBeNull();
		// 点选子组里的会话正常触发选择回调。
		await user.click(within(featContainer!).getByRole("button", { name: "Build multi-agent" }));
		expect(selected).toEqual(["/sessions/wt-1.jsonl"]);

		// 折叠 feat/multi-agent 子组：子会话收起，同时组头亮出运行中指示点。
		await user.click(featGroupButton);
		expect(featGroupButton.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByRole("button", { name: "Build multi-agent" })).toBeNull();
		expect(featGroupButton.querySelector('[data-worktree-status="running"]')).not.toBeNull();

		// 切换到被折叠子组里的会话：自动重新展开该 worktree 子组。
		view.rerender(view.rerenderWithActive("/sessions/wt-2.jsonl"));
		await waitFor(() => {
			expect(featGroupButton.getAttribute("aria-expanded")).toBe("true");
		});
		expect(screen.getByRole("button", { name: "Add tests" })).toBeTruthy();
	});

	it("keeps a flat session list without worktree headers or IPC when no session runs in a worktree", () => {
		let describeCount = 0;
		vi.stubGlobal("vetta", {
			externalInvocations: { sessionAgents: async () => [] },
			worktrees: {
				describeProject: async () => {
					describeCount += 1;
					return null;
				},
				onChanged: () => () => undefined,
			},
		});

		renderGroup({
			sessions: [makeSession("main-1", "Fix sidebar", PROJECT_CWD, 1)],
		});

		expect(screen.getByRole("button", { name: "Fix sidebar" })).toBeTruthy();
		expect(document.querySelector("[data-worktree-group]")).toBeNull();
		expect(describeCount).toBe(0);
	});
});
