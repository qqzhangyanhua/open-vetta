import { useOpenProjectSession } from "@shared/app-shell/session-open-context";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
	CompletedSessionsPageView,
	SessionOverviewPageView,
	type SessionOverviewTab,
	type SessionOverviewTabsView,
} from "@vetta-org/theme-ui/project";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useCompletedSessionsModel } from "../hooks/useCompletedSessionsModel";
import { useSessionOverviewModel } from "../hooks/useSessionOverviewModel";

/** 会话总览：`?view=completed` 是「已完成」，缺省是「进行中」。 */
export function SessionOverviewPage(): JSX.Element {
	const tabs = useSessionOverviewTabs();
	return tabs.value === "completed" ? <CompletedSessions tabs={tabs} /> : <ActiveSessions tabs={tabs} />;
}

function ActiveSessions({ tabs }: { readonly tabs: SessionOverviewTabsView }): JSX.Element {
	const onOpenSession = useOpenProjectSession();
	const model = useSessionOverviewModel(onOpenSession);
	return <SessionOverviewPageView {...model} tabs={tabs} />;
}

function CompletedSessions({ tabs }: { readonly tabs: SessionOverviewTabsView }): JSX.Element {
	const onOpenSession = useOpenProjectSession();
	const model = useCompletedSessionsModel(onOpenSession);
	return <CompletedSessionsPageView {...model} tabs={tabs} />;
}

function useSessionOverviewTabs(): SessionOverviewTabsView {
	const { t } = useTranslation("project");
	const navigate = useNavigate();
	const { view } = useSearch({ strict: false }) as { view?: string };
	const value: SessionOverviewTab = view === "completed" ? "completed" : "active";
	return useMemo(
		() => ({
			items: [
				{ key: "active", label: t("sessionOverview.tabs.active") },
				{ key: "completed", label: t("sessionOverview.tabs.completed") },
			],
			value,
			// 切页签替换当前历史：返回键回到进总览之前的页面，而不是在两个页签间来回。
			onChange: (tab: SessionOverviewTab) => {
				void navigate({ to: "/sessions", search: tab === "completed" ? { view: "completed" } : {}, replace: true });
			},
		}),
		[navigate, t, value],
	);
}
