import type { ExternalInvocationTranscript } from "../../shared/external-invocation-transcript.js";
import type { detectExternalSessionDirectory } from "../external-sessions/grok-session-locator.js";
import { externalSessionToolOf } from "../external-sessions/grok-session-locator.js";
import { findExternalSessionFile } from "./delegation-reply.js";
import type { ExternalInvocationEntryData } from "./service.js";

/** 会话文件读得懂的外部工具，与外部会话目录探测用同一套 id。 */
type ExternalSessionTool = Parameters<typeof detectExternalSessionDirectory>[0];

/**
 * 找出一次外部调用自己的会话文件，给终端标签页的对话视图只读跟随（ADR-0201）。
 * 认法与读委派回复相同；没交代任务的调用只打开了对方的 TUI，认不出是哪个会话。
 */
export async function locateExternalInvocationTranscript(
	call: Pick<ExternalInvocationEntryData, "agentId" | "prompt" | "startedAt" | "status">,
	sessionsDirectory: (tool: ExternalSessionTool) => Promise<string | null> | string | null,
): Promise<ExternalInvocationTranscript> {
	const tool = externalSessionToolOf(call.agentId);
	if (!tool || call.prompt.trim().length === 0) return { state: "unavailable" };
	const sessionsRoot = await sessionsDirectory(tool);
	const path = sessionsRoot
		? await findExternalSessionFile({
				tool,
				sessionsRoot,
				startedAt: Date.parse(call.startedAt),
				task: call.prompt,
			})
		: null;
	if (path) return { state: "found", path };
	// 对方的会话目录可能要等它第一次写会话才出现；跑完还没有，就不会再有了。
	return call.status === "queued" || call.status === "running" ? { state: "waiting" } : { state: "unavailable" };
}
