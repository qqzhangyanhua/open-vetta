import type { HistoryEntry } from "@vetta/runtime-core";
import { describe, expect, it } from "vitest";
import { extractToolUiDetails, fullHistoryToChat } from "./chat-service";

function invocation(invocationId: string, workingCopyId?: string): HistoryEntry {
	return {
		type: "external_invocation",
		invocationId,
		agentId: "claude-code",
		prompt: "try it",
		status: "completed",
		exitCode: 0,
		failureReason: null,
		discardedBytes: 0,
		timestamp: "2026-09-24T06:00:00.000Z",
		...(workingCopyId ? { workingCopyId } : {}),
	};
}

describe("an external call in the conversation history", () => {
	it("keeps the working copy it ran in, and adds none to a call that ran in the project", () => {
		const events = fullHistoryToChat([invocation("inv-1", "external-inv-1"), invocation("inv-2")]).map((item) =>
			item.kind === "event" ? item.event : null,
		);

		expect(events[0]).toMatchObject({
			kind: "external_invocation",
			invocationId: "inv-1",
			workingCopyId: "external-inv-1",
		});
		expect(events[1]).toMatchObject({ kind: "external_invocation", invocationId: "inv-2" });
		expect(events[1]).not.toHaveProperty("workingCopyId");
	});
});

describe("a delegation's tool result", () => {
	it("tells the tool card which call ran in a working copy", () => {
		const delegated = { invocationId: "inv-3", agentId: "codex", outcome: "turn-finished" };

		expect(
			extractToolUiDetails(
				{ content: [{ type: "text", text: "Codex finished its turn." }] },
				{ externalDelegation: { ...delegated, workingCopyId: "external-inv-3" } },
			),
		).toEqual({ externalWorkingCopy: { invocationId: "inv-3", agentId: "codex" } });
		expect(extractToolUiDetails(undefined, { externalDelegation: delegated })).toBeUndefined();
	});
});
