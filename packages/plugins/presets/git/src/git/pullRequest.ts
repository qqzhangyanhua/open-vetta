import { currentBranch, enqueueWrite, getGitCommand, peekNetworkApi } from "./pullRequestDeps";

export interface GitHubRepoIdentity {
	/** Target remote for PRs (`upstream` in forks, otherwise `origin`). */
	readonly remote: string;
	readonly owner: string;
	readonly repo: string;
	/** Remote where the user pushes feature branches (`origin` when present, else `remote`). */
	readonly pushRemote: string;
	readonly pushOwner: string;
}

export type PullRequestState = "open" | "draft" | "merged" | "closed";
export type PullRequestMergeMethod = "squash" | "merge" | "rebase";
export type PrCheckBucket = "fail" | "pending" | "pass";

export interface PullRequestInfo {
	readonly number: number;
	readonly title: string;
	readonly body: string;
	readonly state: PullRequestState;
	readonly isDraft: boolean;
	readonly url: string;
	readonly author: string;
	readonly headRefName: string;
	readonly headSha: string;
	readonly baseRefName: string;
	readonly additions: number;
	readonly deletions: number;
	readonly changedFiles: number;
	readonly mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
	readonly reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
	readonly updatedAt: string;
}

export interface PrCheckItem {
	readonly key: string;
	readonly name: string;
	readonly status: string;
	readonly conclusion: string | null;
	readonly bucket: PrCheckBucket;
	readonly url: string | null;
	readonly checkRunId: number | null;
	readonly workflowRunId: number | null;
	readonly workflowJobId: number | null;
	readonly appName: string | null;
	readonly title: string | null;
	readonly summary: string | null;
	readonly text: string | null;
}

export interface PrCheckAnnotation {
	readonly path: string | null;
	readonly startLine: number | null;
	readonly endLine: number | null;
	readonly level: string | null;
	readonly title: string | null;
	readonly message: string;
	readonly rawDetails: string | null;
}

export interface PrCheckFailureDetails {
	readonly title: string | null;
	readonly summary: string | null;
	readonly text: string | null;
	readonly annotations: readonly PrCheckAnnotation[];
	readonly logTail: string | null;
}

export interface PrReviewCommentItem {
	readonly id: string;
	readonly kind: "inline" | "review" | "issue";
	readonly author: string;
	readonly body: string;
	readonly createdAt: string;
	readonly url: string | null;
	readonly path: string | null;
	readonly line: number | null;
	readonly diffHunk: string | null;
	readonly reviewState: "CHANGES_REQUESTED" | "APPROVED" | "COMMENTED" | null;
	readonly replyCount: number;
}

export type PullRequestWorkspaceSnapshot =
	| { readonly kind: "detached" }
	| { readonly kind: "no-github" }
	| {
			readonly kind: "no-pr";
			readonly repo: GitHubRepoIdentity;
			readonly branch: string;
			readonly defaultBase: string;
			readonly baseBranches: readonly string[];
			readonly ghAvailable: boolean;
			readonly isOnDefaultBase: boolean;
			readonly aheadOfBase: number;
	  }
	| {
			readonly kind: "pr";
			readonly repo: GitHubRepoIdentity;
			readonly branch: string;
			readonly ghAvailable: boolean;
			readonly pr: PullRequestInfo;
			readonly checks: readonly PrCheckItem[];
			readonly comments: readonly PrReviewCommentItem[];
	  };

const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
const LOG_TAIL_MAX_LINES = 120;
const LOG_TAIL_MAX_CHARS = 16_000;
const COMPARE_URL_BODY_BUDGET = 5_000;

function asRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function asString(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Parse `owner/repo` from a github.com remote URL (HTTPS, SSH, or SCP style). */
export function parseGitHubRemoteUrl(url: string): { owner: string; repo: string } | null {
	const match =
		/^(?:https?:\/\/(?:[^@/]+@)?(?:www\.)?github\.com\/|(?:ssh:\/\/)?git@(?:www\.)?github\.com[:/]|git:\/\/(?:www\.)?github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
			url.trim(),
		);
	if (!match?.[1] || !match[2]) return null;
	return { owner: match[1], repo: match[2] };
}

/**
 * Resolve target PR repository (`upstream` preferred over `origin`) and push repository
 * (`origin` preferred) from `git config --get-regexp ^remote\..*\.url$`.
 */
export function parseGitHubRepoIdentity(remoteConfigOutput: string): GitHubRepoIdentity | null {
	const remotes = new Map<string, { owner: string; repo: string }>();
	for (const rawLine of remoteConfigOutput.split(/\r?\n/)) {
		const match = /^remote\.(.+)\.url\s+(\S+)\s*$/.exec(rawLine.trim());
		if (!match?.[1] || !match[2]) continue;
		const parsed = parseGitHubRemoteUrl(match[2]);
		if (parsed && !remotes.has(match[1])) {
			remotes.set(match[1], parsed);
		}
	}
	let targetRemote: string | null = null;
	for (const candidate of ["upstream", "origin", ...remotes.keys()]) {
		if (remotes.has(candidate)) {
			targetRemote = candidate;
			break;
		}
	}
	if (!targetRemote) return null;
	const target = remotes.get(targetRemote)!;
	const pushRemote = remotes.has("origin") ? "origin" : targetRemote;
	const push = remotes.get(pushRemote) ?? target;
	return {
		remote: targetRemote,
		owner: target.owner,
		repo: target.repo,
		pushRemote,
		pushOwner: push.owner,
	};
}

export function classifyCheckBucket(statusRaw: string | null, conclusionRaw: string | null): PrCheckBucket {
	const status = (statusRaw ?? "").toLowerCase();
	const conclusion = (conclusionRaw ?? "").toLowerCase();
	if (status && status !== "completed") {
		if (status === "failure" || status === "error") return "fail";
		if (status === "success") return "pass";
		return "pending";
	}
	if (
		conclusion === "failure" ||
		conclusion === "timed_out" ||
		conclusion === "cancelled" ||
		conclusion === "action_required" ||
		conclusion === "startup_failure" ||
		conclusion === "stale" ||
		conclusion === "error"
	) {
		return "fail";
	}
	if (conclusion === "success" || conclusion === "neutral" || conclusion === "skipped") {
		return "pass";
	}
	return "pending";
}

export function isBrokenPrCheck(check: Pick<PrCheckItem, "bucket">): boolean {
	return check.bucket === "fail";
}

function parseWorkflowIdsFromUrl(url: string | null): { workflowRunId: number | null; workflowJobId: number | null } {
	if (!url) return { workflowRunId: null, workflowJobId: null };
	const match = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(url);
	return {
		workflowRunId: match?.[1] ? Number(match[1]) : null,
		workflowJobId: match?.[2] ? Number(match[2]) : null,
	};
}

export function parseCheckRunsPayload(checkRunsBody: unknown, combinedStatusBody?: unknown): PrCheckItem[] {
	const byKey = new Map<string, PrCheckItem>();
	const runsRecord = asRecord(checkRunsBody);
	const checkRuns = Array.isArray(runsRecord?.check_runs) ? runsRecord.check_runs : [];
	for (const raw of checkRuns) {
		const item = asRecord(raw);
		if (!item) continue;
		const name = asString(item.name);
		if (!name) continue;
		const id = asNumber(item.id);
		const status = asString(item.status) ?? "queued";
		const conclusion = asString(item.conclusion);
		const url = asString(item.details_url) ?? asString(item.html_url);
		const output = asRecord(item.output);
		const app = asRecord(item.app);
		const { workflowRunId, workflowJobId } = parseWorkflowIdsFromUrl(url);
		const key = id !== null ? `check-run:${id}` : `check:${name}`;
		byKey.set(key, {
			key,
			name,
			status,
			conclusion,
			bucket: classifyCheckBucket(status, conclusion),
			url,
			checkRunId: id,
			workflowRunId,
			workflowJobId,
			appName: asString(app?.name),
			title: asString(output?.title),
			summary: asString(output?.summary),
			text: asString(output?.text),
		});
	}

	const statusRecord = asRecord(combinedStatusBody);
	const statuses = Array.isArray(statusRecord?.statuses) ? statusRecord.statuses : [];
	for (const raw of statuses) {
		const item = asRecord(raw);
		if (!item) continue;
		const context = asString(item.context);
		if (!context) continue;
		const state = (asString(item.state) ?? "pending").toLowerCase();
		const key = `status:${context}`;
		if (byKey.has(key)) continue;
		const bucket: PrCheckBucket =
			state === "failure" || state === "error" ? "fail" : state === "success" ? "pass" : "pending";
		byKey.set(key, {
			key,
			name: context,
			status: state === "pending" ? "in_progress" : "completed",
			conclusion: state === "pending" ? null : state,
			bucket,
			url: asString(item.target_url),
			checkRunId: null,
			workflowRunId: null,
			workflowJobId: null,
			appName: null,
			title: asString(item.description),
			summary: null,
			text: null,
		});
	}

	const order: Record<PrCheckBucket, number> = { fail: 0, pending: 1, pass: 2 };
	return [...byKey.values()].sort((a, b) => order[a.bucket] - order[b.bucket] || a.name.localeCompare(b.name));
}

export function parsePullRequestRestPayload(raw: unknown): PullRequestInfo | null {
	const item = asRecord(raw);
	if (!item) return null;
	const number = asNumber(item.number);
	const title = typeof item.title === "string" ? item.title : null;
	const url = asString(item.html_url);
	const head = asRecord(item.head);
	const base = asRecord(item.base);
	const headRefName = asString(head?.ref);
	const headSha = asString(head?.sha);
	const baseRefName = asString(base?.ref);
	if (number === null || title === null || !url || !headRefName || !headSha || !baseRefName) return null;

	const isDraft = item.draft === true;
	const merged = item.merged === true || typeof item.merged_at === "string";
	const rawState = (asString(item.state) ?? "open").toLowerCase();
	const state: PullRequestState = merged ? "merged" : rawState === "closed" ? "closed" : isDraft ? "draft" : "open";
	const mergeableBool = typeof item.mergeable === "boolean" ? item.mergeable : null;
	const mergeable: PullRequestInfo["mergeable"] =
		mergeableBool === true ? "MERGEABLE" : mergeableBool === false ? "CONFLICTING" : "UNKNOWN";
	const user = asRecord(item.user);

	return {
		number,
		title,
		body: typeof item.body === "string" ? item.body : "",
		state,
		isDraft,
		url,
		author: asString(user?.login) ?? "unknown",
		headRefName,
		headSha,
		baseRefName,
		additions: asNumber(item.additions) ?? 0,
		deletions: asNumber(item.deletions) ?? 0,
		changedFiles: asNumber(item.changed_files) ?? 0,
		mergeable,
		reviewDecision: null,
		updatedAt: asString(item.updated_at) ?? "",
	};
}

export function parsePrCommentsAndReviews(input: {
	reviewComments: unknown;
	reviews: unknown;
	issueComments: unknown;
	prAuthor?: string;
}): PrReviewCommentItem[] {
	const items: PrReviewCommentItem[] = [];

	// 1. Inline code review comments (group replies under their root comment).
	const rawInline = Array.isArray(input.reviewComments) ? input.reviewComments : [];
	const rootInline = new Map<
		number,
		{
			id: number;
			author: string;
			body: string;
			createdAt: string;
			url: string | null;
			path: string | null;
			line: number | null;
			diffHunk: string | null;
			replies: Array<{ author: string; body: string }>;
		}
	>();
	const pendingReplies: Array<{ parentId: number; author: string; body: string }> = [];

	for (const entry of rawInline) {
		const rec = asRecord(entry);
		if (!rec) continue;
		const id = asNumber(rec.id);
		const body = typeof rec.body === "string" ? rec.body.trim() : "";
		if (id === null || !body) continue;
		const user = asRecord(rec.user);
		const author = asString(user?.login) ?? "reviewer";
		const parentId = asNumber(rec.in_reply_to_id);
		if (parentId !== null) {
			pendingReplies.push({ parentId, author, body });
			continue;
		}
		rootInline.set(id, {
			id,
			author,
			body,
			createdAt: asString(rec.created_at) ?? "",
			url: asString(rec.html_url),
			path: asString(rec.path),
			line: asNumber(rec.line) ?? asNumber(rec.original_line) ?? asNumber(rec.start_line),
			diffHunk: asString(rec.diff_hunk),
			replies: [],
		});
	}

	for (const reply of pendingReplies) {
		const target = rootInline.get(reply.parentId);
		if (target) target.replies.push({ author: reply.author, body: reply.body });
	}

	for (const thread of rootInline.values()) {
		const combinedBody =
			thread.replies.length === 0
				? thread.body
				: [thread.body, ...thread.replies.map((r) => `> @${r.author}: ${r.body.replace(/\n/g, "\n> ")}`)].join(
						"\n\n",
					);
		items.push({
			id: `inline:${thread.id}`,
			kind: "inline",
			author: thread.author,
			body: combinedBody,
			createdAt: thread.createdAt,
			url: thread.url,
			path: thread.path,
			line: thread.line,
			diffHunk: thread.diffHunk,
			reviewState: null,
			replyCount: thread.replies.length,
		});
	}

	// 2. Top-level PR reviews with body text or CHANGES_REQUESTED.
	const rawReviews = Array.isArray(input.reviews) ? input.reviews : [];
	for (const entry of rawReviews) {
		const rec = asRecord(entry);
		if (!rec) continue;
		const id = asNumber(rec.id);
		if (id === null) continue;
		const rawState = (asString(rec.state) ?? "").toUpperCase();
		const reviewState: PrReviewCommentItem["reviewState"] =
			rawState === "CHANGES_REQUESTED" || rawState === "APPROVED" || rawState === "COMMENTED"
				? rawState
				: null;
		if (!reviewState) continue;
		const body = typeof rec.body === "string" ? rec.body.trim() : "";
		if (!body && reviewState !== "CHANGES_REQUESTED") continue;
		const user = asRecord(rec.user);
		items.push({
			id: `review:${id}`,
			kind: "review",
			author: asString(user?.login) ?? "reviewer",
			body,
			createdAt: asString(rec.submitted_at) ?? "",
			url: asString(rec.html_url),
			path: null,
			line: null,
			diffHunk: null,
			reviewState,
			replyCount: 0,
		});
	}

	// 3. Top-level PR conversation comments.
	const rawIssueComments = Array.isArray(input.issueComments) ? input.issueComments : [];
	for (const entry of rawIssueComments) {
		const rec = asRecord(entry);
		if (!rec) continue;
		const id = asNumber(rec.id);
		const body = typeof rec.body === "string" ? rec.body.trim() : "";
		if (id === null || !body) continue;
		const user = asRecord(rec.user);
		items.push({
			id: `issue:${id}`,
			kind: "issue",
			author: asString(user?.login) ?? "commenter",
			body,
			createdAt: asString(rec.created_at) ?? "",
			url: asString(rec.html_url),
			path: null,
			line: null,
			diffHunk: null,
			reviewState: null,
			replyCount: 0,
		});
	}

	return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function truncateCiLogTail(rawLog: string): string {
	const normalized = rawLog.replace(/\r\n/g, "\n").trim();
	if (!normalized) return "";
	const tailChars = normalized.length > LOG_TAIL_MAX_CHARS ? normalized.slice(-LOG_TAIL_MAX_CHARS) : normalized;
	const lines = tailChars.split("\n");
	return lines.length > LOG_TAIL_MAX_LINES ? lines.slice(-LOG_TAIL_MAX_LINES).join("\n") : tailChars;
}

type ApiFetchResult = { ok: true; data: unknown; viaGh: boolean } | { ok: false; viaGh: boolean };

async function runGhJson(root: string, apiPath: string): Promise<{ status: "ok"; data: unknown } | { status: "unavailable" } | { status: "error" }> {
	try {
		const res = await getGitCommand().run("gh", ["api", apiPath], {
			cwd: root,
			timeoutMs: 20_000,
			env: GH_ENV,
		});
		if (res.exitCode === 0) {
			try {
				return { status: "ok", data: JSON.parse(res.stdout) };
			} catch {
				return { status: "error" };
			}
		}
		const combined = `${res.stdout}\n${res.stderr}`;
		if (/auth login|not logged|Bad credentials|Requires authentication|ENOENT|not found/i.test(combined)) {
			return { status: "unavailable" };
		}
		return { status: "error" };
	} catch {
		return { status: "unavailable" };
	}
}

async function fetchGitHubApi(root: string, apiPath: string, preferGh = true): Promise<ApiFetchResult> {
	let ghTriedAndAvailable = false;
	if (preferGh) {
		const viaGh = await runGhJson(root, apiPath);
		if (viaGh.status === "ok") return { ok: true, data: viaGh.data, viaGh: true };
		if (viaGh.status === "error") {
			// `gh` is installed & authenticated, and returned a real API error (e.g. 404).
			ghTriedAndAvailable = true;
			return { ok: false, viaGh: true };
		}
	}
	const network = peekNetworkApi();
	if (!network) return { ok: false, viaGh: ghTriedAndAvailable };
	try {
		const res = await network.request<unknown>({
			url: `https://api.github.com/${apiPath.replace(/^\/+/, "")}`,
			method: "GET",
			headers: { Accept: "application/vnd.github+json" },
			timeoutMs: 15_000,
		});
		if (!res.ok) return { ok: false, viaGh: ghTriedAndAvailable };
		return { ok: true, data: res.body, viaGh: ghTriedAndAvailable };
	} catch {
		return { ok: false, viaGh: ghTriedAndAvailable };
	}
}

async function probeGhAuthenticated(root: string): Promise<boolean> {
	try {
		const res = await getGitCommand().run("gh", ["auth", "status"], {
			cwd: root,
			timeoutMs: 8_000,
			env: GH_ENV,
		});
		return res.exitCode === 0;
	} catch {
		return false;
	}
}

async function resolveGitHubRepo(root: string): Promise<GitHubRepoIdentity | null> {
	const res = await getGitCommand().run("git", ["config", "--get-regexp", "^remote\\..*\\.url$"], { cwd: root });
	if (res.exitCode !== 0) return null;
	return parseGitHubRepoIdentity(res.stdout);
}

async function resolveLocalBaseCandidates(root: string, remote: string, fallbackDefault: string): Promise<{ defaultBase: string; baseBranches: string[] }> {
	let defaultBase = fallbackDefault;
	const sym = await getGitCommand().run("git", ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`], {
		cwd: root,
	});
	if (sym.exitCode === 0) {
		const stripped = sym.stdout.trim().replace(new RegExp(`^${remote}/`), "");
		if (stripped) defaultBase = stripped;
	}
	const refs = await getGitCommand().run(
		"git",
		["for-each-ref", "--format=%(refname:short)", `refs/remotes/${remote}`, "refs/heads"],
		{ cwd: root },
	);
	const seen = new Set<string>();
	const ordered: string[] = [];
	const push = (name: string): void => {
		const clean = name.trim();
		if (!clean || clean === "HEAD" || seen.has(clean)) return;
		seen.add(clean);
		ordered.push(clean);
	};
	if (defaultBase) push(defaultBase);
	for (const common of ["main", "dev", "master"]) {
		if (refs.stdout.includes(common)) push(common);
	}
	if (refs.exitCode === 0) {
		for (const raw of refs.stdout.split(/\r?\n/)) {
			const trimmed = raw.trim();
			if (!trimmed) continue;
			const localName = trimmed.startsWith(`${remote}/`) ? trimmed.slice(remote.length + 1) : trimmed;
			push(localName);
		}
	}
	if (ordered.length === 0) push("main");
	return { defaultBase: ordered[0]!, baseBranches: ordered };
}

export async function countCommitsAheadOfBase(root: string, remote: string, baseBranch: string): Promise<number> {
	for (const ref of [`${remote}/${baseBranch}`, baseBranch]) {
		const res = await getGitCommand().run("git", ["rev-list", "--count", `${ref}..HEAD`], { cwd: root });
		if (res.exitCode === 0) {
			const n = Number.parseInt(res.stdout.trim(), 10);
			if (Number.isFinite(n)) return n;
		}
	}
	return 0;
}

async function headShaOf(root: string): Promise<string | null> {
	const res = await getGitCommand().run("git", ["rev-parse", "HEAD"], { cwd: root });
	return res.exitCode === 0 ? res.stdout.trim() || null : null;
}

async function findBranchPullRequest(
	root: string,
	repo: GitHubRepoIdentity,
	branch: string,
): Promise<{ pr: PullRequestInfo | null; ghAvailable: boolean }> {
	const forkPrMatch = /^pr\/(\d+)$/.exec(branch);
	if (forkPrMatch?.[1]) {
		const direct = await fetchGitHubApi(root, `repos/${repo.owner}/${repo.repo}/pulls/${forkPrMatch[1]}`);
		return {
			pr: direct.ok ? parsePullRequestRestPayload(direct.data) : null,
			ghAvailable: direct.viaGh || (await probeGhAuthenticated(root)),
		};
	}

	const headOwners = repo.pushOwner !== repo.owner ? [repo.pushOwner, repo.owner] : [repo.owner];
	let ghSeen: boolean | null = null;
	const localHead = await headShaOf(root);

	for (const headOwner of headOwners) {
		const headQuery = encodeURIComponent(`${headOwner}:${branch}`);
		const listed = await fetchGitHubApi(
			root,
			`repos/${repo.owner}/${repo.repo}/pulls?head=${headQuery}&state=all&per_page=10`,
		);
		if (ghSeen === null && listed.viaGh) ghSeen = true;
		if (!listed.ok || !Array.isArray(listed.data) || listed.data.length === 0) continue;

		const parsed = listed.data
			.map((item) => parsePullRequestRestPayload(item))
			.filter((item): item is PullRequestInfo => item !== null);
		// Prefer an open/draft PR; only fall back to a merged PR if HEAD still sits on its exact headSha.
		const active = parsed.find((item) => item.state === "open" || item.state === "draft");
		const matched =
			active ?? (localHead ? parsed.find((item) => item.state === "merged" && item.headSha === localHead) : undefined);
		if (!matched) continue;

		// Fetch single-PR detail so `additions`, `deletions`, `changed_files`, and `mergeable` are populated.
		const detail = await fetchGitHubApi(
			root,
			`repos/${repo.owner}/${repo.repo}/pulls/${matched.number}`,
			listed.viaGh,
		);
		return {
			pr: (detail.ok ? parsePullRequestRestPayload(detail.data) : null) ?? matched,
			ghAvailable: ghSeen ?? (await probeGhAuthenticated(root)),
		};
	}

	return {
		pr: null,
		ghAvailable: ghSeen ?? (await probeGhAuthenticated(root)),
	};
}

/** Load the full PR workspace state for `root` on its current branch. */
export async function loadPullRequestWorkspace(
	root: string,
	selectedBase?: string,
): Promise<PullRequestWorkspaceSnapshot> {
	const branch = await currentBranch(root);
	if (!branch) return { kind: "detached" };
	const repo = await resolveGitHubRepo(root);
	if (!repo) return { kind: "no-github" };

	const { pr, ghAvailable } = await findBranchPullRequest(root, repo, branch);
	if (!pr) {
		const repoMeta = await fetchGitHubApi(root, `repos/${repo.owner}/${repo.repo}`, ghAvailable);
		const remoteDefault = (repoMeta.ok ? asString(asRecord(repoMeta.data)?.default_branch) : null) ?? "main";
		const { defaultBase, baseBranches } = await resolveLocalBaseCandidates(root, repo.remote, remoteDefault);
		const effectiveBase = selectedBase && baseBranches.includes(selectedBase) ? selectedBase : defaultBase;
		const isOnDefaultBase = branch === defaultBase && repo.pushOwner === repo.owner;
		const aheadOfBase = isOnDefaultBase ? 0 : await countCommitsAheadOfBase(root, repo.remote, effectiveBase);
		return {
			kind: "no-pr",
			repo,
			branch,
			defaultBase: effectiveBase,
			baseBranches,
			ghAvailable,
			isOnDefaultBase,
			aheadOfBase,
		};
	}

	const [checkRunsRes, combinedStatusRes, reviewCommentsRes, reviewsRes, issueCommentsRes] = await Promise.all([
		fetchGitHubApi(root, `repos/${repo.owner}/${repo.repo}/commits/${pr.headSha}/check-runs?per_page=100`, ghAvailable),
		fetchGitHubApi(root, `repos/${repo.owner}/${repo.repo}/commits/${pr.headSha}/status`, ghAvailable),
		fetchGitHubApi(root, `repos/${repo.owner}/${repo.repo}/pulls/${pr.number}/comments?per_page=100`, ghAvailable),
		fetchGitHubApi(root, `repos/${repo.owner}/${repo.repo}/pulls/${pr.number}/reviews?per_page=50`, ghAvailable),
		fetchGitHubApi(root, `repos/${repo.owner}/${repo.repo}/issues/${pr.number}/comments?per_page=50`, ghAvailable),
	]);

	const checks = parseCheckRunsPayload(
		checkRunsRes.ok ? checkRunsRes.data : null,
		combinedStatusRes.ok ? combinedStatusRes.data : null,
	);
	const comments = parsePrCommentsAndReviews({
		reviewComments: reviewCommentsRes.ok ? reviewCommentsRes.data : [],
		reviews: reviewsRes.ok ? reviewsRes.data : [],
		issueComments: issueCommentsRes.ok ? issueCommentsRes.data : [],
		prAuthor: pr.author,
	});

	const hasChangesRequested = comments.some((c) => c.reviewState === "CHANGES_REQUESTED");
	const hasApproved = !hasChangesRequested && comments.some((c) => c.reviewState === "APPROVED");
	const reviewDecision: PullRequestInfo["reviewDecision"] = hasChangesRequested
		? "CHANGES_REQUESTED"
		: hasApproved
			? "APPROVED"
			: pr.reviewDecision;

	return {
		kind: "pr",
		repo,
		branch,
		ghAvailable,
		pr: { ...pr, reviewDecision },
		checks,
		comments,
	};
}

function parseAnnotationsPayload(raw: unknown): PrCheckAnnotation[] {
	if (!Array.isArray(raw)) return [];
	const out: PrCheckAnnotation[] = [];
	for (const entry of raw) {
		const rec = asRecord(entry);
		if (!rec) continue;
		const message = asString(rec.message);
		if (!message) continue;
		out.push({
			path: asString(rec.path),
			startLine: asNumber(rec.start_line),
			endLine: asNumber(rec.end_line),
			level: asString(rec.annotation_level),
			title: asString(rec.title),
			message,
			rawDetails: asString(rec.raw_details),
		});
	}
	return out;
}

/** Load annotations and failed GitHub Actions step logs for one check run. */
export async function loadPrCheckFailureDetails(
	root: string,
	repo: GitHubRepoIdentity,
	check: PrCheckItem,
	ghAvailable: boolean,
): Promise<PrCheckFailureDetails> {
	const annotationsPromise =
		check.checkRunId !== null
			? fetchGitHubApi(
					root,
					`repos/${repo.owner}/${repo.repo}/check-runs/${check.checkRunId}/annotations?per_page=30`,
					ghAvailable,
				)
			: Promise.resolve({ ok: false as const, viaGh: ghAvailable });

	const logTailPromise = (async (): Promise<string | null> => {
		if (!ghAvailable || check.workflowRunId === null) return null;
		const args = [
			"run",
			"view",
			String(check.workflowRunId),
			"--repo",
			`${repo.owner}/${repo.repo}`,
			"--log-failed",
			...(check.workflowJobId !== null ? ["--job", String(check.workflowJobId)] : []),
		];
		try {
			const res = await getGitCommand().run("gh", args, {
				cwd: root,
				timeoutMs: 25_000,
				env: GH_ENV,
			});
			if (res.exitCode !== 0 || !res.stdout.trim()) return null;
			return truncateCiLogTail(res.stdout) || null;
		} catch {
			return null;
		}
	})();

	const [annotationsRes, logTail] = await Promise.all([annotationsPromise, logTailPromise]);
	return {
		title: check.title,
		summary: check.summary,
		text: check.text,
		annotations: annotationsRes.ok ? parseAnnotationsPayload(annotationsRes.data) : [],
		logTail,
	};
}

export function buildGitHubCompareUrl(
	repo: GitHubRepoIdentity,
	base: string,
	headBranch: string,
	title: string,
	body: string,
): string {
	const headSpec = repo.pushOwner !== repo.owner ? `${repo.pushOwner}:${headBranch}` : headBranch;
	const url = new URL(
		`https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(headSpec)}`,
	);
	url.searchParams.set("expand", "1");
	if (title.trim()) url.searchParams.set("title", title.trim());
	if (body.trim()) {
		const clipped =
			body.trim().length > COMPARE_URL_BODY_BUDGET
				? `${body.trim().slice(0, COMPARE_URL_BODY_BUDGET)}\n\n…`
				: body.trim();
		url.searchParams.set("body", clipped);
	}
	return url.toString();
}

export interface CreatePullRequestInput {
	readonly title: string;
	readonly body: string;
	readonly base: string;
	readonly headBranch: string;
	readonly draft: boolean;
}

/** Push the current branch to `repo.pushRemote` and create a GitHub pull request via `gh`. */
export async function createPullRequest(
	root: string,
	repo: GitHubRepoIdentity,
	input: CreatePullRequestInput,
): Promise<{ url: string }> {
	await enqueueWrite(async () => {
		const pushRes = await getGitCommand().run("git", ["push", "-u", repo.pushRemote, input.headBranch], {
			cwd: root,
			timeoutMs: 60_000,
		});
		if (pushRes.exitCode !== 0) {
			throw new Error(pushRes.stderr.trim() || pushRes.stdout.trim() || `git push failed (exit ${pushRes.exitCode})`);
		}
	});

	const headSpec = repo.pushOwner !== repo.owner ? `${repo.pushOwner}:${input.headBranch}` : input.headBranch;
	const args = [
		"pr",
		"create",
		"--repo",
		`${repo.owner}/${repo.repo}`,
		"--base",
		input.base,
		"--head",
		headSpec,
		"--title",
		input.title.trim(),
		"--body",
		input.body,
		...(input.draft ? ["--draft"] : []),
	];
	const res = await getGitCommand().run("gh", args, {
		cwd: root,
		timeoutMs: 30_000,
		env: GH_ENV,
	});
	if (res.exitCode !== 0) {
		throw new Error(res.stderr.trim() || res.stdout.trim() || `gh pr create failed (exit ${res.exitCode})`);
	}
	const urlMatch = /https:\/\/github\.com\/\S+/.exec(res.stdout);
	return { url: urlMatch?.[0] ?? `https://github.com/${repo.owner}/${repo.repo}/pulls` };
}

export async function markPullRequestReady(
	root: string,
	repo: GitHubRepoIdentity,
	number: number,
): Promise<void> {
	const res = await getGitCommand().run(
		"gh",
		["pr", "ready", String(number), "--repo", `${repo.owner}/${repo.repo}`],
		{ cwd: root, timeoutMs: 20_000, env: GH_ENV },
	);
	if (res.exitCode !== 0) {
		throw new Error(res.stderr.trim() || res.stdout.trim() || `gh pr ready failed (exit ${res.exitCode})`);
	}
}

export async function mergePullRequest(
	root: string,
	repo: GitHubRepoIdentity,
	number: number,
	method: PullRequestMergeMethod,
): Promise<void> {
	const flag = method === "squash" ? "--squash" : method === "rebase" ? "--rebase" : "--merge";
	const res = await getGitCommand().run(
		"gh",
		["pr", "merge", String(number), "--repo", `${repo.owner}/${repo.repo}`, flag],
		{ cwd: root, timeoutMs: 30_000, env: GH_ENV },
	);
	if (res.exitCode !== 0) {
		throw new Error(res.stderr.trim() || res.stdout.trim() || `gh pr merge failed (exit ${res.exitCode})`);
	}
}
