import { PortsTabPanelView } from "@vetta-org/theme-ui/activity/PortsTabPanelView";
import type { JSX } from "react";
import { useLocalPortsTabPanelModel } from "../hooks/useLocalPortsTabPanelModel";
import { usePortsTabPanelModel } from "../hooks/usePortsTabPanelModel";
import { useRemoteProjectHostId } from "../hooks/useSshPortForwards";
import { useActivityWorkspace } from "../registry/context";
import { LocalPortsTabPanelView } from "./LocalPortsTabPanelView";

function RemotePortsTabPanel(): JSX.Element {
	const model = usePortsTabPanelModel();
	return <PortsTabPanelView {...model} />;
}

function LocalPortsTabPanel(): JSX.Element {
	const model = useLocalPortsTabPanelModel();
	return <LocalPortsTabPanelView {...model} />;
}

/**
 * 活动面板端口页：
 * - 远程项目：SSH 远端服务探测与端口转发；
 * - 本机项目 / Worktree：本机端口归属扫描、终端/外部智能体 URL 嗅探与一键内置浏览器预览。
 */
export function PortsTabPanel(): JSX.Element {
	const workspace = useActivityWorkspace();
	const hostId = useRemoteProjectHostId(workspace.cwd);
	return hostId ? <RemotePortsTabPanel /> : <LocalPortsTabPanel />;
}
