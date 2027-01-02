import { execFile } from "node:child_process";
import {
	addWorktree,
	branchExists,
	type Checkout,
	type CreatedWorktreeResult,
	git,
	gitOk,
	locate,
	notifyChanged,
} from "./worktree-git.js";
import {
	type PullRequestSummary,
	pickGitHubRemote,
	pullRequestBranch,
	pullRequestFromApi,
	pullRequestFromGh,
	sessionCwdInWorktree,
} from "./worktree-model.js";
import { rememberCreatedWorktree } from "./worktree-state.js";

/** Where pull requests are read from. `gh` knows private repositories; the public API needs no login. */
export interface PullRequestSources {
	gh(args: readonly string[], cwd: string): Promise<unknown | undefined>;
	api(path: string): Promise<unknown | undefined>;
}

const GH_TIMEOUT_MS = 20_000;

const defaultSources: PullRequestSources = {
	gh: (args, cwd) =>
		new Promise((done) => {
			execFile(
				"gh",
				[...args],
				{
					cwd,
					env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
					timeout: GH_TIMEOUT_MS,
					maxBuffer: 16 * 1024 * 1024,
					windowsHide: true,
				},
				(error, stdout) => {
					if (error) return done(undefined);
					try {
						done(JSON.parse(String(stdout)));
					} catch {
						done(undefined);
					}
				},
			);
		}),
	api: async (path) => {
		try {
			const response = await fetch(`https://api.github.com${path}`, {
				headers: {
					Accept: "application/vnd.github+json",
					"User-Agent": "Vetta",
					"X-GitHub-Api-Version": "2022-11-28",
				},
				signal: AbortSignal.timeout(GH_TIMEOUT_MS),
			});
			return response.ok ? await response.json() : undefined;
		} catch {
			return undefined;
		}
	},
};

export type PullRequestListing =
	| { status: "ok"; repo: string; pulls: PullRequestSummary[] }
	/** No remote on github.com. */
	| { status: "no-github" }
	/** Neither `gh` nor the public API answered: a private repository without `gh`, offline, or rate-limited. */
	| { status: "unavailable"; repo: string };

const PR_FIELDS = "number,title,author,headRefName,isCrossRepository,isDraft";

async function githubOf(checkout: Checkout) {
	const remotes = await git(checkout.main, ["config", "--get-regexp", "^remote\\..*\\.url$"]);
	return remotes.code === 0 ? pickGitHubRemote(remotes.stdout) : null;
}

/** The repository's open pull requests, most recently updated first. */
export async function listPullRequests(
	projectCwd: string,
	sources: PullRequestSources = defaultSources,
): Promise<PullRequestListing | null> {
	const checkout = await locate(projectCwd);
	if (!checkout) return null;
	const github = await githubOf(checkout);
	if (!github) return { status: "no-github" };
	const repo = `${github.owner}/${github.repo}`;
	const fromGh = await sources.gh(
		["pr", "list", "--repo", repo, "--state", "open", "--limit", "100", "--json", PR_FIELDS],
		checkout.main,
	);
	if (Array.isArray(fromGh)) {
		return { status: "ok", repo, pulls: fromGh.flatMap((item) => pullRequestFromGh(item) ?? []) };
	}
	const fromApi = await sources.api(`/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=100`);
	if (Array.isArray(fromApi)) {
		return { status: "ok", repo, pulls: fromApi.flatMap((item) => pullRequestFromApi(item, github) ?? []) };
	}
	return { status: "unavailable", repo };
}

export interface PullRequestWorktreeResult extends CreatedWorktreeResult {
	/** The pull request was already checked out in this worktree; nothing was created. */
	reused: boolean;
}

/**
 * Check pull request `number` out in a worktree. A branch of the same
 * repository is checked out under its own name, tracking the remote, so
 * pushing updates the pull request; a fork's goes on `pr/<n>`. When the
 * pull request is checked out in a worktree already, that one is returned.
 */
export async function createPullRequestWorktree(
	input: { projectCwd: string; number: number },
	sources: PullRequestSources = defaultSources,
): Promise<PullRequestWorktreeResult> {
	const checkout = await locate(input.projectCwd);
	if (!checkout) throw new Error("Not a Git repository");
	const github = await githubOf(checkout);
	if (!github) throw new Error("This repository has no GitHub remote");
	const repo = `${github.owner}/${github.repo}`;
	const fromGh = await sources.gh(
		["pr", "view", String(input.number), "--repo", repo, "--json", PR_FIELDS],
		checkout.main,
	);
	const pr =
		pullRequestFromGh(fromGh) ??
		pullRequestFromApi(await sources.api(`/repos/${repo}/pulls/${input.number}`), github);
	// Without details the pull request is still reachable as `pull/<n>/head`, like a fork's.
	const sameRepo = pr !== null && !pr.crossRepository;
	const branch = pullRequestBranch(pr ?? { number: input.number, headRef: "", crossRepository: true });
	if ((await git(checkout.main, ["check-ref-format", "--branch", branch])).code !== 0) {
		throw new Error(`Invalid branch name: ${branch}`);
	}

	const checkedOut = checkout.entries.find((entry) => entry.branch === branch);
	if (checkedOut?.path === checkout.main) {
		throw new Error(`The project directory has ${branch} checked out; switch it to another branch first`);
	}
	if (checkedOut) {
		return {
			worktreePath: checkedOut.path,
			sessionCwd: sessionCwdInWorktree(checkout.toplevel, checkout.realProject, checkedOut.path),
			branch,
			reused: true,
		};
	}

	let start: string;
	if (sameRepo) {
		const tracking = `refs/remotes/${github.remote}/${pr.headRef}`;
		await gitOk(checkout.main, ["fetch", github.remote, `+refs/heads/${pr.headRef}:${tracking}`]);
		start = tracking;
	} else {
		await gitOk(checkout.main, ["fetch", github.remote, `+refs/pull/${input.number}/head`]);
		start = (await gitOk(checkout.main, ["rev-parse", "FETCH_HEAD"])).trim();
	}
	const exists = await branchExists(checkout.main, branch);
	const target = await addWorktree(
		checkout,
		branch,
		exists
			? ["worktree", "add", "{path}", branch]
			: ["worktree", "add", ...(sameRepo ? ["--track"] : []), "-b", branch, "{path}", start],
	);
	// A local branch left from an earlier checkout catches up when it can do so without merging.
	if (exists) await git(target.worktreePath, ["merge", "--ff-only", start]);
	rememberCreatedWorktree(target.worktreePath, {
		repo: checkout.main,
		branch,
		startCommit: (await gitOk(target.worktreePath, ["rev-parse", "HEAD"])).trim(),
		createdBranch: !exists,
		pullRequest: input.number,
	});
	notifyChanged();
	return { worktreePath: target.worktreePath, sessionCwd: target.sessionCwd, branch, reused: false };
}
