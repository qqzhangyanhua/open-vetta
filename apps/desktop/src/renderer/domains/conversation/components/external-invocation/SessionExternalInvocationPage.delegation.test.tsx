// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { activeInputDraftKeyAtom } from "@shared/store/atoms";
import { clearExternalHistoryResumes } from "@shared/store/external-history-resume";
import { clearExternalRecipients } from "@shared/store/external-recipient";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore } from "jotai";
import { type JSX, useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type ExternalInvocationClient,
	type ExternalInvocationClientEvent,
	SessionExternalInvocationPage,
} from "./SessionExternalInvocationPage";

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

afterEach(() => cleanup());

function Harness({
	client,
	onInvocationEvent,
}: {
	client: ExternalInvocationClient;
	onInvocationEvent: (event: ExternalInvocationClientEvent) => void;
}): JSX.Element {
	const [prompt, setPrompt] = useState("");
	return (
		<SessionExternalInvocationPage
			session={{ sessionId: "session-1", cwd: "/work/app" }}
			client={client}
			prompt={prompt}
			onPromptChange={setPrompt}
			showPrompt
			penguinTools={null}
			onInvocationEvent={onInvocationEvent}
		/>
	);
}

describe("a terminal penguin handed a task to", () => {
	it("opens its terminal but adds no card and is not continued by the user's next send", async () => {
		const user = userEvent.setup();
		let listener: ((event: ExternalInvocationClientEvent) => void) | undefined;
		const forwarded: ExternalInvocationClientEvent["type"][] = [];
		const client: ExternalInvocationClient = {
			listAgents: async () => [{ id: "claude-code", label: "Claude Code", processForm: "interactive" }],
			start: async () => ({ invocationId: "inv-1" }),
			subscribe: (_sessionId, next) => {
				listener = next;
				return () => {
					listener = undefined;
				};
			},
		};
		render(<Harness client={client} onInvocationEvent={(event) => forwarded.push(event.type)} />);
		await user.click(screen.getByLabelText("发给"));
		await user.click(await screen.findByRole("menuitem", { name: "Claude Code" }));
		const delegation = { toolCallId: "call-1" };
		await act(async () => {
			listener?.({
				type: "running",
				invocationId: "inv-delegated",
				prompt: "add a test",
				agentId: "claude-code",
				externalSessionId: "sess-9",
				delegation,
			});
		});
		expect(forwarded).toEqual(["running"]);
		expect(screen.queryByText("运行中")).toBeNull();
		expect(screen.queryByRole("button", { name: "开新会话" })).toBeNull();
		expect(screen.getByLabelText("消息")).toBeTruthy();
		await act(async () => {
			listener?.({ type: "completed", invocationId: "inv-delegated", exitCode: 0, delegation });
		});
		expect(forwarded).toEqual(["running", "completed"]);
		expect(screen.queryByText("已完成")).toBeNull();
	});
});
