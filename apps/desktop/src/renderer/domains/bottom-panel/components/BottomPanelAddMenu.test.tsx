// @vitest-environment jsdom

import {
	activeSessionAtom,
	bottomPanelStateAtomFamily,
	collectBottomPanelTabs,
	defaultConversationCwdAtom,
	dispatchBottomPanelAtomFamily,
	emptyBottomPanelState,
	openSessionFnRef,
	sessionExternalAgentsAtom,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { clearExternalRecipients, externalRecipientFor, rememberExternalRecipient } from "@shared/store/external-recipient";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BottomPanelComponentDefinition } from "../registry/types";
import { BottomPanelAddMenu } from "./BottomPanelAddMenu";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { exists: () => true } }),
}));

const terminal: BottomPanelComponentDefinition = {
	id: "terminal",
	source: "builtin",
	defaultMeta: { label: "终端", icon: "icon-[solar--command-linear]" },
	component: () => null,
};

describe("bottom panel add menu external agents", () => {
	const startedRequests: Array<Record<string, unknown>> = [];

	beforeEach(() => {
		startedRequests.length = 0;
		clearExternalRecipients();
		openSessionFnRef.current = null;
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {
					listAgents: async () => [{ id: "grok", label: "Grok" }],
					start: async (request: Record<string, unknown>) => {
						startedRequests.push(request);
						return { invocationId: "inv-2" };
					},
				},
			},
		});
	});

	afterEach(() => {
		openSessionFnRef.current = null;
		clearExternalRecipients();
	});

	it("lists Grok under 内置 and creates an independent Vetta session instead of reusing the current session panel", async () => {
		const user = userEvent.setup();
		const store = createStore();
		store.set(defaultConversationCwdAtom, "/conversations");
		store.set(activeSessionAtom, {
			cwd: "/conversations/uuid-1",
			sessionPath: "/conversations/sessions/s1.jsonl",
			runtimeId: "rt-1",
		});
		// 原会话已有运行中的 agy 标签，不能被新建的外部 Agent 覆盖或拼在一起。
		rememberExternalRecipient("/conversations/sessions/s1.jsonl", "agy");
		store.set(dispatchBottomPanelAtomFamily("/conversations/sessions/s1.jsonl"), {
			type: "open-external-invocation",
			tabId: "inv-agy",
			newLeafId: "leaf-agy",
			payload: { invocationId: "inv-agy", status: "running", agentId: "agy", agentLabel: "agy", sessionId: "rt-1" },
		});
		store.set(dispatchBottomPanelAtomFamily("/conversations/sessions/s1.jsonl"), {
			type: "set-filled",
			filled: true,
		});

		const openedCwds: string[] = [];
		openSessionFnRef.current = async (cwd, sessionPath, _mode, options) => {
			expect(sessionPath).toBeUndefined();
			expect(options?.navigateBeforeCreate).toBe(true);
			openedCwds.push(cwd);
			store.set(activeSessionAtom, {
				cwd: "/conversations/uuid-2",
				sessionPath: "/conversations/sessions/s2.jsonl",
				runtimeId: "rt-2",
			});
			await options?.onPromptReady?.("rt-2");
		};

		render(
			<Provider store={store}>
				<BottomPanelAddMenu definitions={[terminal]} state={emptyBottomPanelState()} onPick={() => undefined} />
			</Provider>,
		);
		await user.click(screen.getByLabelText("bottomPanel.actions.add"));
		await waitFor(() => expect(screen.getByText("externalInvocation.agent.grok")).toBeTruthy());
		const grok = screen.getByText("externalInvocation.agent.grok").closest("button");
		expect(grok?.querySelector("[aria-hidden]")).not.toBeNull();
		expect(grok?.querySelector("[class*='monitor']")).toBeNull();
		await user.click(screen.getByText("externalInvocation.agent.grok"));

		await waitFor(() =>
			expect(startedRequests).toEqual([
				expect.objectContaining({
					sessionId: "rt-2",
					cwd: "/conversations/uuid-2",
					prompt: "",
					agentId: "grok",
					newSession: true,
				}),
			]),
		);
		// 默认对话子目录应归一到桶目录再建新会话，避免复用 s1 的目录。
		expect(openedCwds).toEqual(["/conversations"]);
		// 原会话 s1 保持完整：仍只有 agy 标签且接收方不变。
		expect(collectBottomPanelTabs(store.get(bottomPanelStateAtomFamily("/conversations/sessions/s1.jsonl")).root).map((t) => t.tabId)).toEqual([
			"inv-agy",
		]);
		expect(externalRecipientFor("/conversations/sessions/s1.jsonl")).toBe("agy");
		// 新会话 s2 拥有独立的全屏 grok 终端、接收方与乐观侧栏条目 + Agent 归属。
		const s2Panel = store.get(bottomPanelStateAtomFamily("/conversations/sessions/s2.jsonl"));
		expect(s2Panel.filled).toBe(true);
		expect(collectBottomPanelTabs(s2Panel.root).map((t) => t.tabId)).toEqual(["inv-2"]);
		expect(externalRecipientFor("/conversations/sessions/s2.jsonl")).toBe("grok");
		expect(store.get(sessionExternalAgentsAtom)?.get("rt-2")).toEqual({
			agentId: "grok",
			externalSessionId: null,
		});
		expect(store.get(sessionsMapAtom).get("/conversations")?.some((item) => item.id === "rt-2")).toBe(true);
	});

	it("shows only the CLIs that listAgents found on PATH", async () => {
		const user = userEvent.setup();
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {
					listAgents: async () => [
						{ id: "pi", label: "pi" },
						{ id: "droid", label: "droid" },
					],
					start: async (request: Record<string, unknown>) => {
						startedRequests.push(request);
						return { invocationId: "inv-2" };
					},
				},
			},
		});
		const store = createStore();
		store.set(activeSessionAtom, { cwd: "/work/app", sessionPath: "/work/app.jsonl", runtimeId: "rt-1" });
		render(
			<Provider store={store}>
				<BottomPanelAddMenu definitions={[terminal]} state={emptyBottomPanelState()} onPick={() => undefined} />
			</Provider>,
		);
		await user.click(screen.getByLabelText("bottomPanel.actions.add"));
		await waitFor(() => expect(screen.getByText("externalInvocation.agent.pi")).toBeTruthy());
		expect(screen.getByText("externalInvocation.agent.pi").closest("button")?.querySelector("[aria-hidden]")).not.toBeNull();
		expect(screen.getByText("externalInvocation.agent.droid").closest("button")?.querySelector("[aria-hidden]")).not.toBeNull();
		expect(screen.queryByText("externalInvocation.agent.opencode")).toBeNull();
		expect(screen.queryByText("externalInvocation.agent.grok")).toBeNull();
	});
});

