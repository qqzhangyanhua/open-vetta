// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { activeInputDraftKeyAtom, recordOptimisticSessionExternalAgent } from "@shared/store/atoms";
import { clearExternalHistoryResumes } from "@shared/store/external-history-resume";
import {
	clearExternalRecipients,
	externalRecipientFor,
	rememberExternalRecipient,
} from "@shared/store/external-recipient";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ExternalInvocationClient, SessionExternalInvocationPage } from "./SessionExternalInvocationPage";

beforeEach(async () => {
	HTMLElement.prototype.scrollIntoView = () => undefined;
	HTMLElement.prototype.hasPointerCapture = () => false;
	HTMLElement.prototype.releasePointerCapture = () => undefined;
	clearExternalRecipients();
	clearExternalHistoryResumes();
	getDefaultStore().set(activeInputDraftKeyAtom, null);
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => {
	cleanup();
	clearExternalRecipients();
});

async function chooseRecipient(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
	await user.click(screen.getByLabelText("发给"));
	await user.click(await screen.findByRole("menuitem", { name }));
}

describe("SessionExternalInvocationPage session splitting", () => {
	it("hands off recipient selection to onSelectRecipient without mutating the current session recipient", async () => {
		const user = userEvent.setup();
		const selected: Array<{ id: string; label: string; processForm?: string }> = [];
		const client: ExternalInvocationClient = {
			listAgents: async () => [
				{ id: "agy", label: "agy", processForm: "interactive" },
				{ id: "codex", label: "codex", processForm: "interactive" },
			],
			start: async () => ({ invocationId: "inv-unused" }),
			subscribe: () => () => undefined,
		};
		rememberExternalRecipient("/s/agy.jsonl", "agy");
		render(
			<SessionExternalInvocationPage
				session={{ sessionId: "session-agy", cwd: "/work/app" }}
				client={client}
				prompt=""
				onPromptChange={() => undefined}
				showPrompt={false}
				switcherOnly
				draftKey="/s/agy.jsonl"
				penguinTools={null}
				onSelectRecipient={(agent) => {
					selected.push(agent);
					return true;
				}}
			/>,
		);
		await chooseRecipient(user, "codex");
		expect(selected).toEqual([{ id: "codex", label: "codex", processForm: "interactive" }]);
		expect(externalRecipientFor("/s/agy.jsonl")).toBe("agy");
	});

	it("delegates to onBeforeLaunchInExistingSession instead of starting inside the existing session", async () => {
		const user = userEvent.setup();
		const startedRequests: Array<Parameters<ExternalInvocationClient["start"]>[0]> = [];
		const forked: Array<{ agentId: string; prompt: string }> = [];
		let send: (() => void) | null = null;
		const client: ExternalInvocationClient = {
			listAgents: async () => [{ id: "codex", label: "codex", processForm: "interactive" }],
			start: async (request) => {
				startedRequests.push(request);
				return { invocationId: "inv-unused" };
			},
			subscribe: () => () => undefined,
		};
		render(
			<SessionExternalInvocationPage
				session={{ sessionId: "session-1", cwd: "/work/app" }}
				client={client}
				prompt="who are you"
				onPromptChange={() => undefined}
				showPrompt={false}
				penguinTools={null}
				onBindSend={(next) => {
					send = next;
				}}
				onBeforeLaunchInExistingSession={async (req) => {
					forked.push({ agentId: req.agentId, prompt: req.prompt });
					return true;
				}}
			/>,
		);
		await chooseRecipient(user, "codex");
		await act(async () => {
			send?.();
		});
		await waitFor(() => expect(forked).toEqual([{ agentId: "codex", prompt: "who are you" }]));
		expect(startedRequests).toEqual([]);
	});

	it("resumes the session's recorded externalSessionId when continuing the same external agent in place", async () => {
		const user = userEvent.setup();
		const startedRequests: Array<Parameters<ExternalInvocationClient["start"]>[0]> = [];
		let send: (() => void) | null = null;
		recordOptimisticSessionExternalAgent("session-codex-resume", "codex", "cdx-99");
		const client: ExternalInvocationClient = {
			listAgents: async () => [{ id: "codex", label: "codex", processForm: "interactive" }],
			start: async (request) => {
				startedRequests.push(request);
				return { invocationId: "inv-resume" };
			},
			subscribe: () => () => undefined,
		};
		render(
			<SessionExternalInvocationPage
				session={{ sessionId: "session-codex-resume", cwd: "/work/app" }}
				client={client}
				prompt="continue fixing"
				onPromptChange={() => undefined}
				showPrompt={false}
				penguinTools={null}
				onBindSend={(next) => {
					send = next;
				}}
				onBeforeLaunchInExistingSession={() => false}
			/>,
		);
		await chooseRecipient(user, "codex");
		await act(async () => {
			send?.();
		});
		await waitFor(() =>
			expect(startedRequests).toEqual([
				expect.objectContaining({
					sessionId: "session-codex-resume",
					agentId: "codex",
					prompt: "continue fixing",
					externalSessionId: "cdx-99",
					newSession: false,
				}),
			]),
		);
	});
});
