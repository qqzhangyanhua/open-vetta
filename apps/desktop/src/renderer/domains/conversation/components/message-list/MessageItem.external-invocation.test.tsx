// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	activeInputDraftKeyAtom,
	activeSessionAtom,
	bottomPanelStateAtomFamily,
	findBottomPanelTab,
} from "@shared/store/atoms";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventMessage } from "../../conversation-view/event-message";
import { ConversationMessageScope } from "../../conversation-view/message-scope";
import { SessionExternalInvocationEvent } from "../../session-conversation/SessionExternalInvocationEvent";
import type { ChatConversationItem } from "./types";

beforeEach(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("external invocation history card", () => {
	it("opens the terminal from the conversation card", async () => {
		const user = userEvent.setup();
		const store = createStore();
		store.set(activeInputDraftKeyAtom, "/sessions/s.jsonl");
		store.set(activeSessionAtom, {
			cwd: "/work/app",
			sessionPath: "/sessions/s.jsonl",
			runtimeId: "rt-1",
		});
		const message: ChatConversationItem = {
			kind: "event",
			id: "external-invocation-inv-1",
			timestamp: Date.parse("2026-09-24T06:00:00.000Z"),
			event: {
				kind: "external_invocation",
				invocationId: "inv-1",
				agentId: "grok",
				prompt: "fix the test",
				status: "completed",
				exitCode: 0,
				failureReason: null,
			},
		};
		render(
			<Provider store={store}>
				<ConversationMessageScope
					row={{ message, index: 0, isTail: true, isLastUserMessage: false }}
				>
					<EventMessage.Root>
						<SessionExternalInvocationEvent />
					</EventMessage.Root>
				</ConversationMessageScope>
			</Provider>,
		);
		await user.click(screen.getByRole("button", { name: "在终端查看" }));
		const panel = store.get(bottomPanelStateAtomFamily("/sessions/s.jsonl"));
		expect(findBottomPanelTab(panel.root, "inv-1")?.tab.payload).toMatchObject({
			invocationId: "inv-1",
			status: "finished",
			sessionId: "rt-1",
		});
	});

	it("reviews the working copy only on a call that ran in one", async () => {
		const reviewed: string[] = [];
		vi.stubGlobal("vetta", {
			externalInvocations: {
				reviewWorkingCopy: async (invocationId: string) => {
					reviewed.push(invocationId);
					return { state: "open", files: [{ path: "a.ts", change: "modified", diff: "-1 a\n+1 b", omitted: null }] };
				},
				landWorkingCopy: async () => ({ status: "landed", files: [] }),
				discardWorkingCopy: async () => undefined,
				restoreWorkingCopy: async () => undefined,
			},
		});
		const card = (invocationId: string, workingCopyId?: string): JSX.Element => {
			const message: ChatConversationItem = {
				kind: "event",
				id: `external-invocation-${invocationId}`,
				timestamp: Date.parse("2026-09-24T06:00:00.000Z"),
				event: {
					kind: "external_invocation",
					invocationId,
					agentId: "claude-code",
					prompt: "try it",
					status: "completed",
					exitCode: 0,
					failureReason: null,
					...(workingCopyId ? { workingCopyId } : {}),
				},
			};
			return (
				<Provider store={createStore()}>
					<ConversationMessageScope row={{ message, index: 0, isTail: true, isLastUserMessage: false }}>
						<EventMessage.Root>
							<SessionExternalInvocationEvent />
						</EventMessage.Root>
					</ConversationMessageScope>
				</Provider>
			);
		};
		render(
			<>
				{card("inv-plain")}
				{card("inv-copy", "external-inv-copy")}
			</>,
		);

		expect(await screen.findByText("副本里改了 1 个文件")).toBeTruthy();
		expect(screen.getAllByRole("region", { name: "工作副本" })).toHaveLength(1);
		expect(reviewed).toEqual(["inv-copy"]);
	});
});
