import { describe, expect, it } from "vitest";
import { parseExternalWorkingCopyDetails } from "./external-working-copy-details";

describe("parseExternalWorkingCopyDetails", () => {
	it("reads the call of a delegation that ran in a working copy", () => {
		expect(
			parseExternalWorkingCopyDetails({
				externalDelegation: {
					invocationId: "inv-1",
					agentId: "codex",
					outcome: "turn-finished",
					workingCopyId: "external-inv-1",
				},
			}),
		).toEqual({ invocationId: "inv-1", agentId: "codex" });
	});

	it("yields nothing for a delegation that ran in the project, or a malformed one", () => {
		expect(
			parseExternalWorkingCopyDetails({
				externalDelegation: { invocationId: "inv-1", agentId: "codex", outcome: "turn-finished" },
			}),
		).toBeUndefined();
		expect(
			parseExternalWorkingCopyDetails({ externalDelegation: { agentId: "codex", workingCopyId: "external-inv-1" } }),
		).toBeUndefined();
		expect(parseExternalWorkingCopyDetails({ diff: "@@" })).toBeUndefined();
	});
});
