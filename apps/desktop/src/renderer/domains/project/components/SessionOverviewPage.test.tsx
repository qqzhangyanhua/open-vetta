// @vitest-environment jsdom
import { SessionOpenProvider } from "@shared/app-shell/session-open-context";
import { projectsAtom, type SessionInfo, sessionsMapAtom } from "@shared/store/atoms";
import { attentionSessionPathsAtom } from "@shared/store/attention-sessions-atoms";
import { pendingInteractionPathsAtom } from "@shared/store/pending-interactions-atoms";
import {
	externalInvocationProgramStatusesAtom,
	externalInvocationRunningSessionIdsAtom,
	runningSessionPathsAtom,
} from "@shared/store/running-sessions-atoms";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider } from "jotai";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import common from "@/shared/i18n/locales/en/common.json";
import project from "@/shared/i18n/locales/en/project.json";
import type {
	DesktopSessionSearchEvent,
	DesktopSessionSearchRequest,
	DesktopSessionSearchResult,
} from "@/shared/session-search";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate, useSearch: () => ({}) }));

import { SessionOverviewPage } from "./SessionOverviewPage";

const i18n = createInstance();
await i18n.init({ lng: "en", fallbackLng: "en", resources: { en: { common, project } } });

interface SearchCall {
	readonly request: DesktopSessionSearchRequest;
	readonly emit: (event: DesktopSessionSearchEvent) => void;
}

const searchCalls: SearchCall[] = [];
// 记录交给宿主打开的会话，断言最终打开的是哪一条。
const opened: unknown[][] = [];
const openSession = async (...args: unknown[]): Promise<void> => {
	opened.push(args);
};

function session(id: string, cwd: string, name: string, extra: Partial<SessionInfo> = {}): SessionInfo {
	return { id, path: `/s/${id}.jsonl`, cwd, name, firstMessage: "", modifiedAt: Date.now(), ...extra };
}

function sidebarStore(): ReturnType<typeof createStore> {
	const store = createStore();
	store.set(projectsAtom, [
		{ cwd: "/w/alpha", name: "alpha", sessionCount: 2, type: "normal" },
		{ cwd: "/w/beta", name: "beta", sessionCount: 1, type: "normal" },
	]);
	store.set(
		sessionsMapAtom,
		new Map([
			[
				"/w/alpha",
				[
					session("a1", "/w/alpha", "Refactor parser"),
					session("a2", "/w/alpha", "Write docs"),
					session("a3", "/w/alpha", "Idle chat"),
				],
			],
			["/w/beta", [session("b1", "/w/beta", "Release notes")]],
		]),
	);
	store.set(runningSessionPathsAtom, new Set(["/s/a1.jsonl"]));
	store.set(pendingInteractionPathsAtom, new Map([["/s/b1.jsonl", 1]]));
	store.set(attentionSessionPathsAtom, new Set(["/s/a2.jsonl"]));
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

/** 顶部计数：按 term / definition 成对读出。 */
function stat(label: string): string | null {
	const terms = screen.getAllByRole("term");
	const index = terms.findIndex((term) => term.textContent === label);
	if (index < 0) throw new Error(`no stat ${label}`);
	return screen.getAllByRole("definition")[index].textContent;
}

/** 组内各行的文字，按显示顺序。 */
function rowsOf(group: string): string[] {
	return within(screen.getByRole("region", { name: group }))
		.getAllByRole("button")
		.map((row) => row.textContent ?? "");
}

beforeEach(() => {
	searchCalls.length = 0;
	opened.length = 0;
	navigate.mockReset();
	vi.stubGlobal("vetta", {
		session: {
			searchSessions: (request: DesktopSessionSearchRequest, emit: (event: DesktopSessionSearchEvent) => void) => {
				searchCalls.push({ request, emit });
				return () => undefined;
			},
		},
	});
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("SessionOverviewPage", () => {
	it("counts active, working and waiting sessions and lists them by project, those needing you first", () => {
		renderPage(sidebarStore());

		expect(stat("Active")).toBe("3");
		expect(stat("Working")).toBe("1");
		expect(stat("Needs you")).toBe("1");
		expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["beta", "alpha"]);
		expect(rowsOf("alpha")).toEqual([
			expect.stringMatching(/^Refactor parser.*Running/),
			expect.stringMatching(/^Write docs.*Just finished/),
		]);
		expect(within(screen.getByRole("region", { name: "beta" })).getByText("Waiting for you")).toBeTruthy();
		// 都在侧栏里：不为它们发检索。
		expect(searchCalls).toHaveLength(0);
	});

	it("counts a session as working while an external agent runs in it", () => {
		const store = sidebarStore();
		store.set(externalInvocationRunningSessionIdsAtom, new Set(["a3"]));
		renderPage(store);

		expect(stat("Active")).toBe("4");
		expect(stat("Working")).toBe("2");
		expect(rowsOf("alpha")).toContainEqual(expect.stringMatching(/^Idle chat.*Running/));
	});

	it("surfaces OSC 7501 blocked approval and live message in the overview and counts it under Needs you", () => {
		const store = sidebarStore();
		store.set(externalInvocationRunningSessionIdsAtom, new Set(["a3"]));
		store.set(
			externalInvocationProgramStatusesAtom,
			new Map([
				[
					"a3",
					{
						state: "blocked",
						kind: "permission",
						message: "approve Write: src/app.ts",
						observedAt: 100,
					},
				],
			]),
		);
		renderPage(store);

		expect(stat("Active")).toBe("4");
		expect(stat("Needs you")).toBe("2");
		// 阻塞中的外部调用应排在 alpha 组最前面，显示精准状态和实时短语。
		expect(rowsOf("alpha")[0]).toMatch(/^Idle chat.*Needs approval.*approve Write: src\/app\.ts/);

		act(() => {
			store.set(
				externalInvocationProgramStatusesAtom,
				new Map([
					[
						"a3",
						{
							state: "working",
							progress: 60,
							message: "Running vitest",
							observedAt: 200,
						},
					],
				]),
			);
		});
		expect(stat("Needs you")).toBe("1");
		expect(stat("Working")).toBe("2");
		expect(rowsOf("alpha")).toContainEqual(expect.stringMatching(/^Idle chat.*Running · 60%.*Running vitest/));
	});

	it("narrows to one project and falls back to all once that project has nothing in progress", async () => {
		const user = userEvent.setup();
		const store = sidebarStore();
		renderPage(store);

		await user.click(screen.getByRole("button", { name: /^alpha/ }));
		expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["alpha"]);
		// 顶部计数仍是全局的。
		expect(stat("Active")).toBe("3");

		act(() => {
			store.set(runningSessionPathsAtom, new Set());
			store.set(attentionSessionPathsAtom, new Set());
		});
		expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["beta"]);
	});

	it("opens the clicked session and keeps sessions that cannot be opened unclickable", async () => {
		const user = userEvent.setup();
		const store = sidebarStore();
		store.set(sessionsMapAtom, (current) =>
			new Map(current).set("/w/beta", [
				session("b1", "/w/beta", "Release notes", {
					access: { readHistory: false, resume: false, rename: false, delete: false },
				}),
			]),
		);
		renderPage(store);

		await user.click(screen.getByRole("button", { name: /Refactor parser/ }));
		expect(opened).toEqual([["/w/alpha", "/s/a1.jsonl", undefined]]);

		const locked = screen.getByRole("button", { name: /Release notes/ });
		expect(locked).toHaveProperty("disabled", true);
		expect(locked.textContent).toContain("This session cannot be opened right now");
	});

	it("says nothing is in progress when no session is running, waiting or unseen", () => {
		renderPage(createStore());

		expect(screen.getByText("Nothing in progress right now")).toBeTruthy();
		expect(stat("Active")).toBe("0");
		expect(searchCalls).toHaveLength(0);
	});

	it("paints the page before looking up sessions the sidebar has not loaded", () => {
		vi.useFakeTimers();
		const store = createStore();
		store.set(runningSessionPathsAtom, new Set(["/s/nightly.jsonl"]));
		renderPage(store);

		expect(screen.getByRole("heading", { name: "Session Overview" })).toBeTruthy();
		expect(screen.getByRole("status").textContent).toContain("Loading sessions");
		expect(searchCalls).toHaveLength(0);

		act(() => vi.runOnlyPendingTimers());
		expect(searchCalls.map((call) => call.request.activePaths)).toEqual([["/s/nightly.jsonl"]]);

		const nightly: DesktopSessionSearchResult = {
			session: {
				id: "nightly",
				path: "/s/nightly.jsonl",
				cwd: "/w/repo-1",
				name: "Nightly lint",
				firstMessage: "",
				modifiedAt: Date.now(),
				access: { readHistory: true, resume: true, rename: true, delete: true },
			},
			sourceCwd: "/w/batch",
			sourceKind: "batch",
			sourceName: "Nightly",
			match: { field: "title", snippet: "Nightly lint" },
		};
		act(() => searchCalls[0].emit({ requestId: "1", results: [nightly], done: true }));

		expect(rowsOf("Nightly")).toEqual([expect.stringMatching(/^Nightly lint.*Running/)]);
		expect(stat("Working")).toBe("1");
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("switches to the completed tab in place, so going back leaves the overview", async () => {
		const user = userEvent.setup();
		renderPage(sidebarStore());

		await user.click(screen.getByRole("button", { name: "Completed" }));
		expect(navigate.mock.calls).toEqual([[{ to: "/sessions", search: { view: "completed" }, replace: true }]]);
	});
});
