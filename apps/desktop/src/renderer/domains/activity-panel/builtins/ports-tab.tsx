import { backgroundTasksBySessionAtom, getBackgroundTasksForSession } from "@shared/store/atoms";
import { parseProjectLocation } from "@vetta/ssh-transport/project-uri";
import { useAtomValue } from "jotai";
import { type JSX, lazy, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useLocalAdvertisedUrls, useLocalProjectCwd } from "../hooks/useLocalAdvertisedUrls";
import { useRemoteProjectHostId, useSshPortForwards } from "../hooks/useSshPortForwards";
import { useActivityRuntimeIds, useActivityWorkspace } from "../registry/context";
import type { ActivityTabDefinition } from "../registry/types";
import { detectPortsInOutput } from "../services/detect-ports-in-output";
import { isLocalCwdInside } from "../services/local-path-scope";
import { collectRuntimeItems } from "../services/runtime-scope";

const PortsTabPanel = lazy(() =>
	import("../components/PortsTabPanel").then((module) => ({ default: module.PortsTabPanel })),
);

function PortsActivityTab(): JSX.Element {
	return <PortsTabPanel />;
}

export const portsTabDefinition: ActivityTabDefinition = {
	id: "ports",
	order: 25,
	removable: true,
	source: "builtin",
	useMeta: () => {
		const { t } = useTranslation("chat");
		const workspace = useActivityWorkspace();
		const hostId = useRemoteProjectHostId(workspace.cwd);
		const localCwd = useLocalProjectCwd(workspace.cwd);
		const forwards = useSshPortForwards(hostId);
		const advertisedUrls = useLocalAdvertisedUrls(localCwd);
		const runtimeIds = useActivityRuntimeIds();
		const backgroundTasksMap = useAtomValue(backgroundTasksBySessionAtom);

		const localDetectedCount = useMemo(() => {
			if (!localCwd) return 0;
			const ports = new Set<number>(advertisedUrls.map((item) => item.port));
			const tasks = collectRuntimeItems(runtimeIds, (runtimeId) =>
				getBackgroundTasksForSession(backgroundTasksMap, runtimeId),
			);
			for (const task of tasks) {
				const location = parseProjectLocation(task.cwd);
				if (location.kind !== "local" || !isLocalCwdInside(location.path, localCwd)) continue;
				for (const port of detectPortsInOutput(task.tail)) ports.add(port);
			}
			return ports.size;
		}, [advertisedUrls, backgroundTasksMap, localCwd, runtimeIds]);

		if (!hostId && !localCwd) return null;
		const badgeCount = hostId ? forwards.length : localDetectedCount;
		return {
			label: t("activityPanel.tabs.ports"),
			icon: "icon-[solar--link-round-linear]",
			badge: badgeCount || undefined,
		};
	},
	component: PortsActivityTab,
};
