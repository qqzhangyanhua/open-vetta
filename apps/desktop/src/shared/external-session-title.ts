const CLOSED_AGENTS_INSTRUCTIONS_RE =
	/^#\s*AGENTS\.md\s+instructions\s+for\b[^\n]*(?:\r?\n|\s)*<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>\s*/i;

const TRUNCATED_AGENTS_INSTRUCTIONS_RE = /^#\s*AGENTS\.md\s+instructions\s+for\b/i;

const CONTROL_TAG_PATTERN =
	"(?:INSTRUCTIONS|environment_context|permissions instructions|collaboration_mode|app-context|user_instructions|turn_aborted|skill|command-name|command-message|local-command-[a-z0-9_-]*|system-reminder|task-notification|AGENTS\\.md)";

const CLOSED_CONTROL_BLOCK_RE = new RegExp(`^<(${CONTROL_TAG_PATTERN})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>\\s*`, "i");
const OPEN_CONTROL_BLOCK_RE = new RegExp(`^<${CONTROL_TAG_PATTERN}(?:\\s|>|$)`, "i");
const USER_QUERY_RE = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/i;

/**
 * 从外部 CLI（Codex / Claude Code 等）的用户消息或历史标题中剥离系统注入块
 * （如 `# AGENTS.md instructions for ... <INSTRUCTIONS>`、`<environment_context>`、
 * `<command-name>` 等），提取真实用户输入标题；若整段都是注入内容则返回 `null`。
 */
export function sanitizeExternalSessionTitle(raw: string, maxLength?: number): string | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;

	const userQueryMatch = USER_QUERY_RE.exec(trimmed);
	let current = (userQueryMatch?.[1] ?? trimmed).trim();

	for (let step = 0; step < 16 && current.length > 0; step += 1) {
		if (CLOSED_AGENTS_INSTRUCTIONS_RE.test(current)) {
			current = current.replace(CLOSED_AGENTS_INSTRUCTIONS_RE, "").trimStart();
			continue;
		}
		if (TRUNCATED_AGENTS_INSTRUCTIONS_RE.test(current)) {
			return null;
		}
		if (CLOSED_CONTROL_BLOCK_RE.test(current)) {
			current = current.replace(CLOSED_CONTROL_BLOCK_RE, "").trimStart();
			continue;
		}
		if (OPEN_CONTROL_BLOCK_RE.test(current)) {
			return null;
		}
		break;
	}

	const normalized = current.replace(/\s+/g, " ").trim();
	if (!normalized) return null;
	return maxLength !== undefined ? normalized.slice(0, maxLength) : normalized;
}
