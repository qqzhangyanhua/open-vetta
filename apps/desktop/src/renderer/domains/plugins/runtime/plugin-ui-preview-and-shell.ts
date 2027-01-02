import type { InstalledPlugin } from "@preload/api";
import { readSidebarState, subscribeSidebarState } from "@shared/app-shell/sidebar-state";
import {
	activeInputActionIdsAtom,
	activeSessionAtom,
	type FilePreviewItem,
	filePreviewAtom,
	persistCurrentInputActionState,
	pluginInputActionsAtom,
	promptAttachmentAtom,
} from "@shared/store/atoms";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import type {
	Disposable,
	PluginContext,
	PluginImageRef,
	PluginPreviewFileRef,
	PluginPromptAttachment,
	PluginShortcutScopeContribution,
} from "@vetta-org/plugin-sdk";
import { getDefaultStore } from "jotai";
import QRCode from "qrcode";
import { activateInputActionIds } from "./plugin-input-action-state";
import { createPluginPermissionApi } from "./plugin-permissions";
import {
	assertPluginShortcutScopeKind,
	normalizePluginShortcutBindings,
	registerPluginShortcutScopeOnHost,
} from "./plugin-shortcut-scope";

export interface CreatePluginPreviewAndShellApiOptions {
	plugin: InstalledPlugin;
	disposers: Array<() => void>;
}

/**
 * 把插件递来的 `PluginPreviewFileRef` 归一化成全局预览 atom 认的 `FilePreviewItem`。
 * 预览器按 **name 的扩展名**分发渲染器（不是 mime），所以 name 是必须补齐的那一项：
 * 缺省时从本地路径的 basename 取，取不到才退到 mime 推导。
 */
function toFilePreviewItem(ref: PluginPreviewFileRef): FilePreviewItem {
	if (ref == null || typeof ref !== "object") {
		throw new Error("previewFile() requires a file reference object");
	}
	const path = typeof ref.path === "string" ? ref.path.trim() : "";
	const url = typeof ref.url === "string" ? ref.url.trim() : "";
	if (!path && !url) {
		throw new Error("previewFile() requires either a path or a url");
	}
	// 相对路径在渲染进程没有可靠的 base 可解析——与其让预览器弹一个含糊的读取失败，
	// 不如在边界上直接告诉插件它给错了。远程项目里的文件用 `ssh://<hostId>/<路径>` 标识，
	// 它同样是一个确定的位置：媒体协议与目录监听都认得它，拒掉只会让远端文件预览不了。
	if (path && !path.startsWith("/") && !/^[a-zA-Z]:[\\/]/.test(path) && !isSshProjectUri(path)) {
		throw new Error(`previewFile() requires an absolute path, got: ${path}`);
	}
	const declaredName = typeof ref.name === "string" ? ref.name.trim() : "";
	const basename = path ? (path.split(/[\\/]/).pop() ?? "") : "";
	const name = declaredName || basename || `preview.${(ref.mimeType ?? "").split("/")[1] ?? "bin"}`;
	return {
		name,
		...(path ? { path } : {}),
		...(url ? { url } : {}),
		...(ref.mimeType ? { mime: ref.mimeType } : {}),
		...(Number.isFinite(ref.size) ? { size: ref.size } : {}),
	};
}

export function createPluginPreviewAndShellApi({
	plugin,
	disposers,
}: CreatePluginPreviewAndShellApiOptions): Pick<
	PluginContext["ui"],
	| "createQrCode"
	| "registerShortcutScope"
	| "setPromptAttachment"
	| "previewImage"
	| "previewFile"
	| "captureRegion"
	| "copyImage"
	| "openExternal"
	| "getSidebarState"
	| "onSidebarStateChanged"
> {
	const registerShortcutScope = (contribution: PluginShortcutScopeContribution): Disposable => {
		createPluginPermissionApi(plugin).require("ui.shortcuts.register");
		if (typeof contribution.id !== "string" || contribution.id.trim().length === 0) {
			throw new Error("Shortcut scope id is required");
		}
		const kind = assertPluginShortcutScopeKind(contribution.kind);
		const bindingsSource = contribution.bindings;
		const resolveBindings = () => {
			const raw = typeof bindingsSource === "function" ? bindingsSource() : bindingsSource;
			return normalizePluginShortcutBindings(raw);
		};
		const dispose = registerPluginShortcutScopeOnHost({
			scopeId: `${plugin.id}:${contribution.id.trim()}`,
			kind,
			exclusive: contribution.exclusive === true,
			enabled: typeof contribution.enabled === "function" ? contribution.enabled : undefined,
			getBindings: resolveBindings,
		}).dispose;
		disposers.push(dispose);
		return { dispose };
	};

	const setPromptAttachment = (attachment: PluginPromptAttachment | null): void => {
		createPluginPermissionApi(plugin).require("ui.slot.input-action");
		const store = getDefaultStore();
		if (attachment === null) {
			if (store.get(promptAttachmentAtom)?.ownerPluginId === plugin.id) {
				store.set(promptAttachmentAtom, null);
			}
			return;
		}
		if (!attachment.id.trim() || !attachment.label.trim()) {
			throw new Error("Prompt attachment id and label are required");
		}
		// 逐条 label 由输入框直接渲染，先在边界上清掉空串/非字符串；清空后当作没给，
		// 回落到单条 label，而不是让输入框上出现一处空白。
		const labels = (attachment.labels ?? [])
			.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
			.map((entry) => entry.trim());
		store.set(promptAttachmentAtom, {
			...attachment,
			...(labels.length > 0 ? { labels } : { labels: undefined }),
			ownerPluginId: plugin.id,
			// 输入框上的徽标要认得出是谁挂的：插件自报的 iconify class 可有可无，
			// 原色品牌图标是每个插件都有的那一个。
			...(plugin.iconUrl ? { ownerPluginIconUrl: plugin.iconUrl } : {}),
		});
		// An attachment activates this plugin's input action so its hidden prompt
		// instructions are contributed to the next turn.
		const myActionIds = store
			.get(pluginInputActionsAtom)
			.filter((action) => action.pluginId === plugin.id)
			.map((action) => action.actionId);
		if (myActionIds.length > 0) {
			store.set(activeInputActionIdsAtom, (prev) => activateInputActionIds(prev, myActionIds));
			persistCurrentInputActionState(store.get(activeSessionAtom)?.sessionPath);
		}
	};

	const previewImage = (ref: PluginImageRef, group?: PluginImageRef[]): void => {
		createPluginPermissionApi(plugin).require("ui.slot.message");
		const toItem = (r: PluginImageRef) => {
			const ext = (r.mimeType ?? "image/png").split("/")[1] ?? "png";
			return { name: `${r.id}.${ext}`, url: r.url, kind: "image" as const, mime: r.mimeType };
		};
		// 提供图片组（且多于一张）时以图片组形态打开，起始定位到 ref；否则单图
		const images = (group ?? []).filter((r) => r.url);
		if (images.length > 1) {
			const index = Math.max(
				0,
				images.findIndex((r) => r.id === ref.id),
			);
			getDefaultStore().set(filePreviewAtom, { items: images.map(toItem), index });
		} else {
			getDefaultStore().set(filePreviewAtom, toItem(ref));
		}
	};

	const previewFile: PluginContext["ui"]["previewFile"] = (file, group) => {
		const refs = (group ?? []).length > 1 ? (group as PluginPreviewFileRef[]) : [file];
		// 权限按「实际递过来的是什么」决定，而不是按 API 名字：带本地路径等于让宿主去读
		// 磁盘上的文件，和 ctx.fs.readFile 同量级，所以要 fs.read；纯 URL 形态插件本来
		// 就能自己渲染，只是换宿主开灯箱，沿用 previewImage 的门。
		const permissions = createPluginPermissionApi(plugin);
		permissions.require(refs.some((ref) => ref?.path) ? "fs.read" : "ui.slot.message");
		const items = refs.map(toFilePreviewItem);
		const target = toFilePreviewItem(file);
		const store = getDefaultStore();
		if (items.length > 1) {
			// 起始定位按「同一个文件源」找，不按对象身份——插件很可能把组里的那一项重新
			// 构造一遍递进来，认身份会把起始位置悄悄退回第一张。
			const index = Math.max(
				0,
				items.findIndex((item) => (item.path ?? item.url) === (target.path ?? target.url)),
			);
			store.set(filePreviewAtom, { items, index });
		} else {
			store.set(filePreviewAtom, target);
		}
	};

	const captureRegion: PluginContext["ui"]["captureRegion"] = (rect, defaultFileName) => {
		createPluginPermissionApi(plugin).require("ui.slot.activity-tab");
		if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) {
			throw new Error("captureRegion() requires a finite rectangle with positive dimensions");
		}
		if (defaultFileName.trim().length === 0) {
			throw new Error("captureRegion() default file name is required");
		}
		return window.vetta.window.captureRegion(rect, defaultFileName);
	};

	const copyImage: PluginContext["ui"]["copyImage"] = (dataUrl) => {
		if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
			throw new Error("copyImage() requires a data:image/... URL");
		}
		return window.vetta.clipboard.writeImage(dataUrl);
	};

	const openExternal: PluginContext["ui"]["openExternal"] = async (url) => {
		createPluginPermissionApi(plugin).require("shell.openExternal");
		// 主进程还会再挡一次协议，这里先挡是为了给插件一条能读懂的错误——而不是
		// 让它拿到一个来自 IPC 深处的 "Unsupported external URL protocol"。
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			throw new Error(`openExternal() requires an absolute URL, got: ${String(url)}`);
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			throw new Error(`openExternal() only accepts http/https URLs, got: ${parsed.protocol}`);
		}
		await window.vetta.shell.openExternal(parsed.toString());
	};

	const onSidebarStateChanged: PluginContext["ui"]["onSidebarStateChanged"] = (listener) => {
		if (typeof listener !== "function") {
			throw new Error("onSidebarStateChanged() requires a listener function");
		}
		let unsubscribe = subscribeSidebarState(listener);
		// 插件忘了 dispose 时，失活也要把监听摘掉：热重载会反复激活，
		// 残留的监听器既跑在已卸载的插件上下文里，也会随重载次数线性堆积。
		const dispose = (): void => {
			unsubscribe();
			unsubscribe = () => {};
		};
		disposers.push(dispose);
		return { dispose };
	};

	return {
		createQrCode: (text) => {
			if (typeof text !== "string" || text.trim().length === 0) throw new Error("QR code text is required");
			return QRCode.toDataURL(text, { width: 280, margin: 1, errorCorrectionLevel: "M" });
		},
		registerShortcutScope,
		setPromptAttachment,
		previewImage,
		previewFile,
		captureRegion,
		copyImage,
		openExternal,
		getSidebarState: () => readSidebarState(),
		onSidebarStateChanged,
	};
}
