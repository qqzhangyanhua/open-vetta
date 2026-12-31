import type { DesktopExternalInvocationsApi } from "@preload/api";
import { ipcErrorReason } from "@shared/lib/ipc-error";
import { useEffect, useState } from "react";
import type { ExternalInvocationTranscript } from "../../../../../shared/external-invocation-transcript";

/** 对方还没写出会话时，隔多久再找一次。 */
const WAITING_RETRY_MS = 2_000;

export type ExternalInvocationTranscriptClient = Pick<DesktopExternalInvocationsApi, "transcript">;

export type ExternalInvocationTranscriptLookup =
	| { readonly state: "loading" }
	| { readonly state: "failed"; readonly message: string }
	| ExternalInvocationTranscript;

/**
 * 找这次调用对方自己的会话文件（ADR-0201）。还没写出来就隔一会儿再找，
 * 直到找到，或者主进程判定读不到（调用跑完了还没有）。换了调用时由调用方换 key 重新挂载。
 */
export function useExternalInvocationTranscript(
	client: ExternalInvocationTranscriptClient,
	sessionId: string,
	invocationId: string,
): ExternalInvocationTranscriptLookup {
	const [lookup, setLookup] = useState<ExternalInvocationTranscriptLookup>({ state: "loading" });
	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const find = (): void => {
			client.transcript(sessionId, invocationId).then(
				(next) => {
					if (cancelled) return;
					setLookup(next);
					if (next.state === "waiting") timer = setTimeout(find, WAITING_RETRY_MS);
				},
				(error: unknown) => {
					if (!cancelled) setLookup({ state: "failed", message: ipcErrorReason(error) });
				},
			);
		};
		find();
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [client, invocationId, sessionId]);
	return lookup;
}
