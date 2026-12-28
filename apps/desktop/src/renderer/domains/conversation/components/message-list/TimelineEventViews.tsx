import { CompactionBoundaryView } from "@vetta-org/theme-ui/chat/MessageBoundaryViews";
import { memo } from "react";
import { useTranslation } from "react-i18next";

export const CompactionBoundary = memo(function CompactionBoundary() {
	const { t } = useTranslation("chat");
	return <CompactionBoundaryView label={t("messageList.compactionBoundary")} />;
});
export const OmittedReasoningNote = memo(function OmittedReasoningNote({ count }: { readonly count: number }) {
	const { t } = useTranslation("chat");
	return <CompactionBoundaryView label={t("sessionViewer.omittedReasoning", { count })} />;
});
