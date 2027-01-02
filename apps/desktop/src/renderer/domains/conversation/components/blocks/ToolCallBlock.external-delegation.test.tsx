// @vitest-environment jsdom
import { i18n, initI18n } from "@shared/i18n";
import type { ToolCallBlock } from "@shared/store/atoms";
import { cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTERNAL_DELEGATION_TOOL_NAME } from "@/shared/external-delegation";
import type { ExternalWorkingCopyClient } from "../external-invocation/working-copy-review";
import { EmbeddedToolCallBlockView } from "./ToolCallBlock";

beforeEach(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function delegation(uiDetails?: ToolCallBlock["uiDetails"]): ToolCallBlock {
	return {
		type: "tool_call",
		toolCallId: "call-1",
		toolName: EXTERNAL_DELEGATION_TOOL_NAME,
		args: { agent: "codex", task: "Add a test for the date parser" },
		status: "success",
		result: "Codex finished its turn.",
		...(uiDetails ? { uiDetails } : {}),
	};
}

function stubWorkingCopies(): string[] {
	const reviewed: string[] = [];
	const copies: ExternalWorkingCopyClient = {
		reviewWorkingCopy: async (invocationId) => {
			reviewed.push(invocationId);
			return {
				state: "open",
				files: [{ path: "src/date.test.ts", change: "added", diff: "+1 it()", omitted: null }],
			};
		},
		landWorkingCopy: async () => ({ status: "landed", files: [] }),
		discardWorkingCopy: async () => undefined,
		restoreWorkingCopy: async () => undefined,
	};
	vi.stubGlobal("vetta", { externalInvocations: copies });
	return reviewed;
}

function Wrapper({ children }: { children: ReactNode }) {
	return <Provider store={createStore()}>{children}</Provider>;
}

describe("a delegation's tool card", () => {
	it("reviews the working copy only when the delegation ran in one, and not on an exported page", async () => {
		const reviewed = stubWorkingCopies();
		const isolated = delegation({ externalWorkingCopy: { invocationId: "inv-1", agentId: "codex" } });
		const { rerender } = render(<EmbeddedToolCallBlockView block={delegation()} />, { wrapper: Wrapper });
		expect(screen.getByText("Codex finished its turn.")).toBeTruthy();
		expect(screen.queryByRole("region", { name: "工作副本" })).toBeNull();

		rerender(<EmbeddedToolCallBlockView block={isolated} exportMode />);
		expect(screen.queryByRole("region", { name: "工作副本" })).toBeNull();

		rerender(<EmbeddedToolCallBlockView block={isolated} />);
		expect(await screen.findByText("副本里改了 1 个文件")).toBeTruthy();
		expect(screen.getByRole("button", { name: "合入项目" })).toBeTruthy();
		expect(reviewed).toEqual(["inv-1"]);
	});
});
