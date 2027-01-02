import type { InstalledPlugin } from "@preload/api";
import { resolvePluginContributionIcon } from "@shared/lib/plugin-icon";
import { activeInputActionIdsAtom } from "@shared/store/atoms";
import type {
	Disposable,
	PluginAbilityDetailSlotContribution,
	PluginBottomPanelContribution,
	PluginCardRendererContribution,
	PluginComposerActionContribution,
	PluginContext,
	PluginFilePreviewContribution,
	PluginGlobalSlotContribution,
	PluginHeaderActionContribution,
	PluginHeaderActionSurface,
	PluginInputActionContribution,
	PluginNewSessionContextContribution,
	PluginToolCallSlotContribution,
	PluginTurnCardContribution,
} from "@vetta-org/plugin-sdk";
import { getDefaultStore } from "jotai";
import type { ComponentType } from "react";
import type { PluginAgentApiRegistration } from "./plugin-agent-context";
import type {
	PluginLocalContributions,
	ResolvedPluginBottomPanelContribution,
	ResolvedPluginComposerActionContribution,
	ResolvedPluginNewSessionContextContribution,
} from "./plugin-local-contributions";
import { createPluginNotify } from "./plugin-notify";
import {
	createPluginPermissionApi,
	hasPluginPermission,
	noopDisposable,
	warnSkippedPluginContribution,
} from "./plugin-permissions";
import { createPluginActivityTabApi } from "./plugin-ui-activity-tabs";
import { createPluginPreviewAndShellApi } from "./plugin-ui-preview-and-shell";
import { createPluginWorkspaceViewApi } from "./plugin-ui-workspace-views";

/** 顶栏动作能声明的页面；其余页面即使声明了也不会渲染。 */
const HEADER_ACTION_SURFACES = new Set<PluginHeaderActionSurface>(["conversation", "new-session"]);

export interface CreatePluginUiApiOptions {
	plugin: InstalledPlugin;
	contributions: PluginLocalContributions;
	onChanged: () => void;
	disposers: Array<() => void>;
	agentContributions: PluginAgentApiRegistration;
	capabilitySessionId: string;
	/**
	 * 插件的 `activate` 是否还没返回。activate 里的调用会随每次启动/热更新重放，
	 * 宿主据此区分「重放」与「用户或工具此刻要打开」。缺省视为已激活完毕。
	 */
	isActivating?: () => boolean;
}

export function createPluginUiApi({
	plugin,
	contributions,
	onChanged,
	disposers,
	agentContributions,
	capabilitySessionId,
	isActivating = () => false,
}: CreatePluginUiApiOptions): PluginContext["ui"] {
	const {
		slots,
		abilityDetailSlots,
		filePreviews,
		activityTabs,
		bottomPanels,
		inputActions,
		newSessionContexts,
		headerActions,
		composerActions,
		cardRenderers,
		toolCallSlots,
		turnCards,
		workspaceViews,
	} = contributions;

	const registerGlobalSlot = (contribution: PluginGlobalSlotContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.global")) {
			warnSkippedPluginContribution(plugin, "ui.slot.global", "global slot");
			return noopDisposable;
		}
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Global slot id is required");
		}
		const component = contribution.component as ComponentType;
		if (typeof component !== "function" && typeof component !== "object") {
			throw new Error("Global slot component is invalid");
		}
		const normalized = {
			id: `${plugin.id}:${contribution.id}`,
			component,
		};
		slots.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = slots.findIndex((slot) => slot.id === normalized.id);
				if (index >= 0) slots.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerAbilityDetailSlot = (contribution: PluginAbilityDetailSlotContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.ability-detail")) {
			warnSkippedPluginContribution(plugin, "ui.slot.ability-detail", "ability detail slot");
			return noopDisposable;
		}
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Ability detail slot id is required");
		}
		if (typeof contribution.abilityId !== "string" || contribution.abilityId.trim().length === 0) {
			throw new Error("Ability detail slot abilityId is required");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("Ability detail slot component is invalid");
		}
		const normalized: PluginAbilityDetailSlotContribution = {
			id: `${plugin.id}:${contribution.id.trim()}`,
			abilityId: contribution.abilityId.trim(),
			component: contribution.component,
		};
		abilityDetailSlots.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = abilityDetailSlots.indexOf(normalized);
				if (index >= 0) abilityDetailSlots.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerFilePreview = (contribution: PluginFilePreviewContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.file-preview")) {
			warnSkippedPluginContribution(plugin, "ui.slot.file-preview", "file preview");
			return noopDisposable;
		}
		const extensions = Array.isArray(contribution.extensions)
			? contribution.extensions.map((ext) => ext.trim().toLowerCase()).filter(Boolean)
			: [];
		if (extensions.length === 0) {
			throw new Error("File preview must declare at least one extension");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("File preview component is invalid");
		}
		const normalized: PluginFilePreviewContribution = { extensions, component: contribution.component };
		filePreviews.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = filePreviews.indexOf(normalized);
				if (index >= 0) filePreviews.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerBottomPanel = (contribution: PluginBottomPanelContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.bottom-panel")) {
			warnSkippedPluginContribution(plugin, "ui.slot.bottom-panel", "bottom panel");
			return noopDisposable;
		}
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Bottom panel id is required");
		}
		if (typeof contribution.label !== "string" || contribution.label.trim().length === 0) {
			throw new Error("Bottom panel label is required");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("Bottom panel component is invalid");
		}
		if (
			contribution.maxInstances !== undefined &&
			(!Number.isInteger(contribution.maxInstances) || contribution.maxInstances < 1)
		) {
			throw new Error("Bottom panel maxInstances must be a positive integer");
		}
		const normalized: ResolvedPluginBottomPanelContribution = {
			id: contribution.id,
			label: contribution.label,
			icon: resolvePluginContributionIcon(contribution.icon, plugin.iconUrl, "h-3.5 w-3.5"),
			component: contribution.component,
			scope_use: contribution.scope_use,
			order: contribution.order,
			maxInstances: contribution.maxInstances,
			terminalAccess: hasPluginPermission(plugin, "terminal.run"),
		};
		bottomPanels.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = bottomPanels.indexOf(normalized);
				if (index >= 0) bottomPanels.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerNewSessionContext = (contribution: PluginNewSessionContextContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.new-session-context")) {
			warnSkippedPluginContribution(plugin, "ui.slot.new-session-context", "new session context");
			return noopDisposable;
		}
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("New session context id is required");
		}
		if (typeof contribution.label !== "string" || contribution.label.trim().length === 0) {
			throw new Error("New session context label is required");
		}
		if (typeof contribution.render !== "function") {
			throw new Error("New session context render is invalid");
		}
		const activateWhen = contribution.activateWhen ?? {};
		if (!activateWhen.skills?.length && !activateWhen.mcpServers?.length) {
			// 旧插件只按团队或智能体激活：两者都已移除，这块上下文不会再命中，跳过而不是让插件激活失败。
			if ("teams" in activateWhen || "agents" in activateWhen) return noopDisposable;
			// 全空等于「任何新会话都上屏」，那不是上下文区该有的行为。
			throw new Error("New session context must declare at least one activation condition");
		}
		const normalized: ResolvedPluginNewSessionContextContribution = {
			id: `${plugin.id}:${contribution.id}`,
			label: contribution.label,
			icon: resolvePluginContributionIcon(contribution.icon, plugin.iconUrl),
			activateWhen,
			width: contribution.width === "wide" ? "wide" : "input",
			render: contribution.render,
			canReadDraft: hasPluginPermission(plugin, "conversation.draft.read"),
			...(plugin.iconUrl ? { pluginIconUrl: plugin.iconUrl } : {}),
		};
		newSessionContexts.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = newSessionContexts.findIndex((entry) => entry.id === normalized.id);
				if (index >= 0) newSessionContexts.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerHeaderAction = (contribution: PluginHeaderActionContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.header-action")) {
			warnSkippedPluginContribution(plugin, "ui.slot.header-action", "header action");
			return noopDisposable;
		}
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Header action id is required");
		}
		if (contribution.id.length > 64) {
			throw new Error("Header action id must be at most 64 characters");
		}
		if (headerActions.some((existing) => existing.id === contribution.id)) {
			throw new Error(`Header action id already registered: ${contribution.id}`);
		}
		if (typeof contribution.useAction !== "function") {
			throw new Error("Header action `useAction` must be a function (a React hook returning the action state)");
		}
		if (contribution.order !== undefined && !Number.isFinite(contribution.order)) {
			throw new Error("Header action order must be a finite number");
		}
		if (contribution.surfaces !== undefined) {
			if (
				!Array.isArray(contribution.surfaces) ||
				contribution.surfaces.some((surface) => !HEADER_ACTION_SURFACES.has(surface))
			) {
				throw new Error(`Header action surfaces must be an array of ${[...HEADER_ACTION_SURFACES].join(" | ")}`);
			}
		}
		if (contribution.pin !== undefined && contribution.pin !== "normal" && contribution.pin !== "prefer") {
			throw new Error('Header action pin must be "normal" or "prefer"');
		}
		const normalized: PluginHeaderActionContribution = {
			id: contribution.id,
			order: contribution.order,
			...(contribution.surfaces ? { surfaces: [...new Set(contribution.surfaces)] } : {}),
			...(contribution.pin === "prefer" ? { pin: "prefer" as const } : {}),
			useAction: contribution.useAction,
		};
		headerActions.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = headerActions.indexOf(normalized);
				if (index >= 0) headerActions.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerComposerAction = (contribution: PluginComposerActionContribution): Disposable => {
		if (!hasPluginPermission(plugin, "ui.slot.composer-action")) {
			warnSkippedPluginContribution(plugin, "ui.slot.composer-action", "composer action");
			return noopDisposable;
		}
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Composer action id is required");
		}
		if (contribution.id.length > 64) {
			throw new Error("Composer action id must be at most 64 characters");
		}
		if (composerActions.some((existing) => existing.id === contribution.id)) {
			throw new Error(`Composer action id already registered: ${contribution.id}`);
		}
		if (typeof contribution.useAction !== "function") {
			throw new Error("Composer action `useAction` must be a function (a React hook returning the action state)");
		}
		if (contribution.order !== undefined && !Number.isFinite(contribution.order)) {
			throw new Error("Composer action order must be a finite number");
		}
		if (contribution.surfaces !== undefined) {
			if (
				!Array.isArray(contribution.surfaces) ||
				contribution.surfaces.some((surface) => !HEADER_ACTION_SURFACES.has(surface))
			) {
				throw new Error(`Composer action surfaces must be an array of ${[...HEADER_ACTION_SURFACES].join(" | ")}`);
			}
		}
		const normalized: ResolvedPluginComposerActionContribution = {
			id: contribution.id,
			order: contribution.order,
			...(contribution.surfaces ? { surfaces: [...new Set(contribution.surfaces)] } : {}),
			useAction: contribution.useAction,
			canReadDraft: hasPluginPermission(plugin, "conversation.draft.read"),
			canWriteDraft: hasPluginPermission(plugin, "conversation.draft.write"),
		};
		composerActions.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = composerActions.indexOf(normalized);
				if (index >= 0) composerActions.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerInputAction = (contribution: PluginInputActionContribution): Disposable => {
		createPluginPermissionApi(plugin).require("ui.slot.input-action");
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Input action id is required");
		}
		if (typeof contribution.label !== "string" || contribution.label.trim().length === 0) {
			throw new Error("Input action label is required");
		}
		const userOnToggle = contribution.onToggle;
		const hardIsolation = contribution.hardIsolation === true;
		const namespacedId = `${plugin.id}:${contribution.id}`;
		if (hardIsolation) {
			// Register mode gate immediately so agent contributions stay stripped until toggle on (ADR-0041).
			void window.vetta.plugins.registerModeGate(plugin.id);
			// 会话恢复可能早于插件加载：若工作集已含本 action，立刻放行 contribution。
			if (getDefaultStore().get(activeInputActionIdsAtom).has(namespacedId)) {
				void window.vetta.plugins.setContributionMode(plugin.id, true);
			}
		}
		const normalized: PluginInputActionContribution = {
			id: namespacedId,
			label: contribution.label,
			icon: resolvePluginContributionIcon(contribution.icon, plugin.iconUrl),
			defaultActive: contribution.defaultActive,
			requiresActiveTool: contribution.requiresActiveTool,
			scope_use: contribution.scope_use,
			hardIsolation,
			onToggle: (active) => {
				const veto = userOnToggle?.(active);
				if (veto === false) return false;
				if (hardIsolation) {
					void window.vetta.plugins.setContributionMode(plugin.id, active);
				}
			},
			decoratePrompt: contribution.decoratePrompt,
		};
		inputActions.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = inputActions.findIndex((action) => action.id === normalized.id);
				if (index >= 0) inputActions.splice(index, 1);
				if (hardIsolation) {
					void window.vetta.plugins.setContributionMode(plugin.id, false);
				}
				onChanged();
			},
		};
	};

	const registerCardRenderer = (contribution: PluginCardRendererContribution): Disposable => {
		createPluginPermissionApi(plugin).require("ui.slot.message");
		if (typeof contribution.type !== "string" || contribution.type.trim().length === 0) {
			throw new Error("Card renderer type is required");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("Card renderer component is invalid");
		}
		// The `type` is the plugin-owned, globally-unique key both the renderer and
		// the descriptor (from a tool's details.cards) agree on — NOT namespaced by
		// the host, unlike slot ids. The plugin is responsible for uniqueness.
		const normalized: PluginCardRendererContribution = {
			type: contribution.type,
			component: contribution.component,
			title: contribution.title,
			icon: resolvePluginContributionIcon(contribution.icon, plugin.iconUrl),
			pendingFor: contribution.pendingFor,
		};
		cardRenderers.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = cardRenderers.findIndex((renderer) => renderer.type === normalized.type);
				if (index >= 0) cardRenderers.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerToolCallSlot = (contribution: PluginToolCallSlotContribution): Disposable => {
		createPluginPermissionApi(plugin).require("ui.slot.tool-call");
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Tool-call slot id is required");
		}
		if (typeof contribution.toolName !== "string" || contribution.toolName.trim().length === 0) {
			throw new Error("Tool-call slot toolName is required");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("Tool-call slot component is invalid");
		}
		const normalized: PluginToolCallSlotContribution = {
			id: `${plugin.id}:${contribution.id}`,
			toolName: contribution.toolName.trim(),
			component: contribution.component,
		};
		toolCallSlots.push(normalized);
		agentContributions.onToolCallSlotRegistered(normalized.toolName);
		onChanged();
		return {
			dispose: () => {
				const index = toolCallSlots.findIndex((slot) => slot.id === normalized.id);
				if (index >= 0) toolCallSlots.splice(index, 1);
				onChanged();
			},
		};
	};

	const registerTurnCard = (contribution: PluginTurnCardContribution): Disposable => {
		createPluginPermissionApi(plugin).require("ui.slot.turn-card");
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Turn card id is required");
		}
		if (typeof contribution.component !== "function" && typeof contribution.component !== "object") {
			throw new Error("Turn card component is invalid");
		}
		const normalized: PluginTurnCardContribution = {
			id: `${plugin.id}:${contribution.id}`,
			component: contribution.component,
			scope_use: contribution.scope_use,
		};
		turnCards.push(normalized);
		onChanged();
		return {
			dispose: () => {
				const index = turnCards.findIndex((card) => card.id === normalized.id);
				if (index >= 0) turnCards.splice(index, 1);
				onChanged();
			},
		};
	};

	const activityTabApi = createPluginActivityTabApi({
		plugin,
		activityTabs,
		onChanged,
		capabilitySessionId,
		isActivating,
	});
	const workspaceViewApi = createPluginWorkspaceViewApi({
		plugin,
		workspaceViews,
		onChanged,
		disposers,
		capabilitySessionId,
	});
	const previewAndShellApi = createPluginPreviewAndShellApi({ plugin, disposers });
	const notify = createPluginNotify(plugin, capabilitySessionId);

	return {
		registerGlobalSlot,
		registerAbilityDetailSlot,
		registerFilePreview,
		registerBottomPanel,
		registerInputAction,
		registerNewSessionContext,
		registerHeaderAction,
		registerComposerAction,
		registerCardRenderer,
		registerToolCallSlot,
		registerTurnCard,
		...activityTabApi,
		...workspaceViewApi,
		...previewAndShellApi,
		notify,
	};
}
