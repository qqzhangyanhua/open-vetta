import type { JSX } from "react";
import { AgentAccountsSettingsView } from "./AgentAccountsSettingsView";
import { useAgentAccountsSettingsModel } from "./useAgentAccountsSettingsModel";

export function AgentAccountsSettings(): JSX.Element {
	const model = useAgentAccountsSettingsModel();
	return <AgentAccountsSettingsView model={model} />;
}
