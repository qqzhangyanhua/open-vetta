import type { DesktopExternalInvocationsApi } from "@preload/api";
import { ipcErrorReason } from "@shared/lib/ipc-error";
import { useCallback, useEffect, useState } from "react";
import type {
	ExternalWorkingCopyLandResult,
	ExternalWorkingCopyReview,
} from "../../../../../shared/external-working-copy";

export type ExternalWorkingCopyClient = Pick<
	DesktopExternalInvocationsApi,
	"reviewWorkingCopy" | "landWorkingCopy" | "discardWorkingCopy" | "restoreWorkingCopy"
>;

export type ExternalWorkingCopyReviewState =
	| { readonly state: "loading" }
	| { readonly state: "failed"; readonly message: string }
	| ExternalWorkingCopyReview;

/** 上一次合入或丢弃的结果；丢弃成功不另外提示，审阅区会变成「已丢弃」。 */
export type ExternalWorkingCopyOutcome =
	| ExternalWorkingCopyLandResult
	| { readonly status: "failed"; readonly message: string };

/** 带副本的调用（ADR-0200）：读副本里的改动，`refreshKey` 一变（调用或代理的状态变了）就重读。 */
export function useExternalWorkingCopyReview(
	client: ExternalWorkingCopyClient,
	invocationId: string,
	refreshKey: string,
) {
	const [review, setReview] = useState<ExternalWorkingCopyReviewState>({ state: "loading" });
	const [outcome, setOutcome] = useState<ExternalWorkingCopyOutcome | null>(null);
	const [busy, setBusy] = useState(false);
	const [reloads, setReloads] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 状态一变或手动刷新就重读副本里的改动。
	useEffect(() => {
		let cancelled = false;
		client.reviewWorkingCopy(invocationId).then(
			(next) => {
				if (!cancelled) setReview(next);
			},
			(error: unknown) => {
				if (!cancelled) setReview({ state: "failed", message: ipcErrorReason(error) });
			},
		);
		return () => {
			cancelled = true;
		};
	}, [client, invocationId, refreshKey, reloads]);
	const reload = useCallback(() => setReloads((count) => count + 1), []);
	const act = async (action: () => Promise<ExternalWorkingCopyOutcome | null>): Promise<void> => {
		setBusy(true);
		try {
			setOutcome(await action());
		} catch (error) {
			setOutcome({ status: "failed", message: ipcErrorReason(error) });
		} finally {
			setBusy(false);
			reload();
		}
	};
	return {
		review,
		outcome,
		busy,
		reload,
		land: () => act(() => client.landWorkingCopy(invocationId)),
		discard: () =>
			act(async () => {
				await client.discardWorkingCopy(invocationId);
				return null;
			}),
		restore: () =>
			act(async () => {
				await client.restoreWorkingCopy(invocationId);
				return null;
			}),
	};
}
