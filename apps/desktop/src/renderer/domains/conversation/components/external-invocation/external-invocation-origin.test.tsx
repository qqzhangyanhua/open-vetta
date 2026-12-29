// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	activeInputDraftKeyAtom,
	activeSessionAtom,
	bottomPanelStateAtomFamily,
	dispatchBottomPanelAtomFamily,
	findBottomPanelTab,
	openSessionFnRef,
	sessionContextMenuAtom,
	sessionDisplayLabel,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { clearExternalInvocationOrigins } from "@shared/store/external-invocation-origins";
import { clearExternalHistoryResumes } from "@shared/store/external-history-resume";
import { clearExternalRecipients } from "@shared/store/external-recipient";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore, useAtomValue, useSetAtom } from "jotai";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionContextMenu } from "../../../project/components/SessionContextMenu";
import { DefaultSessionList } from "../../../project/components/sidebar/projects/panel/DefaultSessionList";
import type { SidebarConversationInfo } from "../../../project/services/sidebar-conversation-projection";
import {
	SessionExternalInvocationPage,
	type ExternalInvocationClient,
	type ExternalInvocationClientEvent,
} from "./SessionExternalInvocationPage";

vi.mock("@tanstack/react-router", () => ({
	useLocation: () => ({ pathname: "/" }),
	useNavigate: () => vi.fn(),
}));

vi.mock("@vetta-org/ui", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@vetta-org/ui")>();
	return {
		...actual,
		cn: (...classes: unknown[]) => classes.filter(Boolean).join(" "),
	Button: ({
		children,
		disabled,
		onClick,
		type = "button",
	}: {
		children: ReactNode;
		disabled?: boolean;
		onClick?: () => void;
		type?: "button" | "submit";
	}) => (
		<button type={type} disabled={disabled} onClick={onClick}>
			{children}
		</button>
	),
	DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
	DropdownMenuContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
	DropdownMenuItem: ({
		children,
		onSelect,
		disabled,
	}: {
		children: ReactNode;
		onSelect?: () => void;
		disabled?: boolean;
	}) => (
		<button type="button" role="menuitem" disabled={disabled} onClick={() => onSelect?.()}>
			{children}
		</button>
	),
	DropdownMenuSeparator: () => <hr />,
	DropdownMenuSub: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	DropdownMenuSubTrigger: ({ children }: { children: ReactNode }) => (
		<button type="button" role="menuitem">
			{children}
		</button>
	),
		DropdownMenuSubContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
	};
});

const DRAFT = "/work/vetta-1.jsonl";
let originDropped = false;

function externalSession(id: string, name: string): SidebarConversationInfo {
	return {
		kind: "conversation",
		id,
		path: `/tmp/grok/${id}/summary.json`,
		cwd: "/work/other",
		name,
		firstMessage: name,
		modifiedAt: Date.now() - 60_000,
		origin: { tool: "grok", path: `/tmp/grok/${id}/summary.json` },
		access: { readHistory: true, resume: false, rename: false, delete: false },
	};
}

function MenuHost(): JSX.Element | null {
	const menu = useAtomValue(sessionContextMenuAtom);
	const setMenu = useSetAtom(sessionContextMenuAtom);
	if (!menu) return null;
	return <SessionContextMenu {...menu} onClose={() => setMenu(null)} onDelete={() => undefined} />;
}

beforeEach(async () => {
	originDropped = false;
	clearExternalRecipients();
	clearExternalHistoryResumes();
	clearExternalInvocationOrigins();
	const store = (await import("jotai")).getDefaultStore();
	store.set(activeInputDraftKeyAtom, DRAFT);
	store.set(sessionContextMenuAtom, null);
	store.set(
		sessionsMapAtom,
		new Map([
			[
				"/work",
				[
					{
						id: "vetta-1",
						path: DRAFT,
						cwd: "/work",
						firstMessage: "hello",
						modifiedAt: 1,
					},
				],
			],
		]),
	);
	openSessionFnRef.current = null;
	initI18n();
	await i18n.changeLanguage("zh");
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			externalInvocations: {
				recordedDirectoryExists: async () => true,
				origins: async () =>
					originDropped
						? []
						: [{ externalSessionId: "sess-9", sessionId: "vetta-1", invocationId: "inv-1" }],
			},
			im: { onSessionChanged: () => () => undefined },
			session: { onSessionsChanged: () => () => undefined },
			config: { onProjectsChanged: () => () => undefined },
			shell: { showInFolder: () => undefined },
		},
	});
});

afterEach(() => {
	openSessionFnRef.current = null;
	cleanup();
});

describe("penguin-initiated external history", () => {
	it("marks rows started by penguin, offers a jump back, and shows a resume capsule in that session", async () => {
		const user = userEvent.setup();
		const openCalls: Array<{ cwd?: string; sessionPath?: string }> = [];
		openSessionFnRef.current = async (cwd?: string, sessionPath?: string) => {
			openCalls.push({ cwd, sessionPath });
		};
		const client: ExternalInvocationClient = {
			listAgents: async () => [{ id: "grok", label: "Grok" }],
			start: async () => ({ invocationId: "inv-1" }),
			subscribe: () => () => undefined,
		};
		function Flow(): JSX.Element {
			const [prompt, setPrompt] = useState("");
			return (
				<>
					<DefaultSessionList
						activeSessionPath=""
						cwd="/tmp/grok"
						filter="external"
						loading={false}
						onRenameSession={() => undefined}
						onSelectSession={() => undefined}
						scrollParent={null}
						sessions={[externalSession("sess-9", "Fix the login bug"), externalSession("sess-else", "Wrote this in Grok")]}
					/>
					<MenuHost />
					<SessionExternalInvocationPage
						session={{ sessionId: "vetta-1", cwd: "/work" }}
						client={client}
						draftKey={DRAFT}
						prompt={prompt}
						onPromptChange={setPrompt}
						showPrompt
						penguinTools={<span>模型</span>}
					/>
				</>
			);
		}
		render(<Flow />);
		await waitFor(() => expect(screen.getByRole("button", { name: /Fix the login bug/ }).textContent).toContain("由 penguin 发起"));
		expect(screen.getByRole("button", { name: /Wrote this in Grok/ }).textContent).not.toContain("由 penguin 发起");

		const elsewhere = screen.getByRole("button", { name: /Wrote this in Grok/ }).parentElement;
		if (!elsewhere) throw new Error("missing row");
		await user.click(within(elsewhere).getByRole("button", { name: "更多" }));
		expect(screen.queryByRole("menuitem", { name: "打开发起它的会话" })).toBeNull();

		const started = screen.getByRole("button", { name: /Fix the login bug/ }).parentElement;
		if (!started) throw new Error("missing row");
		await user.click(within(started).getByRole("button", { name: "更多" }));
		await user.click(await screen.findByRole("menuitem", { name: "打开发起它的会话" }));
		expect(openCalls).toEqual([{ cwd: "/work", sessionPath: DRAFT }]);

		await user.click(within(started).getByRole("button", { name: "更多" }));
		await waitFor(() => {
			const item = screen.getByRole("menuitem", { name: "在当前会话里用 Grok 续跑" });
			expect(item.getAttribute("data-disabled")).toBeNull();
			expect(item.getAttribute("aria-disabled")).not.toBe("true");
		});
		const store = (await import("jotai")).getDefaultStore();
		store.set(activeSessionAtom, { cwd: "/work", sessionPath: DRAFT, runtimeId: "vetta-1" });
		window.location.hash = "#/";
		openCalls.length = 0;
		await user.click(screen.getByRole("menuitem", { name: "在当前会话里用 Grok 续跑" }));
		expect(screen.getByText("续跑：Fix the login bug")).toBeTruthy();
		expect(openCalls).toEqual([]);
		await waitFor(() => expect(screen.getByLabelText("发给").textContent).toContain("Grok"));

		window.location.hash = "#/viewer/grok";
		await user.click(within(started).getByRole("button", { name: "更多" }));
		await user.click(await screen.findByRole("menuitem", { name: "在当前会话里用 Grok 续跑" }));
		expect(openCalls).toEqual([{ cwd: "/work", sessionPath: DRAFT }]);
		window.location.hash = "";

		originDropped = true;
		store.set(sessionsMapAtom, new Map());
		await waitFor(() =>
			expect(screen.getByRole("button", { name: /Fix the login bug/ }).textContent).not.toContain("由 penguin 发起"),
		);
		await user.click(within(started).getByRole("button", { name: "更多" }));
		expect(screen.queryByRole("menuitem", { name: "打开发起它的会话" })).toBeNull();
	});

	it("opens a terminal with the agent resume command when no session is open", async () => {
		const user = userEvent.setup();
		const store = getDefaultStore();
		store.set(activeInputDraftKeyAtom, null);
		const startedRequests: unknown[] = [];
		const start = async (request: unknown) => {
			startedRequests.push(request);
			return { invocationId: "inv-resume" };
		};
		const openedCalls: Array<{
			cwd?: string;
			draft?: string;
			mode?: string;
			options?: { navigateBeforeCreate?: boolean; onPromptReady?: (sessionId: string) => void };
		}> = [];
		openSessionFnRef.current = async (
			cwd?: string,
			draft?: string,
			mode?: string,
			options?: { navigateBeforeCreate?: boolean; onPromptReady?: (sessionId: string) => void },
		) => {
			openedCalls.push({ cwd, draft, mode, options });
		};
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {
					recordedDirectoryExists: async () => true,
					origins: async () => [],
					start,
				},
				im: { onSessionChanged: () => () => undefined },
				session: { onSessionsChanged: () => () => undefined },
				config: { onProjectsChanged: () => () => undefined },
				shell: { showInFolder: () => undefined },
			},
		});
		render(
			<>
				<DefaultSessionList
					activeSessionPath=""
					cwd="/tmp/grok"
					filter="external"
					loading={false}
					onRenameSession={() => undefined}
					onSelectSession={() => undefined}
					scrollParent={null}
					sessions={[externalSession("sess-9", "Fix the login bug")]}
				/>
				<MenuHost />
			</>,
		);
		const row = screen.getByRole("button", { name: /Fix the login bug/ }).parentElement;
		if (!row) throw new Error("missing row");
		await user.click(within(row).getByRole("button", { name: "更多" }));
		const item = await screen.findByRole("menuitem", { name: "在终端里用 Grok 续跑" });
		await waitFor(() => {
			expect(item.getAttribute("data-disabled")).toBeNull();
			expect(item.getAttribute("aria-disabled")).not.toBe("true");
		});
		await user.click(item);
		expect(startedRequests).toEqual([]);
		expect(openedCalls).toEqual([
			{
				cwd: "/work/other",
				draft: undefined,
				mode: undefined,
				options: expect.objectContaining({ navigateBeforeCreate: true }),
			},
		]);
		const options = openedCalls[0]?.options;
		if (!options) throw new Error("missing openSession options");
		store.set(activeSessionAtom, {
			cwd: "/work/other",
			sessionPath: "/sessions/new.jsonl",
			runtimeId: "rt-new",
		});
		options.onPromptReady?.("rt-new");
		await waitFor(() =>
			expect(startedRequests).toEqual([
				{
					sessionId: "rt-new",
					cwd: "/work/other",
					prompt: "",
					agentId: "grok",
					newSession: false,
					historyResume: { externalSessionId: "sess-9", cwd: "/work/other", title: "Fix the login bug" },
				},
			]),
		);
		const created = (store.get(sessionsMapAtom).get("/work/other") ?? []).find(
			(item) => item.path === "/sessions/new.jsonl",
		);
		expect(created).toBeDefined();
		expect(sessionDisplayLabel(created!)).toBe("Fix the login bug");
		const panel = store.get(bottomPanelStateAtomFamily("/sessions/new.jsonl"));
		expect(panel.filled).toBe(true);
		expect(findBottomPanelTab(panel.root, "inv-resume")?.tab.payload).toMatchObject({
			invocationId: "inv-resume",
			status: "running",
			agentId: "grok",
			sessionId: "rt-new",
		});
		store.set(dispatchBottomPanelAtomFamily("/sessions/new.jsonl"), { type: "close-tab", tabId: "inv-resume" });
		store.set(activeSessionAtom, null);
	});

	it("shows the penguin marker after the run finishes, without remounting the sidebar", async () => {
		let located = false;
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {
					recordedDirectoryExists: async () => true,
					origins: async () =>
						located ? [{ externalSessionId: "sess-9", sessionId: "vetta-1", invocationId: "inv-1" }] : [],
				},
				im: { onSessionChanged: () => () => undefined },
				session: { onSessionsChanged: () => () => undefined },
				config: { onProjectsChanged: () => () => undefined },
			},
		});
		const subscriber: { emit: ((event: ExternalInvocationClientEvent) => void) | null } = { emit: null };
		const client: ExternalInvocationClient = {
			listAgents: async () => [{ id: "grok", label: "Grok" }],
			start: async () => ({ invocationId: "inv-1" }),
			subscribe: (_sessionId, listener) => {
				subscriber.emit = listener;
				return () => {
					subscriber.emit = null;
				};
			},
		};
		function Flow(): JSX.Element {
			const [prompt, setPrompt] = useState("");
			return (
				<>
					<DefaultSessionList
						activeSessionPath=""
						cwd="/tmp/grok"
						filter="external"
						loading={false}
						onRenameSession={() => undefined}
						onSelectSession={() => undefined}
						scrollParent={null}
						sessions={[externalSession("sess-9", "Fix the login bug")]}
					/>
					<SessionExternalInvocationPage
						session={{ sessionId: "vetta-1", cwd: "/work" }}
						client={client}
						draftKey={DRAFT}
						prompt={prompt}
						onPromptChange={setPrompt}
						showPrompt
						penguinTools={<span>模型</span>}
					/>
				</>
			);
		}
		render(<Flow />);
		await waitFor(() => expect(screen.getByRole("button", { name: /Fix the login bug/ })).toBeTruthy());
		expect(screen.getByRole("button", { name: /Fix the login bug/ }).textContent).not.toContain("由 penguin 发起");
		located = true;
		if (!subscriber.emit) throw new Error("missing subscriber");
		subscriber.emit({ type: "completed", invocationId: "inv-1", agentId: "grok", externalSessionId: "sess-9" });
		await waitFor(() =>
			expect(screen.getByRole("button", { name: /Fix the login bug/ }).textContent).toContain("由 penguin 发起"),
		);
	});
});
