// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { activeInputDraftKeyAtom, toastsAtom } from "@shared/store/atoms";
import { clearExternalHistoryResumes } from "@shared/store/external-history-resume";
import { clearExternalRecipients } from "@shared/store/external-recipient";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore } from "jotai";
import { type JSX, useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type ExternalInvocationClient,
	type ExternalInvocationClientEvent,
	SessionExternalInvocationPage,
} from "./SessionExternalInvocationPage";

type StartRequest = Parameters<ExternalInvocationClient["start"]>[0];

beforeEach(async () => {
	HTMLElement.prototype.scrollIntoView = () => undefined;
	HTMLElement.prototype.hasPointerCapture = () => false;
	HTMLElement.prototype.releasePointerCapture = () => undefined;
	clearExternalRecipients();
	clearExternalHistoryResumes();
	getDefaultStore().set(activeInputDraftKeyAtom, null);
	getDefaultStore().set(toastsAtom, []);
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => cleanup());

function Harness({ client }: { client: ExternalInvocationClient }): JSX.Element {
	const [prompt, setPrompt] = useState("");
	return (
		<SessionExternalInvocationPage
			session={{ sessionId: "session-1", cwd: "/work/app" }}
			client={client}
			prompt={prompt}
			onPromptChange={setPrompt}
			showPrompt
			penguinTools={null}
		/>
	);
}

function fakeClient(start: (request: StartRequest) => Promise<{ invocationId: string }>) {
	let listener: ((event: ExternalInvocationClientEvent) => void) | undefined;
	const client: ExternalInvocationClient = {
		listAgents: async () => [{ id: "claude-code", label: "Claude Code", processForm: "one-shot" }],
		start,
		subscribe: (_sessionId, next) => {
			listener = next;
			return () => {
				listener = undefined;
			};
		},
	};
	return { client, emit: (event: ExternalInvocationClientEvent) => listener?.(event) };
}

async function chooseClaudeCode(user: ReturnType<typeof userEvent.setup>): Promise<void> {
	await user.click(screen.getByLabelText("发给"));
	await user.click(await screen.findByRole("menuitem", { name: "Claude Code" }));
}

async function toggleWorkingCopy(user: ReturnType<typeof userEvent.setup>): Promise<void> {
	await user.click(screen.getByLabelText("发给"));
	await user.click(await screen.findByRole("menuitemcheckbox", { name: "独立工作副本" }));
	await user.keyboard("{Escape}");
}

async function send(user: ReturnType<typeof userEvent.setup>, text: string): Promise<void> {
	await user.type(screen.getByLabelText("消息"), text);
	await user.click(screen.getByRole("button", { name: "发给 Claude Code" }));
}

describe("sending to an external agent in a working copy of its own", () => {
	it("opens a copy for every send while checked, and keeps those runs out of the user's own lane", async () => {
		const user = userEvent.setup();
		const requests: StartRequest[] = [];
		const { client, emit } = fakeClient(async (request) => {
			requests.push(request);
			return { invocationId: `inv-${requests.length}` };
		});
		render(<Harness client={client} />);
		await chooseClaudeCode(user);
		await toggleWorkingCopy(user);

		await send(user, "try the refactor");
		await waitFor(() => expect(requests).toHaveLength(1));
		expect(requests[0]).toMatchObject({
			prompt: "try the refactor",
			isolated: true,
			newSession: true,
			externalSessionId: null,
		});
		await act(async () => {
			emit({
				type: "running",
				invocationId: "inv-1",
				agentId: "claude-code",
				prompt: "try the refactor",
				externalSessionId: "sess-copy",
				workingCopyId: "external-inv-1",
			});
		});
		expect(screen.queryByText("运行中")).toBeNull();
		expect(screen.queryByRole("button", { name: "开新会话" })).toBeNull();

		await send(user, "and another take");
		await waitFor(() => expect(requests).toHaveLength(2));
		expect(requests[1]).toMatchObject({ isolated: true, newSession: true });

		await toggleWorkingCopy(user);
		await send(user, "now in the project");
		await waitFor(() => expect(requests).toHaveLength(3));
		expect(requests[2]).toMatchObject({ newSession: false, externalSessionId: null });
		expect(requests[2]).not.toHaveProperty("isolated");
	});

	it("says why no copy could be made and gives the message back", async () => {
		const user = userEvent.setup();
		const { client } = fakeClient(async () => {
			throw new Error(
				"Error invoking remote method 'external-invocation:start': Error: external-working-copy-unavailable:unborn-repository",
			);
		});
		render(<Harness client={client} />);
		await chooseClaudeCode(user);
		await toggleWorkingCopy(user);

		await send(user, "try the refactor");

		await waitFor(() =>
			expect(getDefaultStore().get(toastsAtom).map((toast) => [toast.variant, toast.message])).toEqual([
				["error", "仓库还没有任何提交，开不了独立工作副本"],
			]),
		);
		expect(screen.getByLabelText<HTMLTextAreaElement>("消息").value).toBe("try the refactor");
	});
});
