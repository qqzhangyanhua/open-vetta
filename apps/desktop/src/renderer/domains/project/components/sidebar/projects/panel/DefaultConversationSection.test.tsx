// @vitest-environment jsdom
import { type Project, type SessionInfo, sidebarSessionViewAtom } from "@shared/store/atoms";
import type { SidebarConversationInfo } from "../../../../services/sidebar-conversation-projection";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import type { ComponentProps, JSX, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// 只关心 section 往会话列表交出的 cwd，其余视图与筛选器都替换成最小替身。
const sectionProps = vi.fn();
vi.mock("@vetta-org/theme-ui/project", () => ({
	DefaultConversationSectionView: (props: { list: ReactNode }): JSX.Element => {
		sectionProps(props);
		return <div>{props.list}</div>;
	},
}));
vi.mock("../../filters/DefaultConversationFilterSelect", () => ({
	DefaultConversationFilterSelect: (): JSX.Element => <div />,
}));

vi.mock("./DefaultSessionList", () => ({
	DefaultSessionList: (props: { cwd: string; sessions: SessionInfo[] }): JSX.Element => (
		<div data-testid="session-list" data-cwd={props.cwd}>
			{props.sessions.map((session) => session.id).join(",")}
		</div>
	),
	// 点一下替身等于在「已完成」里逐条点开，看 section 把只读查看交给了谁。
	DefaultCompletedSessions: (props: {
		cwd: string;
		onViewSession: (cwd: string, session: SidebarConversationInfo) => void;
		sessions: SidebarConversationInfo[];
	}): JSX.Element => (
		<button
			type="button"
			data-testid="completed-list"
			data-cwd={props.cwd}
			onClick={() => {
				for (const session of props.sessions) props.onViewSession(props.cwd, session);
			}}
		>
			{props.sessions.map((session) => session.id).join(",")}
		</button>
	),
}));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));

const { DefaultConversationSection } = await import("./DefaultConversationSection.js");

const DEFAULT_PROJECT: Project = {
	cwd: "/home/user/.vetta/desktop-app/conversation",
	name: "对话",
	isDefault: true,
} as Project;

const IM_CWD = "/home/user/.vetta/im-gateway/conversation";

const CLAW_SESSION: SessionInfo = {
	id: "claw-1",
	path: `${IM_CWD}/2026-08-14/a.jsonl`,
	cwd: IM_CWD,
	firstMessage: "微信来的消息",
	modifiedAt: 1,
	access: { readHistory: true, resume: false, rename: true, delete: true },
};

/** 指定侧栏显示范围；renderSection 默认用「全部会话」，交给列表的 cwd 与显示范围无关。 */
function scopedStore(scope: "active" | "all"): ReturnType<typeof createStore> {
	const store = createStore();
	store.set(sidebarSessionViewAtom, { scope });
	return store;
}

function renderSection(
	sessionsCwd: string,
	filter: "conversation" | "claw" | "external",
	store = scopedStore("all"),
	sessions: SidebarConversationInfo[] = [{ ...CLAW_SESSION, kind: "conversation" }],
	overrides: Partial<ComponentProps<typeof DefaultConversationSection>> = {},
): void {
	render(
		<Provider store={store}>
			<DefaultConversationSection
				activeSessionPath=""
				defaultConversationFilter={filter}
				onNewSession={() => {}}
				onRenameSession={() => {}}
				onSelectSession={() => {}}
				onViewSession={() => {}}
				project={DEFAULT_PROJECT}
				scrollParent={null}
				sessions={sessions}
				sessionsCwd={sessionsCwd}
				sessionsLoading={false}
				{...overrides}
			/>
		</Provider>,
	);
}

const sessionList = (): HTMLElement => screen.getByTestId("session-list");
const completedList = (): HTMLElement => screen.getByTestId("completed-list");

describe("DefaultConversationSection", () => {
	afterEach(() => {
		cleanup();
		// 改显示范围会写进本机偏好。
		localStorage.removeItem("vetta-sidebar-session-view");
	});

	it("claw 过滤下把 im-gateway 的 cwd 交给会话列表", () => {
		// 回归点：这里若回落成 project.cwd，点击 Claw 会话时按错的 cwd 查不到
		// session.access，判定会退化为交互式恢复，主进程抛 SESSION_READ_ONLY，
		// 只读视图永远打不开。
		renderSection(IM_CWD, "claw");
		expect(sessionList().dataset.cwd).toBe(IM_CWD);
	});

	it("普通对话过滤下仍用默认项目的 cwd", () => {
		renderSection(DEFAULT_PROJECT.cwd, "conversation");
		expect(sessionList().dataset.cwd).toBe(DEFAULT_PROJECT.cwd);
	});

	it("外部工具过滤下把 Grok 会话目录交给会话列表", () => {
		const grokDir = "/Users/ada/.grok/sessions";
		renderSection(grokDir, "external");
		expect(sessionList().dataset.cwd).toBe(grokDir);
	});

	it("sessionsCwd 缺失时回落到 project.cwd", () => {
		renderSection("", "conversation");
		expect(sessionList().dataset.cwd).toBe(DEFAULT_PROJECT.cwd);
	});

	it("只看进行中时把跑完的对话收进「已完成」，Claw 与外部工具这类只读来源照常全部列出", () => {
		const store = scopedStore("active");

		renderSection(DEFAULT_PROJECT.cwd, "conversation", store);
		expect(sessionList().textContent).toBe("");
		expect(completedList().textContent).toBe("claw-1");
		cleanup();
		renderSection(IM_CWD, "claw", store);
		expect(sessionList().textContent).toBe("claw-1");
		expect(screen.queryByTestId("completed-list")).toBeNull();
		cleanup();
		renderSection("/Users/ada/.grok/sessions", "external", store);
		expect(sessionList().textContent).toBe("claw-1");
		expect(screen.queryByTestId("completed-list")).toBeNull();
		cleanup();
		store.set(sidebarSessionViewAtom, { scope: "all" });
		renderSection(DEFAULT_PROJECT.cwd, "conversation", store);
		expect(sessionList().textContent).toBe("claw-1");
		expect(screen.queryByTestId("completed-list")).toBeNull();
	});

	it("「已完成」与列表用同一个 cwd，点一行交给只读查看；会话还在加载时不出现", async () => {
		const user = userEvent.setup();
		const viewed: string[][] = [];
		renderSection("", "conversation", scopedStore("active"), undefined, {
			onViewSession: (cwd, session) => viewed.push([cwd, session.path]),
		});
		expect(completedList().dataset.cwd).toBe(DEFAULT_PROJECT.cwd);
		await user.click(completedList());
		expect(viewed).toEqual([[DEFAULT_PROJECT.cwd, CLAW_SESSION.path]]);
		cleanup();

		renderSection(DEFAULT_PROJECT.cwd, "conversation", scopedStore("active"), undefined, { sessionsLoading: true });
		expect(screen.queryByTestId("completed-list")).toBeNull();
	});
});
