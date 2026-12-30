import type { AutomationDraft } from "../automation-draft";
import { useSchedulerTaskFieldsModel } from "../hooks/useSchedulerTaskFieldsModel";
import { SchedulerTaskFieldsView } from "./SchedulerTaskFieldsView";

export type { AutomationDraft } from "../automation-draft";

interface SchedulerTaskFieldsProps {
	value: AutomationDraft;
	onChange: (value: AutomationDraft) => void;
	taskId?: string | null;
	namePlaceholder?: string;
	showEnabled?: boolean;
	/** 插件与 Agent 的接口不含 Claw 发送与入站 Webhook，审批表单关掉这两项。 */
	showClaw?: boolean;
	showInboundWebhook?: boolean;
	promptMinHeight?: number;
}

export function SchedulerTaskFields({
	value,
	onChange,
	taskId = null,
	namePlaceholder,
	showEnabled = false,
	showClaw = true,
	showInboundWebhook = true,
	promptMinHeight = 120,
}: SchedulerTaskFieldsProps): JSX.Element {
	return (
		<SchedulerTaskFieldsView
			{...useSchedulerTaskFieldsModel({ namePlaceholder, onChange, value, showEnabled })}
			taskId={taskId}
			promptMinHeight={promptMinHeight}
			showClaw={showClaw}
			showInboundWebhook={showInboundWebhook}
		/>
	);
}
