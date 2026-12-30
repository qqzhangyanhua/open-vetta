import { activeSessionAtom, openUrlInActivityWorkspaceAtom } from "@shared/store/atoms";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect, useRef } from "react";

/**
 * 接收来自 `vetta host browser open <url>` 的本地 RPC 指令，
 * 在对应项目或当前活跃工作空间的活动面板内置浏览器中直接打开页面。
 */
export function useHostBrowserOpenSync(): void {
	const activeSession = useAtomValue(activeSessionAtom);
	const openUrlInWorkspace = useSetAtom(openUrlInActivityWorkspaceAtom);
	const activeCwdRef = useRef<string | null>(activeSession?.cwd ?? null);
	activeCwdRef.current = activeSession?.cwd ?? null;

	useEffect(() => {
		const subscribe = window.vetta?.shell?.onOpenWorkspaceBrowserUrl;
		if (!subscribe) return;
		return subscribe((payload) => {
			if (!payload?.url) return;
			const workspaceId = payload.workspaceId || activeCwdRef.current;
			if (!workspaceId) return;
			openUrlInWorkspace({ workspaceId, url: payload.url });
		});
	}, [openUrlInWorkspace]);
}
