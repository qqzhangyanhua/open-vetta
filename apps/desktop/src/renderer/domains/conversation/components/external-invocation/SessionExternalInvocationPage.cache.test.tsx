// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { activeInputDraftKeyAtom } from "@shared/store/atoms";
import { clearExternalHistoryResumes } from "@shared/store/external-history-resume";
import { clearExternalRecipients } from "@shared/store/external-recipient";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore } from "jotai";
import { useState } from "react";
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

describe("SessionExternalInvocationPage agent list cache", () => {
	it("reuses detected agents across remounts for the same client without re-fetching", async () => {
		const user = userEvent.setup();
		let listCalls = 0;
		const client: ExternalInvocationClient = {
			listAgents: async () => {
				listCalls += 1;
				return [{ id: "grok", label: "Grok" }];
			},
			start: async () => ({ invocationId: "inv-1" }),
			subscribe: () => () => undefined,
		};

		const first = render(<Harness client={client} />);
		await user.click(screen.getByLabelText("发给"));
		await user.click(await screen.findByRole("menuitem", { name: "Grok" }));
		expect(listCalls).toBe(1);
		first.unmount();

		render(<Harness client={client} />);
		await user.click(screen.getByLabelText("发给"));
		// 缓存同步命中：二次挂载打开下拉时直接可见，不再重复发 IPC。
		expect(screen.getByRole("menuitem", { name: "Grok" })).toBeTruthy();
		expect(listCalls).toBe(1);
	});
});
