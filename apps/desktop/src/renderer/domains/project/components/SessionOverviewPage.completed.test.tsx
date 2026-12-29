// @vitest-environment jsdom
import { SessionOpenProvider } from "@shared/app-shell/session-open-context";
import {
	grokSessionImportEnabledAtom,
	grokSessionsDirectoryAtom,
	projectsAtom,
	type SessionInfo,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { clearExternalRecipients, externalRecipientFor } from "@shared/store/external-recipient";
import { runningSessionPathsAtom } from "@shared/store/running-sessions-atoms";
import { toastsAtom } from "@shared/store/toast-atoms";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, getDefaultStore, Provider } from "jotai";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import chat from "@/shared/i18n/locales/en/chat.json";
import common from "@/shared/i18n/locales/en/common.json";
import project from "@/shared/i18n/locales/en/project.json";

const navigate = vi.hoisted(() => vi.fn());
// 在终端里续跑外部工具记录：记下交给它的记录和 Agent 名，不真去开会话和终端。
const launched = vi.hoisted((): unknown[][] => []);
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate, useSearch: () => ({ view: "completed" }) }));
vi.mock("@domains/conversation/components/external-invocation/launch-history-resume-terminal", () => ({
	launchExternalHistoryResumeTerminal: (...args: unknown[]) => {
		launched.push(args);
	},
}));

import { SessionOverviewPage } from "./SessionOverviewPage";

const i18n = createInstance();
await i18n.init({ lng: "en", fallbackLng: "en", resources: { en: { chat, common, project } } });

const HOUR = 60 * 60 * 1000;
const EXTERNAL_DIRECTORY = "/ext/grok";

// 记录交给宿主打开的会话，断言最终打开的是哪一条。
const opened: unknown[][] = [];
const openSession = async (...args: unknown[]): Promise<void> => {
	opened.push(args);
};
const listed: string[] = [];
let listSessions: (cwd: string) => Promise<SessionInfo[]> = async () => [];
let existingDirectories = new Set<string>();

function session(id: string, cwd: string, name: string, hoursAgo: number, extra: Partial<SessionInfo> = {}): SessionInfo {
	return { id, path: `/s/${id}.jsonl`, cwd, name, firstMessage: "", modifiedAt: Date.now() - hoursAgo * HOUR, ...extra };
}

function grokRecord(id: string, cwd: string, name: string, hoursAgo: number): SessionInfo {
	const path = `${EXTERNAL_DIRECTORY}/${id}.jsonl`;
	return session(id, cwd, name, hoursAgo, { path, origin: { tool: "grok", path } });
}

const alphaSessions = [
	session("a1", "/w/alpha", "Fix login", 2),
	session("a2", "/w/alpha", "Draft spec", 3),
	session("a3", "/w/alpha", "Ship release", 0),
];

/** 「对话」与项目 alpha 都已读到，外部工具记录也已导入；a3 还在跑。 */
function loadedStore(): ReturnType<typeof createStore> {
	const store = createStore();
	store.set(projectsAtom, [
		{ cwd: "/w/chat", name: "Chat", sessionCount: 1, type: "normal", isDefault: true },
		{ cwd: "/w/alpha", name: "alpha", sessionCount: 3, type: "normal" },
	]);
	store.set(grokSessionImportEnabledAtom, true);
	store.set(grokSessionsDirectoryAtom, EXTERNAL_DIRECTORY);
	store.set(
		sessionsMapAtom,
		new Map([
			["/w/chat", [session("c1", "/w/chat", "Plan trip", 1)]],
			["/w/alpha", alphaSessions],
			[
				EXTERNAL_DIRECTORY,
				// grok-7 正由 a1 续接着，不再单列。
				[grokRecord("grok-9", "/repo/old", "Old grok run", 4), grokRecord("grok-7", "/w/alpha", "Login thread", 5)],
			],
		]),
	);
	store.set(runningSessionPathsAtom, new Set(["/s/a3.jsonl"]));
	return store;
}

function renderPage(store: ReturnType<typeof createStore>): void {
	render(
		<I18nextProvider i18n={i18n}>
			<Provider store={store}>
				<SessionOpenProvider onOpenSession={openSession}>
					<SessionOverviewPage />
				</SessionOpenProvider>
			</Provider>
		</I18nextProvider>,
	);
}

/** 列出的会话行（行里写着「来源 · 时间」），按显示顺序。 */
function rows(): string[] {
	return screen.queryAllByRole("button", { name: / · / }).map((row) => row.textContent ?? "");
}

function toastMessages(): string[] {
	return getDefaultStore()
		.get(toastsAtom)
		.map((toast) => toast.message);
}

beforeEach(() => {
	opened.length = 0;
	launched.length = 0;
	listed.length = 0;
	listSessions = async () => [];
	existingDirectories = new Set(["/repo/old"]);
	navigate.mockReset();
	clearExternalRecipients();
	getDefaultStore().set(toastsAtom, []);
	vi.stubGlobal("vetta", {
		// 读项目会话的动作会顺带装上这几个全局订阅，这里只需它们存在。
		config: { onProjectsChanged: () => () => undefined },
		im: { onSessionChanged: () => () => undefined },
		session: {
			onSessionsChanged: () => () => undefined,
			listSessions: (cwd: string) => {
				listed.push(cwd);
				return listSessions(cwd);
			},
		},
		externalInvocations: {
			sessionAgents: async () => [
				{ sessionId: "a1", agentId: "grok", externalSessionId: "grok-7" },
				{ sessionId: "a2", agentId: "agy", externalSessionId: null },
			],
			recordedDirectoryExists: async (cwd: string) => existingDirectories.has(cwd),
		},
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("SessionOverviewPage completed tab", () => {
	it("lists finished sessions newest first under the agent each was last handed to", async () => {
		renderPage(loadedStore());

		await waitFor(() => expect(rows()).toHaveLength(4));
		expect(rows()).toEqual([
			expect.stringMatching(/^Plan trip.*Chat · /),
			expect.stringMatching(/^Fix login.*alpha · /),
			expect.stringMatching(/^Draft spec.*alpha · /),
			expect.stringMatching(/^Old grok run.*old · /),
		]);
		// 都在内存里：不为它们再读一遍。
		expect(listed).toEqual([]);
		// agy 没记下外部会话，接不上，只能打开查看。
		expect(screen.queryByRole("button", { name: /^Resume “Draft spec”/ })).toBeNull();
	});

	it("narrows the list to one agent", async () => {
		const user = userEvent.setup();
		renderPage(loadedStore());

		await user.click(await screen.findByRole("button", { name: /^Grok/ }));
		expect(rows()).toEqual([expect.stringMatching(/^Fix login/), expect.stringMatching(/^Old grok run/)]);
	});

	it("views a session read-only without starting it, Vetta sessions and external records alike", async () => {
		const user = userEvent.setup();
		renderPage(loadedStore());

		await user.click(await screen.findByRole("button", { name: /^Plan trip/ }));
		await user.click(screen.getByRole("button", { name: /^Old grok run/ }));

		expect(navigate.mock.calls).toEqual([
			[{ to: "/viewer/$path", params: { path: encodeURIComponent("/s/c1.jsonl") } }],
			[{ to: "/viewer/$path", params: { path: encodeURIComponent(`${EXTERNAL_DIRECTORY}/grok-9.jsonl`) } }],
		]);
		expect(opened).toEqual([]);
	});

	it("resumes each session with the agent it belongs to", async () => {
		const user = userEvent.setup();
		renderPage(loadedStore());

		await user.click(await screen.findByRole("button", { name: "Resume “Plan trip” with penguin" }));
		expect(opened).toEqual([["/w/chat", "/s/c1.jsonl", undefined]]);
		expect(externalRecipientFor("/s/c1.jsonl")).toBe("penguin");

		// 交给过 Grok 的会话：打开后「发给」切到 Grok，下一条消息续接它。
		await user.click(screen.getByRole("button", { name: "Resume “Fix login” with Grok" }));
		expect(opened).toEqual([
			["/w/chat", "/s/c1.jsonl", undefined],
			["/w/alpha", "/s/a1.jsonl", undefined],
		]);
		expect(externalRecipientFor("/s/a1.jsonl")).toBe("grok");

		await user.click(screen.getByRole("button", { name: "Resume “Old grok run” with Grok" }));
		await waitFor(() =>
			expect(launched).toEqual([
				[{ agentId: "grok", externalSessionId: "grok-9", title: "Old grok run", cwd: "/repo/old" }, "Grok"],
			]),
		);
	});

	it("says why an external record cannot be resumed once its directory is gone", async () => {
		const user = userEvent.setup();
		existingDirectories = new Set();
		renderPage(loadedStore());

		await user.click(await screen.findByRole("button", { name: "Resume “Old grok run” with Grok" }));
		await waitFor(() => expect(toastMessages()).toEqual(["Cannot resume with Grok: the recorded directory is gone"]));
		expect(launched).toEqual([]);
		expect(navigate.mock.calls).toEqual([]);
	});

	it("reads projects the sidebar has not loaded after painting the page", async () => {
		const store = loadedStore();
		store.set(sessionsMapAtom, (current) => {
			const next = new Map(current);
			next.delete("/w/alpha");
			return next;
		});
		let finishAlpha: (sessions: SessionInfo[]) => void = () => undefined;
		listSessions = () =>
			new Promise((resolve) => {
				finishAlpha = resolve;
			});
		renderPage(store);

		expect(screen.getByRole("heading", { name: "Session Overview" })).toBeTruthy();
		expect(listed).toEqual([]);
		await waitFor(() => expect(listed).toEqual(["/w/alpha"]));
		expect(screen.getByRole("status").textContent).toContain("Loading sessions");

		finishAlpha(alphaSessions);
		await waitFor(() => expect(rows()).toContainEqual(expect.stringMatching(/^Fix login.*alpha · /)));
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("says nothing has finished yet when every session is still in progress", async () => {
		const store = createStore();
		store.set(projectsAtom, [{ cwd: "/w/alpha", name: "alpha", sessionCount: 1, type: "normal" }]);
		store.set(sessionsMapAtom, new Map([["/w/alpha", [alphaSessions[2]]]]));
		store.set(runningSessionPathsAtom, new Set(["/s/a3.jsonl"]));
		renderPage(store);

		expect(await screen.findByText("No completed sessions yet")).toBeTruthy();
		expect(rows()).toEqual([]);
	});
});
