import { useTranslation } from "@vetta-org/plugin-sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { generatePullRequestDraft } from "../../git/aiPullRequest";
import {
	buildAddressPrCommentsPrompt,
	buildFixPrChecksPrompt,
	sendPromptToProjectAgent,
} from "../../git/prAgentPrompts";
import {
	buildGitHubCompareUrl,
	countCommitsAheadOfBase,
	createPullRequest,
	isBrokenPrCheck,
	loadPrCheckFailureDetails,
	loadPullRequestWorkspace,
	markPullRequestReady,
	mergePullRequest,
	type PrCheckFailureDetails,
	type PrCheckItem,
	type PrReviewCommentItem,
	type PullRequestMergeMethod,
	type PullRequestWorkspaceSnapshot,
} from "../../git/pullRequest";
import { emitRefreshSignal, notifyError, notifyInfo, openExternalUrl } from "../../git/runtime";
import { useGitSettings } from "../useGitSettings";

export interface CheckDetailEntry {
	readonly loading: boolean;
	readonly error: string | null;
	readonly data: PrCheckFailureDetails | null;
}

const MAX_AUTO_DETAIL_CHECKS = 5;

export function usePullRequestModel({
	root,
	cwd,
	reloadToken,
}: {
	readonly root: string;
	readonly cwd: string | null;
	readonly reloadToken: number;
}) {
	const { t } = useTranslation();
	const settings = useGitSettings();
	const [snapshot, setSnapshot] = useState<PullRequestWorkspaceSnapshot | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	// Create-PR draft state
	const [selectedBase, setSelectedBaseState] = useState<string>("");
	const [aheadOfBase, setAheadOfBase] = useState<number>(0);
	const [draftTitle, setDraftTitle] = useState("");
	const [draftBody, setDraftBody] = useState("");
	const [createAsDraft, setCreateAsDraft] = useState(false);
	const [generatingDraft, setGeneratingDraft] = useState(false);
	const [creatingPr, setCreatingPr] = useState(false);
	const draftAbortRef = useRef<AbortController | null>(null);

	// Active-PR checks & comments state
	const [expandedChecks, setExpandedChecks] = useState<ReadonlySet<string>>(new Set());
	const [checkDetails, setCheckDetails] = useState<Readonly<Record<string, CheckDetailEntry>>>({});
	const [fixingCheckKey, setFixingCheckKey] = useState<string | null>(null);
	const [selectedCommentIds, setSelectedCommentIds] = useState<ReadonlySet<string>>(new Set());
	const [sendingCommentKey, setSendingCommentKey] = useState<string | null>(null);
	const [mutatingState, setMutatingState] = useState<"ready" | "merge" | null>(null);

	const loadIdRef = useRef(0);

	const reload = useCallback(
		async (baseOverride?: string): Promise<void> => {
			const id = ++loadIdRef.current;
			setLoading(true);
			setError(null);
			try {
				const next = await loadPullRequestWorkspace(root, baseOverride);
				if (id !== loadIdRef.current) return;
				setSnapshot(next);
				if (next.kind === "no-pr") {
					setSelectedBaseState(next.defaultBase);
					setAheadOfBase(next.aheadOfBase);
				}
			} catch (err) {
				if (id !== loadIdRef.current) return;
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (id === loadIdRef.current) setLoading(false);
			}
		},
		[root],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken is an explicit refresh trigger from GitPanel
	useEffect(() => {
		setExpandedChecks(new Set());
		setCheckDetails({});
		setSelectedCommentIds(new Set());
		void reload();
	}, [reload, reloadToken]);

	const setSelectedBase = useCallback(
		(nextBase: string) => {
			setSelectedBaseState(nextBase);
			if (snapshot?.kind !== "no-pr") return;
			void countCommitsAheadOfBase(root, snapshot.repo.remote, nextBase)
				.then((count) => setAheadOfBase(count))
				.catch(() => {});
		},
		[root, snapshot],
	);

	const generateDraft = useCallback(() => {
		if (snapshot?.kind !== "no-pr" || generatingDraft) return;
		const controller = new AbortController();
		draftAbortRef.current = controller;
		setGeneratingDraft(true);
		const baseBranch = selectedBase || snapshot.defaultBase;
		void generatePullRequestDraft({
			root,
			remote: snapshot.repo.remote,
			baseBranch,
			headBranch: snapshot.branch,
			modelKey: settings.modelKey ?? undefined,
			signal: controller.signal,
			onDelta: (draft) => {
				if (draft.title) setDraftTitle(draft.title);
				setDraftBody(draft.body);
			},
		})
			.then((draft) => {
				if (draft.title) setDraftTitle(draft.title);
				setDraftBody(draft.body);
			})
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				const msg = err instanceof Error ? err.message : String(err);
				if (msg === "empty-pr-diff") notifyError(t("pr.draftEmptyDiff"));
				else notifyError(t("pr.draftFailed"), err);
			})
			.finally(() => {
				draftAbortRef.current = null;
				setGeneratingDraft(false);
			});
	}, [generatingDraft, root, selectedBase, settings.modelKey, snapshot, t]);

	const stopGeneratingDraft = useCallback(() => {
		draftAbortRef.current?.abort();
	}, []);

	const submitCreatePr = useCallback(async () => {
		if (snapshot?.kind !== "no-pr" || creatingPr || !draftTitle.trim()) return;
		setCreatingPr(true);
		try {
			const base = selectedBase || snapshot.defaultBase;
			await createPullRequest(root, snapshot.repo, {
				title: draftTitle.trim(),
				body: draftBody,
				base,
				headBranch: snapshot.branch,
				draft: createAsDraft,
			});
			setDraftTitle("");
			setDraftBody("");
			emitRefreshSignal();
			await reload();
		} catch (err) {
			notifyError(t("pr.createFailed"), err);
		} finally {
			setCreatingPr(false);
		}
	}, [createAsDraft, creatingPr, draftBody, draftTitle, reload, root, selectedBase, snapshot, t]);

	const openCompareInBrowser = useCallback(() => {
		if (snapshot?.kind !== "no-pr") return;
		const base = selectedBase || snapshot.defaultBase;
		const url = buildGitHubCompareUrl(snapshot.repo, base, snapshot.branch, draftTitle, draftBody);
		void openExternalUrl(url).catch((err: unknown) => notifyError(t("pr.openExternalFailed"), err));
	}, [draftBody, draftTitle, selectedBase, snapshot, t]);

	const ensureCheckDetail = useCallback(
		async (check: PrCheckItem): Promise<PrCheckFailureDetails | null> => {
			if (snapshot?.kind !== "pr") return null;
			const existing = checkDetails[check.key];
			if (existing?.data) return existing.data;
			setCheckDetails((prev) => ({
				...prev,
				[check.key]: { loading: true, error: null, data: prev[check.key]?.data ?? null },
			}));
			try {
				const data = await loadPrCheckFailureDetails(root, snapshot.repo, check, snapshot.ghAvailable);
				setCheckDetails((prev) => ({
					...prev,
					[check.key]: { loading: false, error: null, data },
				}));
				return data;
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				setCheckDetails((prev) => ({
					...prev,
					[check.key]: { loading: false, error: message, data: null },
				}));
				return null;
			}
		},
		[checkDetails, root, snapshot],
	);

	const toggleCheckExpanded = useCallback(
		(check: PrCheckItem) => {
			setExpandedChecks((prev) => {
				const next = new Set(prev);
				if (next.has(check.key)) {
					next.delete(check.key);
				} else {
					next.add(check.key);
					void ensureCheckDetail(check);
				}
				return next;
			});
		},
		[ensureCheckDetail],
	);

	const fixBrokenChecks = useCallback(
		async (singleCheck?: PrCheckItem) => {
			if (snapshot?.kind !== "pr" || fixingCheckKey !== null) return;
			const targets = singleCheck ? [singleCheck] : snapshot.checks.filter(isBrokenPrCheck);
			if (targets.length === 0) return;

			const key = singleCheck ? singleCheck.key : "__all__";
			setFixingCheckKey(key);
			try {
				const detailsByKey: Record<string, PrCheckFailureDetails> = {};
				await Promise.all(
					targets.slice(0, MAX_AUTO_DETAIL_CHECKS).map(async (check) => {
						const detail = await ensureCheckDetail(check);
						if (detail) detailsByKey[check.key] = detail;
					}),
				);
				const prompt = buildFixPrChecksPrompt({
					pr: snapshot.pr,
					checks: targets,
					detailsByKey,
				});
				const status = await sendPromptToProjectAgent(cwd ?? root, prompt);
				notifyInfo(t(status === "queued" ? "pr.sentQueued" : "pr.sentToAgent"));
			} catch (err) {
				notifyError(t("pr.sendToAgentFailed"), err);
			} finally {
				setFixingCheckKey(null);
			}
		},
		[cwd, ensureCheckDetail, fixingCheckKey, root, snapshot, t],
	);

	const toggleCommentSelected = useCallback((id: string) => {
		setSelectedCommentIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}, []);

	const sendCommentsToAgent = useCallback(
		async (comments: readonly PrReviewCommentItem[], key: string) => {
			if (snapshot?.kind !== "pr" || sendingCommentKey !== null || comments.length === 0) return;
			const prompt = buildAddressPrCommentsPrompt({
				pr: snapshot.pr,
				comments,
			});
			if (!prompt) return;
			setSendingCommentKey(key);
			try {
				const status = await sendPromptToProjectAgent(cwd ?? root, prompt);
				if (key === "__batch__") setSelectedCommentIds(new Set());
				notifyInfo(t(status === "queued" ? "pr.sentQueued" : "pr.sentToAgent"));
			} catch (err) {
				notifyError(t("pr.sendToAgentFailed"), err);
			} finally {
				setSendingCommentKey(null);
			}
		},
		[cwd, root, sendingCommentKey, snapshot, t],
	);

	const markReady = useCallback(async () => {
		if (snapshot?.kind !== "pr" || mutatingState !== null) return;
		setMutatingState("ready");
		try {
			await markPullRequestReady(root, snapshot.repo, snapshot.pr.number);
			await reload();
		} catch (err) {
			notifyError(t("pr.readyFailed"), err);
		} finally {
			setMutatingState(null);
		}
	}, [mutatingState, reload, root, snapshot, t]);

	const mergePr = useCallback(
		async (method: PullRequestMergeMethod) => {
			if (snapshot?.kind !== "pr" || mutatingState !== null) return;
			setMutatingState("merge");
			try {
				await mergePullRequest(root, snapshot.repo, snapshot.pr.number, method);
				emitRefreshSignal();
				await reload();
			} catch (err) {
				notifyError(t("pr.mergeFailed"), err);
			} finally {
				setMutatingState(null);
			}
		},
		[mutatingState, reload, root, snapshot, t],
	);

	const openUrl = useCallback(
		(url: string) => {
			void openExternalUrl(url).catch((err: unknown) => notifyError(t("pr.openExternalFailed"), err));
		},
		[t],
	);

	const brokenChecks = useMemo(
		() => (snapshot?.kind === "pr" ? snapshot.checks.filter(isBrokenPrCheck) : []),
		[snapshot],
	);

	return {
		snapshot,
		loading,
		error,
		reload,
		openUrl,
		// Create PR
		selectedBase,
		setSelectedBase,
		aheadOfBase,
		draftTitle,
		setDraftTitle,
		draftBody,
		setDraftBody,
		createAsDraft,
		setCreateAsDraft,
		generatingDraft,
		generateDraft,
		stopGeneratingDraft,
		creatingPr,
		submitCreatePr,
		openCompareInBrowser,
		// Active PR
		brokenChecks,
		expandedChecks,
		checkDetails,
		toggleCheckExpanded,
		ensureCheckDetail,
		fixingCheckKey,
		fixBrokenChecks,
		selectedCommentIds,
		toggleCommentSelected,
		sendingCommentKey,
		sendCommentsToAgent,
		mutatingState,
		markReady,
		mergePr,
	};
}
