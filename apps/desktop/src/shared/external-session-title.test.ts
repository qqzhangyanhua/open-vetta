import { describe, expect, it } from "vitest";
import { sanitizeExternalSessionTitle } from "./external-session-title";

describe("sanitizeExternalSessionTitle", () => {
	it.each([
		[
			"closed Codex AGENTS.md instructions block",
			"# AGENTS.md instructions for /work/open-vetta\n\n<INSTRUCTIONS>\n# Rules\n</INSTRUCTIONS>",
			null,
		],
		[
			"truncated Codex AGENTS.md instructions header",
			"# AGENTS.md instructions for /Users/zhangyanhua/orca/open-vetta <INSTRUCTIONS> #",
			null,
		],
		[
			"Codex AGENTS.md instructions followed by real prompt",
			"# AGENTS.md instructions for /work/open-vetta\n\n<INSTRUCTIONS>\n# Rules\n</INSTRUCTIONS>\n\n这个项目架构设计如何",
			"这个项目架构设计如何",
		],
		[
			"Codex environment_context block",
			"<environment_context>\n<cwd>/work/open-vetta</cwd>\n</environment_context>",
			null,
		],
		["truncated environment_context block", "<environment_context><cwd>/work/open-vetta", null],
		[
			"Codex permissions instructions block",
			"<permissions instructions>sandbox policy</permissions instructions>",
			null,
		],
		[
			"Claude command-name and local-command tags",
			"<command-name>/clear</command-name>\n<local-command-stdout>cleared</local-command-stdout>",
			null,
		],
		[
			"wrapped user_query tag",
			"<environment_context>x</environment_context>\n<user_query>\n  排查登录鉴权超时\n</user_query>",
			"排查登录鉴权超时",
		],
		[
			"normal user question mentioning AGENTS.md",
			"帮我检查 AGENTS.md 里的架构规则",
			"帮我检查 AGENTS.md 里的架构规则",
		],
		[
			"normal user prompt starting with markdown heading about AGENTS.md",
			"# AGENTS.md 怎么维护",
			"# AGENTS.md 怎么维护",
		],
		["normal JSX/angle-bracket user prompt", "<Button> 样式为什么没生效", "<Button> 样式为什么没生效"],
	])("handles %s", (_name, input, expected) => {
		expect(sanitizeExternalSessionTitle(input)).toBe(expected);
	});

	it("truncates cleaned title to maxLength when requested", () => {
		expect(sanitizeExternalSessionTitle("  abcdefghij  ", 5)).toBe("abcde");
	});
});
