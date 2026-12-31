import { isAttachmentPath, isImagePath } from "@shared/lib/input-tokens";
import { pathBasename } from "@shared/lib/utils";

// ═══════════════════════════════════════════════════════════════════════════════
// Message conversion helpers
// ═══════════════════════════════════════════════════════════════════════════════

/** Extract plain text from a message content (string or content-part array). */
export function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return (content as Array<{ type: string; text?: string }>)
		.filter((p) => p.type === "text" && typeof p.text === "string")
		.map((p) => p.text!)
		.join("");
}

/** Extract text from an array of result content blocks. */
export function extractResultText(result: unknown): string {
	if (typeof result === "string") return result;
	if (result && typeof result === "object" && "content" in result) {
		const r = result as { content?: Array<{ type: string; text?: string }> };
		return (r.content ?? [])
			.filter((c) => c.type === "text" && c.text)
			.map((c) => c.text!)
			.join("\n");
	}
	return "";
}

/**
 * Attachment prefixes written by the client always use absolute paths:
 * - @panel / drag-drop / explorer → absolute workspace path
 * - persistImages / appshot → absolute path under image-cache
 * Hand-typed "@foo" or "@src/bar.ts" (relative / non-path) must stay in the body.
 */
export const isUserMessageAttachmentPath = isAttachmentPath;

/** System-injected attachment paths (images / appshot), not panel file badges. */
export function isSystemAttachmentPath(path: string): boolean {
	return /[/\\]image-cache[/\\]/.test(path);
}

export const isUserImageFile = isImagePath;

/**
 * Parse prefixes from user message text: /skill:<name> and @<path> lines (legacy /scene: prefixes read as skills).
 * Each @ line must end with a literal newline AND look like an absolute attachment path;
 * hand-typed "@something" / "@rel/path" is kept in the body (not a file badge).
 */
export function parseUserPrefixes(text: string): {
	skillName: string | null;
	skillType: "skill" | null;
	files: string[];
	body: string;
} {
	let remaining = text;
	let skillName: string | null = null;
	let skillType: "skill" | null = null;
	const files: string[] = [];

	const skillMatch = remaining.match(/^\/(skill|scene):([^\n]+)\n?([\s\S]*)$/);
	if (skillMatch) {
		skillType = "skill";
		skillName = skillMatch[2].trim();
		remaining = skillMatch[3];
	}

	while (true) {
		const fileMatch = remaining.match(/^@([^\n]+)\n([\s\S]*)$/);
		if (!fileMatch) break;
		const path = fileMatch[1].trim();
		// Stop at first non-attachment @ line so hand-typed multi-line text stays in body.
		if (!isUserMessageAttachmentPath(path)) break;
		files.push(path);
		remaining = fileMatch[2];
	}

	return { skillName, skillType, files, body: remaining };
}

/** Panel-selected files only (exclude image-cache / appshot system attachments). */
export function toMentionedFilesFromPrefixes(files: string[]): Array<{
	path: string;
	name: string;
	isDirectory: boolean;
}> {
	return files
		.filter((p) => !isSystemAttachmentPath(p))
		.map((p) => ({
			path: p,
			name: pathBasename(p),
			isDirectory: false,
		}));
}
