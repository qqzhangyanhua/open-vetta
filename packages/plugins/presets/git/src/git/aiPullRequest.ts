import { AI_CONTEXT_LIMITS, condenseRules, diffFitsBudget } from "./aiContext";
import { getAiApi, getFsApi, getGitCommand } from "./runtime";

const RULES_FILES = ["AGENTS.md", "CLAUDE.md"] as const;
const PR_TEMPLATE_FILES = [
	".github/pull_request_template.md",
	".github/PULL_REQUEST_TEMPLATE.md",
	"docs/pull_request_template.md",
	"pull_request_template.md",
] as const;
const PR_TEMPLATE_BUDGET = 6_000;

const SYSTEM_PROMPT = [
	"You write GitHub Pull Request titles and descriptions.",
	"Output ONLY the PR title on the very first line, followed by a blank line, followed by the Markdown PR body.",
	"Do NOT wrap the entire output in a markdown code fence, and do NOT include conversational preamble like 'Here is the PR:' or 'Title:'.",
	"Keep the title concise (under 72 characters) and match the repository's commit/PR conventions.",
	"If a PR template is provided, follow its section headings and fill them accurately based on the commits and diff.",
	"Describe why the changes were made, key user-visible or architectural effects, and how to verify.",
].join("\n");

export interface GeneratedPrDraft {
	readonly title: string;
	readonly body: string;
}

/**
 * Parse raw model output into `{ title, body }`, stripping accidental code fences,
 * conversational lead-ins, or `Title:` / `# ` prefixes on the first line.
 */
export function parseGeneratedPrDraft(raw: string): GeneratedPrDraft {
	let text = raw.trim();
	const fenced = /^```(?:markdown|md)?\n([\s\S]*?)\n?```$/i.exec(text);
	if (fenced?.[1]) text = fenced[1].trim();

	const lines = text.split("\n");
	const leadIn = /^(?:(?:here'?s?|here is|sure|okay|ok)\b|(?:好的|以下是|这是))[^\n]*[:：]\s*$/i;
	if (lines.length > 1 && leadIn.test((lines[0] ?? "").trim())) {
		lines.shift();
		while (lines.length > 0 && (lines[0] ?? "").trim() === "") lines.shift();
	}

	const firstLine = (lines.shift() ?? "")
		.trim()
		.replace(/^(?:title|pr\s*title|标题)\s*[:：]\s*/i, "")
		.replace(/^#+\s+/, "")
		.replace(/^["“](.*)["”]$/, "$1")
		.trim();

	while (lines.length > 0 && (lines[0] ?? "").trim() === "") lines.shift();
	if (lines.length > 0 && /^(?:body|description|正文|描述)\s*[:：]\s*$/i.test((lines[0] ?? "").trim())) {
		lines.shift();
		while (lines.length > 0 && (lines[0] ?? "").trim() === "") lines.shift();
	}

	const body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
	return { title: firstLine, body };
}

async function git(root: string, args: string[]): Promise<{ stdout: string; ok: boolean }> {
	const res = await getGitCommand().run("git", args, { cwd: root });
	return { stdout: res.stdout, ok: res.exitCode === 0 };
}

async function resolveBaseRef(root: string, remote: string, baseBranch: string): Promise<string | null> {
	for (const candidate of [`${remote}/${baseBranch}`, baseBranch]) {
		const check = await git(root, ["rev-parse", "--verify", "--quiet", candidate]);
		if (check.ok && check.stdout.trim()) return candidate;
	}
	return null;
}

async function readProjectRules(root: string): Promise<string> {
	const parts: string[] = [];
	for (const name of RULES_FILES) {
		try {
			const result = await getFsApi().readFile(`${root}/${name}`);
			if (result.encoding !== "utf8" || result.content.trim().length === 0) continue;
			parts.push(`--- ${name} ---\n${condenseRules(result.content)}`);
		} catch {
			// File does not exist.
		}
	}
	return parts.join("\n\n");
}

async function readPrTemplate(root: string): Promise<string> {
	for (const relPath of PR_TEMPLATE_FILES) {
		try {
			const result = await getFsApi().readFile(`${root}/${relPath}`);
			if (result.encoding === "utf8" && result.content.trim().length > 0) {
				return result.content.trim().slice(0, PR_TEMPLATE_BUDGET);
			}
		} catch {
			// Try next candidate path.
		}
	}
	return "";
}

async function readBranchCommitsAndDiff(
	root: string,
	baseRef: string,
): Promise<{ commits: string; diff: string }> {
	const commitsRes = await git(root, ["log", "--no-merges", "-30", "--pretty=format:- %s (%h)%n%w(0,2,2)%b", `${baseRef}..HEAD`]);
	const fullDiff = await git(root, ["diff", `${baseRef}...HEAD`]);
	if (fullDiff.ok && diffFitsBudget(fullDiff.stdout) && fullDiff.stdout.trim().length > 0) {
		return { commits: commitsRes.stdout.trim(), diff: fullDiff.stdout };
	}
	const statDiff = await git(root, ["diff", "--stat", `${baseRef}...HEAD`]);
	const headDiff = fullDiff.ok ? fullDiff.stdout.slice(0, AI_CONTEXT_LIMITS.DIFF_BUDGET) : "";
	const combinedDiff = [statDiff.stdout, headDiff].filter((part) => part.trim().length > 0).join("\n\n");
	return { commits: commitsRes.stdout.trim(), diff: combinedDiff };
}

export interface GeneratePrDraftOptions {
	readonly root: string;
	readonly remote: string;
	readonly baseBranch: string;
	readonly headBranch: string;
	readonly modelKey?: string;
	readonly signal?: AbortSignal;
	readonly onDelta?: (draft: GeneratedPrDraft) => void;
}

/**
 * Generate a Pull Request `{ title, body }` from commits and diff against `baseBranch`,
 * honoring repository rules and `.github/pull_request_template.md` when present.
 */
export async function generatePullRequestDraft(options: GeneratePrDraftOptions): Promise<GeneratedPrDraft> {
	const baseRef = await resolveBaseRef(options.root, options.remote, options.baseBranch);
	if (!baseRef) throw new Error("empty-pr-diff");

	const [rules, prTemplate, { commits, diff }] = await Promise.all([
		readProjectRules(options.root),
		readPrTemplate(options.root),
		readBranchCommitsAndDiff(options.root, baseRef),
	]);

	if (!commits && !diff.trim()) {
		// Fall back to uncommitted working tree diff if the user is drafting before committing.
		const worktreeDiff = await git(options.root, ["diff", "HEAD"]);
		if (!worktreeDiff.ok || !worktreeDiff.stdout.trim()) throw new Error("empty-pr-diff");
		const sections = [
			`# Branches\nhead: ${options.headBranch} -> base: ${options.baseBranch}`,
			rules && `# Project rules\n${rules}`,
			prTemplate && `# Repository PR template\n${prTemplate}`,
			`# Working tree changes\n${worktreeDiff.stdout.slice(0, AI_CONTEXT_LIMITS.DIFF_BUDGET)}`,
		].filter(Boolean);
		const res = await getAiApi().stream(
			{
				modelKey: options.modelKey,
				systemPrompt: SYSTEM_PROMPT,
				prompt: sections.join("\n\n"),
				temperature: 0.2,
			},
			{
				signal: options.signal,
				onTextDelta: (event) => options.onDelta?.(parseGeneratedPrDraft(event.text)),
			},
		);
		return parseGeneratedPrDraft(res.text);
	}

	const sections = [
		`# Branches\nhead: ${options.headBranch} -> base: ${options.baseBranch}`,
		rules && `# Project rules\n${rules}`,
		prTemplate && `# Repository PR template\n${prTemplate}`,
		commits && `# Commits on ${options.headBranch}\n${commits}`,
		diff.trim() && `# Diff against ${options.baseBranch}\n${diff}`,
	].filter(Boolean);

	const result = await getAiApi().stream(
		{
			modelKey: options.modelKey,
			systemPrompt: SYSTEM_PROMPT,
			prompt: sections.join("\n\n"),
			temperature: 0.2,
		},
		{
			signal: options.signal,
			onTextDelta: (event) => options.onDelta?.(parseGeneratedPrDraft(event.text)),
		},
	);

	return parseGeneratedPrDraft(result.text);
}
