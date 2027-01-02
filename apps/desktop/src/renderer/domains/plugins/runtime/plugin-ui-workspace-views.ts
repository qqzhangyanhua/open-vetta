import type { InstalledPlugin } from "@preload/api";
import { pluginWorkspaceViewHeadersAtom, workspaceViewHeaderKey } from "@shared/store/atoms";
import type {
	Disposable,
	PluginContext,
	PluginNavBadge,
	PluginWorkspaceViewContribution,
	PluginWorkspaceViewHeader,
} from "@vetta-org/plugin-sdk";
import { getDefaultStore } from "jotai";
import type { ResolvedPluginWorkspaceViewContribution } from "./plugin-local-contributions";
import { resolveNavIcon } from "./plugin-nav-icon";
import {
	createPluginPermissionApi,
	hasPluginPermission,
	noopDisposable,
	warnSkippedPluginContribution,
} from "./plugin-permissions";
import { pluginRendererCapabilityHost } from "./plugin-renderer-capability-host";
import { logPluginRuntimeError, logPluginRuntimeWarn } from "./plugin-runtime-log";
import { isValidWorkspaceViewId, normalizePluginNavBadge, WORKSPACE_VIEW_ID_PATTERN } from "./workspace-view-registry";

export interface CreatePluginWorkspaceViewApiOptions {
	plugin: InstalledPlugin;
	workspaceViews: ResolvedPluginWorkspaceViewContribution[];
	onChanged: () => void;
	disposers: Array<() => void>;
	capabilitySessionId: string;
}

export function createPluginWorkspaceViewApi({
	plugin,
	workspaceViews,
	onChanged,
	disposers,
	capabilitySessionId,
}: CreatePluginWorkspaceViewApiOptions): Pick<
	PluginContext["ui"],
	"registerWorkspaceView" | "openWorkspaceView" | "setWorkspaceViewBadge" | "setWorkspaceViewHeader"
> {
	/** 撤下某个视图的页头接管（视图注销、插件卸载或插件显式传 null 时）。 */
	const clearWorkspaceViewHeader = (viewId: string): void => {
		const store = getDefaultStore();
		const key = workspaceViewHeaderKey(plugin.id, viewId);
		const current = store.get(pluginWorkspaceViewHeadersAtom);
		if (!(key in current)) return;
		const next = { ...current };
		delete next[key];
		store.set(pluginWorkspaceViewHeadersAtom, next);
	};

	/**
	 * 工作区视图与其它插槽不同：它是**整页 surface**，由 `/workspace/$pluginId/$viewId`
	 * 路由挂载，并在侧边栏占一个可 pin / 可排序的导航位。因此 id 必须能安全进 URL，
	 * label 必须存在（导航项没有 fallback 文案可用）。
	 */
	const registerWorkspaceView = (contribution: PluginWorkspaceViewContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.workspace-view")) {
			warnSkippedPluginContribution(plugin, "ui.slot.workspace-view", "workspace view");
			return noopDisposable;
		}
		const viewId = typeof contribution.id === "string" ? contribution.id.trim() : "";
		if (!isValidWorkspaceViewId(viewId)) {
			throw new Error(
				`Workspace view id must match ${WORKSPACE_VIEW_ID_PATTERN.source} (got ${JSON.stringify(contribution.id)})`,
			);
		}
		const label = typeof contribution.label === "string" ? contribution.label.trim() : "";
		if (label.length === 0) {
			throw new Error("Workspace view label is required");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("Workspace view component is invalid");
		}
		if (workspaceViews.some((view) => view.id === viewId)) {
			throw new Error(`Workspace view id already registered: ${viewId}`);
		}
		// 角标认不出就当没有：它是导航项上的装饰，不该让整个视图注册失败。
		const badge = normalizePluginNavBadge(contribution.badge);
		// 未声明图标时回落到插件自己的品牌图标（与活动 Tab 一致），而不是所有插件
		// 共用一个通用 widget 图标。缺省按主题前景色 mask 成单色，与内置导航项一致；
		// `iconTint: false` 保留原图色彩（宿主同时给出 mask class，供不认 iconUrl 的主题回落）。
		const tint = contribution.iconTint !== false;
		const resolvedIcon = resolveNavIcon(contribution.icon, tint) ?? resolveNavIcon(plugin.iconUrl, tint);
		const normalized: ResolvedPluginWorkspaceViewContribution = {
			id: viewId,
			label,
			component: contribution.component,
			...(resolvedIcon ? { icon: resolvedIcon.className } : {}),
			...(resolvedIcon?.imageUrl ? { iconUrl: resolvedIcon.imageUrl } : {}),
			...(typeof contribution.description === "string" && contribution.description.trim()
				? { description: contribution.description.trim() }
				: {}),
			...(badge ? { badge } : {}),
			navOrder: Number.isFinite(contribution.navOrder) ? Number(contribution.navOrder) : 0,
			// 只有显式 false 才退出侧边栏：缺省占位保持既有插件的行为不变。
			sidebar: contribution.sidebar !== false,
		};
		workspaceViews.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = workspaceViews.findIndex((view) => view.id === normalized.id);
				if (index >= 0) workspaceViews.splice(index, 1);
				resolvedIcon?.release();
				// 视图没了，它接管的页头也必须跟着撤，否则宿主页头会一直挂着
				// 一个指向已卸载组件的节点。
				clearWorkspaceViewHeader(normalized.id);
				onChanged();
			},
		};
	};

	const openWorkspaceView = (viewId: string): void => {
		createPluginPermissionApi(plugin).require("ui.slot.workspace-view");
		const id = typeof viewId === "string" ? viewId.trim() : "";
		if (!workspaceViews.some((view) => view.id === id)) {
			logPluginRuntimeWarn("workspace view open skipped", {
				pluginId: plugin.id,
				pluginVersion: plugin.activeVersion,
				capabilitySessionId,
				stage: "open-workspace-view",
				workspaceViewId: id || "(invalid)",
				reason: "unknown-view",
			});
			return;
		}
		void pluginRendererCapabilityHost.openWorkspaceView(capabilitySessionId, id).catch((error: unknown) => {
			logPluginRuntimeError(
				"workspace view open failed",
				{
					pluginId: plugin.id,
					pluginVersion: plugin.activeVersion,
					capabilitySessionId,
					stage: "open-workspace-view",
					workspaceViewId: id,
				},
				error,
			);
		});
	};

	const setWorkspaceViewBadge = (viewId: string, badge: PluginNavBadge | null): void => {
		createPluginPermissionApi(plugin).require("ui.slot.workspace-view");
		const id = typeof viewId === "string" ? viewId.trim() : "";
		const view = workspaceViews.find((candidate) => candidate.id === id);
		if (!view) {
			logPluginRuntimeWarn("workspace view badge update skipped", {
				pluginId: plugin.id,
				pluginVersion: plugin.activeVersion,
				capabilitySessionId,
				stage: "set-workspace-view-badge",
				workspaceViewId: id || "(invalid)",
				reason: "unknown-view",
			});
			return;
		}
		const next = badge === null ? undefined : normalizePluginNavBadge(badge);
		// 原地改注册项：重新注册会让整个整页 surface 重挂载，未读数变一下就丢掉
		// 视图内部状态。onChanged 只重新发布注册表快照。
		if (next) view.badge = next;
		else delete view.badge;
		onChanged();
	};

	const setWorkspaceViewHeader = (viewId: string, header: PluginWorkspaceViewHeader | null): void => {
		createPluginPermissionApi(plugin).require("ui.slot.workspace-view");
		const id = typeof viewId === "string" ? viewId.trim() : "";
		if (!workspaceViews.some((view) => view.id === id)) {
			logPluginRuntimeWarn("workspace view header update skipped", {
				pluginId: plugin.id,
				pluginVersion: plugin.activeVersion,
				capabilitySessionId,
				stage: "set-workspace-view-header",
				workspaceViewId: id || "(invalid)",
				reason: "unknown-view",
			});
			return;
		}
		// 页头是每次状态变化都会重写的高频接口：认不出的入参当「撤下接管」处理，
		// 而不是抛错——插件视图正在渲染中，一个坏值不该把整页打成错误态。
		if (header === null || header === undefined || typeof header !== "object") {
			clearWorkspaceViewHeader(id);
			return;
		}
		const title = typeof header.title === "string" ? header.title.trim() : "";
		const store = getDefaultStore();
		store.set(pluginWorkspaceViewHeadersAtom, {
			...store.get(pluginWorkspaceViewHeadersAtom),
			[workspaceViewHeaderKey(plugin.id, id)]: {
				pluginId: plugin.id,
				viewId: id,
				...(title ? { title } : {}),
				...(header.hideTitle === true ? { hideTitle: true } : {}),
				...(header.immersive === true ? { immersive: true } : {}),
				...(header.left != null ? { left: header.left } : {}),
				...(header.right != null ? { right: header.right } : {}),
			},
		});
	};

	// 插件整体卸载/重载时注册项是被整表清空的（不逐个走 dispose），页头接管必须
	// 在这里兜底撤下，否则重载后的宿主页头会留着上一份已失效的节点。
	disposers.push(() => {
		const store = getDefaultStore();
		const current = store.get(pluginWorkspaceViewHeadersAtom);
		const next = Object.fromEntries(Object.entries(current).filter(([, entry]) => entry.pluginId !== plugin.id));
		if (Object.keys(next).length !== Object.keys(current).length) {
			store.set(pluginWorkspaceViewHeadersAtom, next);
		}
	});

	return {
		registerWorkspaceView,
		openWorkspaceView,
		setWorkspaceViewBadge,
		setWorkspaceViewHeader,
	};
}
