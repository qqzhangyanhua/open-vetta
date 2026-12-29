import { useOpenProjectSession } from "@shared/app-shell/session-open-context";
import { SessionOverviewPageView } from "@vetta-org/theme-ui/project";
import { useSessionOverviewModel } from "../hooks/useSessionOverviewModel";

export function SessionOverviewPage(): JSX.Element {
	const onOpenSession = useOpenProjectSession();
	const model = useSessionOverviewModel(onOpenSession);
	return <SessionOverviewPageView {...model} />;
}
