import type { AutomationInboundWebhookStatus } from "@preload/api-types/scheduler";
import { Button } from "@vetta-org/ui";
import { Switch } from "@vetta-org/ui/switch";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AutomationTriggerMode } from "../../../../shared/automation";
import { FieldGroup, FieldRow } from "./AutomationFieldRows";

const COPIED_RESET_MS = 1_500;

export interface InboundWebhookTriggerSectionProps {
	readonly taskId?: string | null;
	readonly triggerMode: AutomationTriggerMode;
	readonly createEnabled: boolean;
	readonly onCreateEnabledChange: (enabled: boolean) => void;
}

function getInboundWebhookApi() {
	const scheduler = (window.vetta as Partial<typeof window.vetta> | undefined)?.scheduler;
	if (!scheduler?.getInboundWebhook) return undefined;
	return scheduler;
}

function buildCurlExample(url: string, secret: string): string {
	return `curl -X POST "${url}" -H "Authorization: Bearer ${secret}" -H "Content-Type: application/json" -d '{"event":"manual_ping"}'`;
}

export function InboundWebhookTriggerSection({
	taskId,
	triggerMode,
	createEnabled,
	onCreateEnabledChange,
}: InboundWebhookTriggerSectionProps): JSX.Element {
	const { t } = useTranslation("automation");
	const [status, setStatus] = useState<AutomationInboundWebhookStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [copiedTarget, setCopiedTarget] = useState<"url" | "secret" | "curl" | "rotated" | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current) clearTimeout(timerRef.current);
		};
	}, []);

	const markCopied = useCallback((kind: "url" | "secret" | "curl" | "rotated") => {
		setCopiedTarget(kind);
		if (timerRef.current) clearTimeout(timerRef.current);
		timerRef.current = setTimeout(() => {
			setCopiedTarget((current) => (current === kind ? null : current));
		}, COPIED_RESET_MS);
	}, []);

	useEffect(() => {
		if (!taskId) {
			setStatus(null);
			return;
		}
		const api = getInboundWebhookApi();
		if (!api) return;
		let cancelled = false;
		void api
			.getInboundWebhook(taskId)
			.then((next) => {
				if (!cancelled) setStatus(next);
			})
			.catch(() => {
				if (!cancelled) setStatus(null);
			});
		return () => {
			cancelled = true;
		};
	}, [taskId, triggerMode]);

	const toggleExistingEnabled = async (nextEnabled: boolean): Promise<void> => {
		if (!taskId) {
			onCreateEnabledChange(nextEnabled);
			return;
		}
		const api = getInboundWebhookApi();
		if (!api || busy) return;
		setBusy(true);
		try {
			const updated = await api.setInboundWebhookEnabled(taskId, nextEnabled);
			setStatus(updated);
		} finally {
			setBusy(false);
		}
	};

	const copyUrl = async (): Promise<void> => {
		if (!status?.url) return;
		await navigator.clipboard?.writeText(status.url);
		markCopied("url");
	};

	const copySecret = async (): Promise<void> => {
		if (!taskId) return;
		const api = getInboundWebhookApi();
		if (!api || busy) return;
		setBusy(true);
		try {
			const revealed = await api.revealInboundWebhookSecret(taskId);
			setStatus(revealed.status);
			await navigator.clipboard?.writeText(revealed.secret);
			markCopied("secret");
		} finally {
			setBusy(false);
		}
	};

	const copyCurl = async (): Promise<void> => {
		if (!taskId || !status?.url) return;
		const api = getInboundWebhookApi();
		if (!api || busy) return;
		setBusy(true);
		try {
			const revealed = await api.revealInboundWebhookSecret(taskId);
			setStatus(revealed.status);
			const url = revealed.status.url ?? status.url;
			await navigator.clipboard?.writeText(buildCurlExample(url, revealed.secret));
			markCopied("curl");
		} finally {
			setBusy(false);
		}
	};

	const rotateSecret = async (): Promise<void> => {
		if (!taskId) return;
		const api = getInboundWebhookApi();
		if (!api || busy) return;
		setBusy(true);
		try {
			const rotated = await api.rotateInboundWebhookSecret(taskId);
			setStatus(rotated.status);
			await navigator.clipboard?.writeText(rotated.secret);
			markCopied("rotated");
		} finally {
			setBusy(false);
		}
	};

	const isWebhookMode = triggerMode === "webhook";
	const effectiveEnabled = taskId
		? isWebhookMode || status?.enabled === true
		: isWebhookMode || createEnabled;

	return (
		<FieldGroup title={t("form.sectionInboundWebhook")}>
			<FieldRow
				label={t("form.inboundWebhook.enable")}
				hint={t("form.inboundWebhook.enableHint")}
			>
				<Switch
					checked={effectiveEnabled}
					disabled={busy || isWebhookMode}
					aria-label={t("form.inboundWebhook.enable")}
					onCheckedChange={(checked) => void toggleExistingEnabled(checked)}
				/>
			</FieldRow>

			{effectiveEnabled && !taskId && (
				<div className="px-4 py-2.5 text-[12px] text-muted-foreground">
					{t("form.inboundWebhook.createPendingHint")}
				</div>
			)}

			{effectiveEnabled && taskId && status?.url && (
				<>
					<FieldRow label={t("form.inboundWebhook.endpointLabel")} stacked>
						<div className="flex flex-wrap items-center gap-2">
							<code
								className="min-w-0 flex-1 truncate rounded-lg bg-muted px-2.5 py-1.5 font-mono text-[12px] text-foreground"
								title={status.url}
							>
								{status.url}
							</code>
							<Button
								type="button"
								variant="field"
								size="sm"
								onClick={() => void copyUrl()}
							>
								<span
									aria-hidden="true"
									className="icon-[solar--copy-linear] h-3.5 w-3.5 text-muted-foreground"
								/>
								{copiedTarget === "url"
									? t("form.inboundWebhook.copied")
									: t("form.inboundWebhook.copyUrl")}
							</Button>
						</div>
					</FieldRow>

					<FieldRow
						label={t("form.inboundWebhook.secretLabel")}
						hint={t("form.inboundWebhook.authHint")}
						stacked
					>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<code className="rounded-lg bg-muted px-2.5 py-1.5 font-mono text-[12px] text-foreground">
									{status.secretPreview ?? "••••••••"}
								</code>
								{status.triggerCount > 0 && (
									<span className="text-[11px] text-muted-foreground">
										{t("form.inboundWebhook.triggerStats", { count: status.triggerCount })}
									</span>
								)}
							</div>
							<div className="flex flex-wrap items-center gap-1.5">
								<Button
									type="button"
									variant="field"
									size="sm"
									disabled={busy}
									onClick={() => void copySecret()}
								>
									<span
										aria-hidden="true"
										className="icon-[solar--key-minimalistic-linear] h-3.5 w-3.5 text-muted-foreground"
									/>
									{copiedTarget === "secret"
										? t("form.inboundWebhook.copied")
										: t("form.inboundWebhook.copySecret")}
								</Button>
								<Button
									type="button"
									variant="field"
									size="sm"
									disabled={busy}
									onClick={() => void copyCurl()}
								>
									<span
										aria-hidden="true"
										className="icon-[solar--code-linear] h-3.5 w-3.5 text-muted-foreground"
									/>
									{copiedTarget === "curl"
										? t("form.inboundWebhook.copied")
										: t("form.inboundWebhook.copyCurl")}
								</Button>
								<Button
									type="button"
									variant="field"
									size="sm"
									disabled={busy}
									onClick={() => void rotateSecret()}
								>
									<span
										aria-hidden="true"
										className="icon-[solar--refresh-linear] h-3.5 w-3.5 text-muted-foreground"
									/>
									{copiedTarget === "rotated"
										? t("form.inboundWebhook.rotated")
										: t("form.inboundWebhook.rotateSecret")}
								</Button>
							</div>
						</div>
					</FieldRow>
				</>
			)}
		</FieldGroup>
	);
}
