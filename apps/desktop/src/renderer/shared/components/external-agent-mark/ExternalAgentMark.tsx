import { AgentBrandIcon } from "@vetta-org/theme-ui/shared";
import type { JSX } from "react";

const MARK_CLASS = "size-3.5";

/** 智能体的产品标志（含内置 Vetta 与各外部 CLI）。没有对应图的不占位。 */
export function ExternalAgentMark({ agentId }: { readonly agentId: string }): JSX.Element | null {
	return <AgentBrandIcon agentId={agentId} className={MARK_CLASS} />;
}
