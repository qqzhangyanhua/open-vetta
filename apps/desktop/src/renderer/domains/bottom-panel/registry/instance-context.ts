import { createContext, type ReactNode, useContext } from "react";
import type { BottomPanelHandle } from "./types";

const BottomPanelInstanceContext = createContext<BottomPanelHandle | null>(null);

export const BottomPanelInstanceProvider = BottomPanelInstanceContext.Provider;

const BottomPanelFillContext = createContext(false);

export const BottomPanelFillProvider = BottomPanelFillContext.Provider;

const BottomPanelCompactHeaderActionsContext = createContext<ReactNode | null>(null);

export const BottomPanelCompactHeaderActionsProvider = BottomPanelCompactHeaderActionsContext.Provider;

const BottomPanelScopeKeyContext = createContext("bottom-panel:unbound");

export const BottomPanelScopeKeyProvider = BottomPanelScopeKeyContext.Provider;

const BottomPanelWorkspaceIdContext = createContext<string | null>(null);

export const BottomPanelWorkspaceIdProvider = BottomPanelWorkspaceIdContext.Provider;

/** 当前底部面板的工作表面 key。加号菜单等面板外控件用来把操作写进同一份状态。 */
export function useBottomPanelScopeKey(): string {
	return useContext(BottomPanelScopeKeyContext);
}

/** 当前底部面板关联的活动工作区 id（如会话 cwd 或 Team 工作区 id）；未显式提供时为 null。 */
export function useBottomPanelWorkspaceId(): string | null {
	return useContext(BottomPanelWorkspaceIdContext);
}

/** 外部智能体铺满主区时为 true。 */
export function useBottomPanelFill(): boolean {
	return useContext(BottomPanelFillContext);
}

/**
 * 全屏单外部终端标签模式：叶子容器收起冗余的 Tab 条，把 `+ / 分屏 / 退出全屏 / 关闭`
 * 注入到外部终端状态栏右侧，合并成一条紧凑顶栏。非该模式时返回 `null`。
 */
export function useBottomPanelCompactHeaderActions(): ReactNode | null {
	return useContext(BottomPanelCompactHeaderActionsContext);
}

/**
 * 面板内容组件取自己的实例身份与控制面。
 * 在面板之外调用是接线错误，所以直接抛而不是返回 null——否则错误会以「改名没生效」
 * 这种难查的形式出现。
 */
export function useBottomPanelInstance(): BottomPanelHandle {
	const handle = useContext(BottomPanelInstanceContext);
	if (!handle) throw new Error("useBottomPanelInstance must be called inside a bottom panel tab");
	return handle;
}
