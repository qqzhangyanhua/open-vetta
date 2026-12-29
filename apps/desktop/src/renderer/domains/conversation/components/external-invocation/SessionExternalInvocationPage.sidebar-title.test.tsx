// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	activeInputDraftKeyAtom,
	activeSessionAtom,
	defaultConversationCwdAtom,
	sessionDisplayLabel,
	sessionsMapAtom,
	UNNAMED_SESSION_LABEL,
} from "@shared/store/atoms";
import { clearExternalHistoryResumes } from "@shared/store/external-history-resume";
import { clearExternalRecipients } from "@shared/store/external-recipient";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessageInput } from "@vetta-org/theme-ui/chat";
import { getDefaultStore } from "jotai";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InputBarToolbar } from "../input-bar/InputBarToolbarActions";
import type { InputBarModel } from "../input-bar/types";
import { type ExternalInvocationClient, SessionExternalInvocationPage } from "./SessionExternalInvocationPage";

beforeEach(async () => {
	HTMLElement.prototype.scrollIntoView = vi.fn();
	HTMLElement.prototype.hasPointerCapture = () => false;
	HTMLElement.prototype.releasePointerCapture = () => undefined;
	clearExternalRecipients();
	clearExternalHistoryResumes();
	const store = getDefaultStore();
	store.set(activeInputDraftKeyAtom, null);
	store.set(activeSessionAtom, null);
	store.set(sessionsMapAtom, new Map());
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => {
	cleanup();
	const store = getDefaultStore();
	store.set(activeSessionAtom, null);
	store.set(sessionsMapAtom, new Map());
});

async function chooseRecipient(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
	await user.click(screen.getByLabelText("发给"));
	await user.click(await screen.findByRole("menuitem", { name }));
}

describe("external invocation optimistic sidebar title", () => {
	it("populates the sidebar label with the user prompt instead of 未命名会话 when creating a session with another agent", async () => {
		const user = userEvent.setup();
		const store = getDefaultStore();
		store.set(defaultConversationCwdAtom, "/conversations");
		const startedRequests: Array<Parameters<ExternalInvocationClient["start"]>[0]> = [];
		const ensureSession = async () => {
			store.set(activeSessionAtom, {
				runtimeId: "session-ext-1",
				cwd: "/conversations/uuid-1",
				sessionPath: "/conversations/sessions/session-ext-1.conversation.jsonl",
			});
			return { sessionId: "session-ext-1", cwd: "/conversations/uuid-1" };
		};
		const client: ExternalInvocationClient = {
			listAgents: async () => [{ id: "claude-code", label: "Claude Code", processForm: "interactive" }],
			start: async (request) => {
				startedRequests.push(request);
				return { invocationId: "inv-new" };
			},
			subscribe: () => () => undefined,
		};
		function NewSessionHarness(): JSX.Element {
			const [prompt, setPrompt] = useState("");
			return (
				<SessionExternalInvocationPage
					session={null}
					client={client}
					prompt={prompt}
					onPromptChange={setPrompt}
					showPrompt
					penguinTools={null}
					ensureSession={ensureSession}
				/>
			);
		}
		render(<NewSessionHarness />);
		await chooseRecipient(user, "Claude Code");
		await user.type(screen.getByLabelText("消息"), "帮我重构登录流程");
		await user.click(screen.getByRole("button", { name: "发给 Claude Code" }));
		await waitFor(() => expect(startedRequests).toHaveLength(1));

		const listed = store.get(sessionsMapAtom).get("/conversations") ?? [];
		const created = listed.find((item) => item.path === "/conversations/sessions/session-ext-1.conversation.jsonl");
		expect(created).toBeDefined();
		expect(sessionDisplayLabel(created!)).toBe("帮我重构登录流程");
		expect(sessionDisplayLabel(created!)).not.toBe(UNNAMED_SESSION_LABEL);
	});

	it("shows the external agent label instead of 未命名会话 when opening an external terminal with an empty prompt", async () => {
		const user = userEvent.setup();
		const store = getDefaultStore();
		store.set(defaultConversationCwdAtom, "/conversations");
		const startedRequests: Array<Parameters<ExternalInvocationClient["start"]>[0]> = [];
		const ensureSession = async () => {
			store.set(activeSessionAtom, {
				runtimeId: "session-ext-empty",
				cwd: "/conversations/uuid-2",
				sessionPath: "/conversations/sessions/session-ext-empty.conversation.jsonl",
			});
			return { sessionId: "session-ext-empty", cwd: "/conversations/uuid-2" };
		};
		const client: ExternalInvocationClient = {
			listAgents: async () => [{ id: "claude-code", label: "Claude Code", processForm: "interactive" }],
			start: async (request) => {
				startedRequests.push(request);
				return { invocationId: "inv-empty" };
			},
			subscribe: () => () => undefined,
		};
		const toolbarModel = {
			commands: undefined,
			sendingExternally: true,
			hasSession: true,
			labels: {
				toolbar: { skills: "Skills", addImage: "Add image", attachFile: "Attach file", queue: "Queue" },
				capsule: { removeDefault: "Remove", activeGroup: (count: number) => `${count}` },
			},
			leadingTools: [],
			activeActions: [],
			trailingTools: [],
			speechInput: null,
			canSend: false,
			canSendExternally: false,
			sendBehavior: "queueable",
			isEmpty: true,
			isStreaming: false,
			actions: {
				handleAbort: () => undefined,
				handleSend: () => undefined,
				handleSelectFiles: () => undefined,
				handleSelectImages: () => undefined,
			},
		} as unknown as InputBarModel;
		function EmptyTerminalHarness(): JSX.Element {
			const [prompt, setPrompt] = useState("");
			return (
				<MessageInput.Root focused={false}>
					<InputBarToolbar model={toolbarModel}>
						<SessionExternalInvocationPage
							session={null}
							client={client}
							prompt={prompt}
							onPromptChange={setPrompt}
							showPrompt={false}
							allowQuickOpenTerminal
							penguinTools={null}
							ensureSession={ensureSession}
						/>
					</InputBarToolbar>
				</MessageInput.Root>
			);
		}
		render(<EmptyTerminalHarness />);
		await chooseRecipient(user, "Claude Code");
		await user.click(await screen.findByRole("button", { name: "打开终端" }));
		await waitFor(() => expect(startedRequests).toHaveLength(1));

		const listed = store.get(sessionsMapAtom).get("/conversations") ?? [];
		const created = listed.find((item) => item.path === "/conversations/sessions/session-ext-empty.conversation.jsonl");
		expect(created).toBeDefined();
		expect(sessionDisplayLabel(created!)).toBe("Claude Code");
		expect(sessionDisplayLabel(created!)).not.toBe(UNNAMED_SESSION_LABEL);
	});
});
