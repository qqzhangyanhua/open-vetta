import { pathBasename } from "@shared/lib/utils";
import { conversationBucketCwd, getProjectDisplayName } from "./project-atoms";

export interface CachedExternalAgentItem {
	readonly id: string;
	readonly label: string;
	readonly processForm?: "one-shot" | "interactive";
}

export interface ExternalAgentsListClient {
	listAgents(): Promise<readonly CachedExternalAgentItem[]>;
}

/**
 * 渲染进程按 client 实例共享外部 CLI 探测缓存：
 * 输入栏「发给」、顶栏切换器、底部面板空态和「+」菜单共享同一份结果，
 * 避免重挂或跨组件重复发起 listAgents IPC 与菜单闪烁。
 */
const detectedAgentsByClient = new WeakMap<ExternalAgentsListClient, readonly CachedExternalAgentItem[]>();
const pendingAgentsByClient = new WeakMap<ExternalAgentsListClient, Promise<readonly CachedExternalAgentItem[]>>();

export function getCachedExternalAgents(
	client: ExternalAgentsListClient | null | undefined,
): readonly CachedExternalAgentItem[] | undefined {
	if (!client) return undefined;
	return detectedAgentsByClient.get(client);
}

export function readCachedExternalAgents(
	client: ExternalAgentsListClient,
): Promise<readonly CachedExternalAgentItem[]> {
	const cached = detectedAgentsByClient.get(client);
	if (cached) return Promise.resolve(cached);
	const inFlight = pendingAgentsByClient.get(client);
	if (inFlight) return inFlight;
	const pending = client
		.listAgents()
		.then((agents) => {
			detectedAgentsByClient.set(client, agents);
			return agents;
		})
		.finally(() => {
			if (pendingAgentsByClient.get(client) === pending) pendingAgentsByClient.delete(client);
		});
	pendingAgentsByClient.set(client, pending);
	return pending;
}

const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 判断目录名是否为默认「对话」项目下生成的 per-session UUID 子目录（ADR-0007）。 */
export function isOpaqueSessionDirName(name: string | null | undefined): boolean {
	return typeof name === "string" && SESSION_UUID_RE.test(name.trim());
}

/**
 * 把外部调用工作目录转成面向用户的项目标签：
 * 默认「对话」项目下的 per-session UUID 子目录（`~/.vetta/conversation/<uuid>`）
 * 统一展示为「对话」/「Chat」，不再把原始 UUID 泄露到标签页和状态栏。
 */
export function formatExternalProjectLabel(cwd: string, defaultConversationCwd?: string | null): string {
	const trimmed = cwd.trim();
	if (!trimmed) return "";
	if (defaultConversationCwd) {
		const bucket = conversationBucketCwd(trimmed, defaultConversationCwd);
		if (bucket === defaultConversationCwd) {
			return getProjectDisplayName(defaultConversationCwd, defaultConversationCwd) ?? "";
		}
	}
	const base = pathBasename(trimmed);
	if (isOpaqueSessionDirName(base)) {
		return defaultConversationCwd
			? (getProjectDisplayName(defaultConversationCwd, defaultConversationCwd) ?? "")
			: "";
	}
	return base;
}

/**
 * 按当前可视窗口粗估初始终端行列，让外部交互式 TUI（codex/agy/claude/grok）首帧即接近真实尺寸，
 * 减少先以 80x24 渲染再被 SIGWINCH 二次全屏重绘的闪烁与延迟。
 * 使用布局视口（`documentElement.clientWidth/clientHeight`），无真实布局环境时返回 undefined。
 */
export function estimateExternalTerminalSize(viewport?: {
	readonly width: number;
	readonly height: number;
}): { readonly cols: number; readonly rows: number } | undefined {
	const width =
		viewport?.width ?? (typeof document !== "undefined" ? (document.documentElement?.clientWidth ?? 0) : 0);
	const height =
		viewport?.height ?? (typeof document !== "undefined" ? (document.documentElement?.clientHeight ?? 0) : 0);
	if (!Number.isFinite(width) || !Number.isFinite(height) || width < 320 || height < 240) return undefined;
	// 扣除侧边栏常见宽度与内边距，按 12px monospace 约 7.2px/列、15px/行估算，并限制在合理区间。
	const usableWidth = Math.max(320, width - 260);
	const usableHeight = Math.max(180, height - 130);
	const cols = Math.max(80, Math.min(240, Math.floor(usableWidth / 7.2)));
	const rows = Math.max(24, Math.min(80, Math.floor(usableHeight / 15)));
	return { cols, rows };
}
