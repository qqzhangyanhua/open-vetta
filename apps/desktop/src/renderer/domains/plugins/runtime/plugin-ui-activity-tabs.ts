import type { InstalledPlugin } from "@preload/api";
import { resolvePluginContributionIcon } from "@shared/lib/plugin-icon";
import type { ActivityTabKey } from "@shared/lib/project-profile";
import {
	activeSessionAtom,
	activityPanelOpenAtom,
	activityPanelTabByProjectAtom,
	activityPanelWidthTabAtom,
	attachedPluginTabsAtom,
	mountedActivityWorkspacesAtom,
	resolveActivityWorkspaceKey,
	setActivityPanelWidthAtom,
	setActivityPanelWidthTabAtom,
	setActivityTabDefaultWidthAtom,
} from "@shared/store/atoms";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import type {
	Disposable,
	PluginActivityPanelWidthOptions,
	PluginActivityTabContribution,
	PluginActivityTabTargetOptions,
	PluginContext,
	PluginOpenActivityTabOptions,
} from "@vetta-org/plugin-sdk";
import { getDefaultStore } from "jotai";
import { explicitTabVisibility, withPluginTabVisibility } from "./attached-tabs";
import { assertActivityTabSessionId, classifyActivityTabRequest } from "./plugin-activity-tab-focus";
import {
	createPluginPermissionApi,
	hasPluginPermission,
	noopDisposable,
	warnSkippedPluginContribution,
} from "./plugin-permissions";
import { logPluginRuntimeWarn } from "./plugin-runtime-log";

export interface CreatePluginActivityTabApiOptions {
	plugin: InstalledPlugin;
	activityTabs: PluginActivityTabContribution[];
	onChanged: () => void;
	capabilitySessionId: string;
	isActivating: () => boolean;
}

/**
 * 面板状态的持久化键是工作空间 id，不是 cwd（ADR-0105 决策 5 / ADR-0111）。插件按会话
 * cwd 寻址，因此写入前翻成挂载中的工作空间键；普通对话两者同值，记录格式不变。
 *
 * 未显式给 cwd 时先看当前挂载的工作空间——Team 不写全局活动会话，只靠 activeSession
 * 回退会把记录写到上一个普通会话上。
 */
function resolveActivityTabScopeKey(requestedCwd?: string): string | null {
	const store = getDefaultStore();
	const mounted = store.get(mountedActivityWorkspacesAtom);
	if (requestedCwd !== undefined) return resolveActivityWorkspaceKey(mounted, requestedCwd);
	const foreground = mounted[0];
	if (foreground) return foreground.id;
	return store.get(activeSessionAtom)?.cwd ?? null;
}

/** 写入一次显式上/下栏记录；scopeKey 必须已由 resolveActivityTabScopeKey 解析过。 */
function writePluginTabVisibility(scopeKey: string, pluginId: string, tabId: string, visible: boolean): void {
	const store = getDefaultStore();
	const key = `${pluginId}:${tabId}`;
	const previous = store.get(attachedPluginTabsAtom);
	const recordsBefore = previous.get(scopeKey) ?? [];
	const next = withPluginTabVisibility(previous, scopeKey, key, visible);
	if (next) store.set(attachedPluginTabsAtom, next);
	console.debug(
		`[activity-tab-debug] set-visible ${JSON.stringify({
			pluginId,
			tabId,
			key,
			visible,
			scopeKey,
			changed: next !== null,
			recordsBefore,
			recordsAfter: next?.get(scopeKey) ?? recordsBefore,
		})}`,
	);
}

function setPluginActivityTabVisible(
	pluginId: string,
	tabId: string,
	visible: boolean,
	requestedCwd?: string,
): boolean {
	const scopeKey = resolveActivityTabScopeKey(requestedCwd);
	if (!scopeKey) {
		console.debug(
			`[activity-tab-debug] set-visible skipped ${JSON.stringify({ pluginId, tabId, visible, scopeKey: null })}`,
		);
		return false;
	}
	writePluginTabVisibility(scopeKey, pluginId, tabId, visible);
	return true;
}

/**
 * `openActivityTab` 的 width 是这张卡的**默认宽度**，不是一次性改面板宽度：面板宽度按选中的
 * 标签卡决定，用户在这张卡上拖过就以用户为准（见 activity-atoms）。所以 activate 里的重放、
 * 面板已开着时的重复调用都不会冲掉用户的宽度，不必再区分调用时机。
 */
function registerOpenWidth(pluginId: string, tabId: string, width: number | "max" | undefined): void {
	if (width == null) return;
	getDefaultStore().set(setActivityTabDefaultWidthAtom, { tab: `plugin:${pluginId}:${tabId}`, width });
}

/** 这个工作空间是不是此刻在前台显示的那个：只有它的选中卡决定面板宽度。 */
function isForegroundActivityScope(scopeKey: string): boolean {
	const mounted = getDefaultStore().get(mountedActivityWorkspacesAtom);
	return mounted.length === 0 || mounted[0]?.id === scopeKey;
}

/**
 * Attach + activate a plugin's own activity tab and open the panel, driven
 * directly off the jotai store so it works regardless of whether the activity
 * panel component is currently mounted/expanded. Keyed by the workspace that owns
 * the addressed conversation (see resolveActivityTabScopeKey). Commands originating
 * outside the foreground route pass their session cwd explicitly.
 */
function openPluginActivityTab(
	pluginId: string,
	pluginVersion: string,
	capabilitySessionId: string,
	tabId: string,
	options: PluginOpenActivityTabOptions | undefined,
	activating: boolean,
): void {
	const store = getDefaultStore();
	if (classifyActivityTabRequest(options?.sessionId) === "background") {
		attachBackgroundActivityTab(pluginId, tabId, options);
		return;
	}
	const scopeKey = resolveActivityTabScopeKey(options?.cwd);
	if (!scopeKey) {
		logPluginRuntimeWarn("activity tab open skipped", {
			pluginId,
			pluginVersion,
			capabilitySessionId,
			stage: "open-activity-tab",
			tabId,
			reason: "no-activity-workspace",
		});
		return;
	}
	const key = `${pluginId}:${tabId}`;
	const recordsBefore = store.get(attachedPluginTabsAtom).get(scopeKey) ?? [];
	const alreadyAttached = explicitTabVisibility(recordsBefore, key) === true;
	writePluginTabVisibility(scopeKey, pluginId, tabId, true);
	const active = new Map(store.get(activityPanelTabByProjectAtom));
	const activeBefore = active.get(scopeKey) ?? null;
	active.set(scopeKey, `plugin:${key}` as ActivityTabKey);
	store.set(activityPanelTabByProjectAtom, active);
	registerOpenWidth(pluginId, tabId, options?.width);
	// 宽度必须和 open 写在同一次同步调用里：面板宽度是瞬间到位、靠 transform 滑出的，
	// 等面板挂载后再按选中卡重算，就是滑完之后再猛地一拉。
	if (isForegroundActivityScope(scopeKey)) store.set(setActivityPanelWidthTabAtom, `plugin:${key}`);
	store.set(activityPanelOpenAtom, true);
	console.debug(
		`[activity-tab-debug] open ${JSON.stringify({
			pluginId,
			tabId,
			key,
			scopeKey,
			width: options?.width ?? null,
			requestedCwd: options?.cwd ?? null,
			alreadyAttached,
			activating,
			recordsBefore,
			recordsAfter: store.get(attachedPluginTabsAtom).get(scopeKey) ?? [],
			activeBefore,
			activeAfter: active.get(scopeKey) ?? null,
			panelOpen: store.get(activityPanelOpenAtom),
		})}`,
	);
	console.info(
		`[activity-tab] opened ${JSON.stringify({
			pluginId,
			tabId,
			alreadyAttached,
			widthRequested: options?.width != null,
		})}`,
	);
}

/**
 * 后台会话请求打开：标签卡照常上到那个会话的标签栏，但不打开面板、不切标签卡、不改宽度；
 * 用户之后切过去也不自动展开（见 plugin-activity-tab-focus）。
 */
function attachBackgroundActivityTab(
	pluginId: string,
	tabId: string,
	options: PluginOpenActivityTabOptions | undefined,
): void {
	const scopeKey = resolveActivityTabScopeKey(options?.cwd);
	if (scopeKey) writePluginTabVisibility(scopeKey, pluginId, tabId, true);
	registerOpenWidth(pluginId, tabId, options?.width);
	console.info(`[activity-tab] attached in background ${JSON.stringify({ pluginId, tabId })}`);
}

function validateActivityTabCwd(cwd: string | undefined): void {
	if (cwd === undefined) return;
	// 远程项目的 cwd 是 `ssh://<hostId>/<路径>`：它同样是一个确定的工作区标识，
	// 拒掉它会让所有按会话 cwd 定位标签卡的插件在远程会话里直接抛错。
	const isWorkspaceIdentity =
		typeof cwd === "string" && (cwd.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(cwd) || isSshProjectUri(cwd));
	if (!isWorkspaceIdentity) {
		throw new Error("Activity tab cwd must be an absolute path");
	}
}

export function createPluginActivityTabApi({
	plugin,
	activityTabs,
	onChanged,
	capabilitySessionId,
	isActivating,
}: CreatePluginActivityTabApiOptions): Pick<
	PluginContext["ui"],
	"registerActivityTab" | "openActivityTab" | "setActivityTabVisible" | "setActivityPanelWidth" | "isSessionInView"
> {
	const registerActivityTab = (contribution: PluginActivityTabContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.activity-tab")) {
			warnSkippedPluginContribution(plugin, "ui.slot.activity-tab", "activity tab");
			return noopDisposable;
		}
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Activity tab id is required");
		}
		if (typeof contribution.label !== "string" || contribution.label.trim().length === 0) {
			throw new Error("Activity tab label is required");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("Activity tab component is invalid");
		}
		if (
			contribution.retention !== undefined &&
			!(["active-only", "warm", "pinned"] as const).includes(contribution.retention)
		) {
			throw new Error("Activity tab retention is invalid");
		}
		if (contribution.useMeta !== undefined && typeof contribution.useMeta !== "function") {
			throw new Error("Activity tab useMeta must be a function");
		}
		if (
			contribution.defaultWidth !== undefined &&
			contribution.defaultWidth !== "max" &&
			!(typeof contribution.defaultWidth === "number" && Number.isFinite(contribution.defaultWidth))
		) {
			throw new Error('Activity tab defaultWidth must be a finite number or "max"');
		}
		if (contribution.defaultWidth !== undefined) {
			getDefaultStore().set(setActivityTabDefaultWidthAtom, {
				tab: `plugin:${plugin.id}:${contribution.id}`,
				width: contribution.defaultWidth,
			});
		}
		const normalized: PluginActivityTabContribution = {
			id: contribution.id,
			label: contribution.label,
			icon: resolvePluginContributionIcon(contribution.icon, plugin.iconUrl, "h-4 w-4"),
			component: contribution.component,
			scope_use: contribution.scope_use,
			initiallyVisible: contribution.initiallyVisible,
			retention: contribution.retention,
			keepAliveWhenAvailable: contribution.keepAliveWhenAvailable,
			useMeta: contribution.useMeta,
		};
		activityTabs.push(normalized);
		console.debug(
			`[activity-tab-debug] registered ${JSON.stringify({
				pluginId: plugin.id,
				tabId: normalized.id,
				initiallyVisible: normalized.initiallyVisible ?? true,
				scopeUse: normalized.scope_use ?? [],
			})}`,
		);
		onChanged();
		return {
			dispose: () => {
				const index = activityTabs.indexOf(normalized);
				if (index >= 0) activityTabs.splice(index, 1);
				console.debug(
					`[activity-tab-debug] disposed ${JSON.stringify({ pluginId: plugin.id, tabId: normalized.id })}`,
				);
				onChanged();
			},
		};
	};

	const openActivityTab = (tabId: string, options?: PluginOpenActivityTabOptions): void => {
		createPluginPermissionApi(plugin).require("ui.slot.activity-tab");
		if (typeof tabId !== "string" || tabId.trim().length === 0) {
			throw new Error("Activity tab id is required");
		}
		validateActivityTabCwd(options?.cwd);
		assertActivityTabSessionId(options?.sessionId);
		openPluginActivityTab(plugin.id, plugin.activeVersion, capabilitySessionId, tabId, options, isActivating());
	};

	const setActivityTabVisible = (tabId: string, visible: boolean, options?: PluginActivityTabTargetOptions): void => {
		createPluginPermissionApi(plugin).require("ui.slot.activity-tab");
		if (typeof tabId !== "string" || tabId.trim().length === 0) {
			throw new Error("Activity tab id is required");
		}
		validateActivityTabCwd(options?.cwd);
		setPluginActivityTabVisible(plugin.id, tabId, visible === true, options?.cwd);
	};

	const setActivityPanelWidth = (width: number | "max", options?: PluginActivityPanelWidthOptions): void => {
		createPluginPermissionApi(plugin).require("ui.slot.activity-tab");
		if (width !== "max" && !Number.isFinite(width)) {
			throw new Error('Activity panel width must be a finite number or "max"');
		}
		assertActivityTabSessionId(options?.sessionId);
		// 宽度是全局的，后台会话不能改用户眼前的面板。
		if (classifyActivityTabRequest(options?.sessionId) === "background") return;
		const store = getDefaultStore();
		// 这是标签卡内部切换模式时要的临时宽度（如 git 进出图谱），只对插件自己正在显示的卡
		// 生效，切走即失效，也不会写进用户给面板定的宽度。
		const currentTab = store.get(activityPanelWidthTabAtom);
		if (!currentTab?.startsWith(`plugin:${plugin.id}:`)) return;
		store.set(setActivityPanelWidthAtom, width);
	};

	return {
		registerActivityTab,
		openActivityTab,
		setActivityTabVisible,
		setActivityPanelWidth,
		isSessionInView: (sessionId: string) =>
			typeof sessionId === "string" &&
			sessionId.length > 0 &&
			classifyActivityTabRequest(sessionId) === "foreground",
	};
}
