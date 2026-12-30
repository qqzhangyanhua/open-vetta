import type { LocalAdvertisedUrl } from "@preload/api-types/local-ports";
import { parseProjectLocation } from "@vetta/ssh-transport/project-uri";
import { useEffect, useState } from "react";

/** 本机项目的本地路径；远程项目或空目录返回 null。 */
export function useLocalProjectCwd(cwd: string | null): string | null {
	if (!cwd) return null;
	const location = parseProjectLocation(cwd);
	return location.kind === "local" ? location.path : null;
}

/**
 * 订阅归属到当前本机项目/Worktree 的终端与外部智能体 URL 嗅探列表。
 * 事实源在主进程 `LocalPortsService`；宿主未挂载 `localPorts` 时安全退化为空列表。
 */
export function useLocalAdvertisedUrls(cwd: string | null): readonly LocalAdvertisedUrl[] {
	const [urls, setUrls] = useState<readonly LocalAdvertisedUrl[]>([]);

	useEffect(() => {
		const api = window.vetta?.localPorts;
		if (!cwd || !api) {
			setUrls([]);
			return;
		}
		let cancelled = false;
		const refresh = async (): Promise<void> => {
			try {
				const next = await api.listAdvertisedUrls(cwd);
				if (!cancelled) setUrls(next);
			} catch {
				if (!cancelled) setUrls([]);
			}
		};
		void refresh();
		const off = api.onAdvertisedUrlsChanged(() => void refresh());
		return () => {
			cancelled = true;
			off();
		};
	}, [cwd]);

	return urls;
}
