// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalInvocationTranscript } from "../../../../../shared/external-invocation-transcript";
import {
	type ExternalInvocationTranscriptClient,
	useExternalInvocationTranscript,
} from "./external-invocation-transcript";

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

function answering(answers: ExternalInvocationTranscript[]): {
	readonly client: ExternalInvocationTranscriptClient;
	readonly asked: string[];
} {
	const asked: string[] = [];
	return {
		asked,
		client: {
			transcript: async (sessionId, invocationId) => {
				asked.push(`${sessionId}/${invocationId}`);
				return answers.shift() ?? { state: "unavailable" };
			},
		},
	};
}

describe("useExternalInvocationTranscript", () => {
	it("keeps looking while the agent has not written its session, then follows the one it finds", async () => {
		const { client, asked } = answering([{ state: "waiting" }, { state: "found", path: "/sessions/called.jsonl" }]);
		const { result } = renderHook(() => useExternalInvocationTranscript(client, "session-1", "inv-1"));
		expect(result.current).toEqual({ state: "loading" });
		await act(async () => {});
		expect(result.current).toEqual({ state: "waiting" });

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2_000);
		});
		expect(result.current).toEqual({ state: "found", path: "/sessions/called.jsonl" });
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});
		expect(asked).toEqual(["session-1/inv-1", "session-1/inv-1"]);
	});

	it("stops looking once the view closes", async () => {
		const { client, asked } = answering([{ state: "waiting" }, { state: "waiting" }]);
		const { unmount } = renderHook(() => useExternalInvocationTranscript(client, "session-1", "inv-1"));
		await act(async () => {});
		unmount();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});
		expect(asked).toEqual(["session-1/inv-1"]);
	});

	it("reports a lookup the main process refused", async () => {
		const client: ExternalInvocationTranscriptClient = {
			transcript: async () => {
				throw new Error("Error invoking remote method 'external-invocation:transcript': Error: unknown invocation");
			},
		};
		const { result } = renderHook(() => useExternalInvocationTranscript(client, "session-1", "inv-1"));
		await act(async () => {});
		expect(result.current).toEqual({ state: "failed", message: "unknown invocation" });
	});
});
