/**
 * 输入框与用户气泡共用的「文本流 + 行内 token」表示。
 *
 * 文本形态（发给模型、也是会话里持久化的那份）：
 * - skill 编辑态引用：`@skill:名字`（名字含空白或引号时 `@skill:"名字"`）；
 *   发送边界把第一个 skill 转成 `PromptRequest.promptRef` 硬展开
 * - MCP 软引用：`@mcp:服务名`，或指定其中一个工具 `@mcp:服务名/工具名`
 * - 文件 / 目录 / 图片：`@/abs/path`（含空白时 `@"/abs/path"`）
 *
 * 连接器刻意不用裸 `@notion`：那样无法与手敲的 `@某个词` 区分——文件 token 靠
 * 「是不是绝对路径」判定，而连接器名不是路径，只能靠命名空间前缀消歧。
 *
 * 发送边界会把第一个 skill 从正文剥离并转换为唯一的 PromptRequest.promptRef。
 */

export type InputSegment =
	| { kind: "text"; text: string }
	| {
			kind: "member";
			memberId: string;
			handle: string;
			label: string;
			avatar?: string;
			meta?: string;
	  }
	| { kind: "skill"; name: string; alias?: string; icon?: string }
	| {
			kind: "connector";
			/** mcp.json 里的服务名。 */
			name: string;
			/** 只引用该服务的某个工具时才有；缺省表示整个服务。 */
			tool?: string;
			label?: string;
			iconUrl?: string;
	  }
	| { kind: "file"; path: string; isDirectory?: boolean }
	| { kind: "image"; path: string };

/** 旧会话里以行首前缀承载的结构化引用（`/skill:name`）。 */
export interface LegacyPromptRef {
	kind: "skill";
	name: string;
}

export interface ParsedInput {
	segments: InputSegment[];
	/** 仅旧格式会产出；新格式的 skill 走 segments。 */
	legacyRef: LegacyPromptRef | null;
}
