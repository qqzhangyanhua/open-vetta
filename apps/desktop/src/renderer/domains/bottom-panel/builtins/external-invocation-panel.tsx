import { Button } from "@shared/components/ui/button";
import "@xterm/xterm/css/xterm.css";
import {
	bottomPanelStateAtomFamily,
	EXTERNAL_INVOCATION_COMPONENT_ID,
	type ExternalInvocationPanelPayload,
	findBottomPanelTab,
} from "@shared/store/atoms";
import { useAtomValue } from "jotai";
import { type JSX, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useBottomPanelFill, useBottomPanelInstance, useBottomPanelScopeKey } from "../registry/instance-context";
import {
	type AttachedExternalInvocationTerminal,
	attachExternalInvocationTerminal,
} from "./external-invocation-terminal-pool";
import type { BottomPanelBuiltin } from "./types";

export const EXTERNAL_INVOCATION_PANEL_ID = EXTERNAL_INVOCATION_COMPONENT_ID;

function readPayload(payload: unknown): ExternalInvocationPanelPayload | null {
	if (typeof payload !== "object" || payload === null || !("invocationId" in payload) || !("status" in payload)) {
		return null;
	}
	return payload as ExternalInvocationPanelPayload;
}

export function ExternalInvocationSurface(): JSX.Element {
	const { t } = useTranslation("chat");
	const handle = useBottomPanelInstance();
	const fill = useBottomPanelFill();
	const scopeKey = useBottomPanelScopeKey();
	const layout = useAtomValue(bottomPanelStateAtomFamily(scopeKey));
	const payload = readPayload(findBottomPanelTab(layout.root, handle.tabId)?.tab.payload);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const attachedRef = useRef<AttachedExternalInvocationTerminal | null>(null);
	const handleRef = useRef(handle);
	handleRef.current = handle;
	const status = payload?.status ?? "finished";
	const invocationId = payload?.invocationId;
	const sessionId = payload?.sessionId;
	const externalSessionId = payload?.externalSessionId;

	useEffect(() => {
		const agent = payload?.agentLabel || t("externalInvocation.panel");
		const project = payload?.projectLabel;
		handleRef.current.setMeta({
			label: project ? `${agent} · ${project}` : agent,
			status: status === "running" ? "active" : "idle",
		});
	}, [payload?.agentLabel, payload?.projectLabel, status, t]);

	useEffect(() => {
		if (status !== "running" || !invocationId) {
			handleRef.current.setCloseGuard(null);
			return;
		}
		handleRef.current.setCloseGuard(() => ({
			title: t("externalInvocation.closeConfirm.title"),
			message: t("externalInvocation.closeConfirm.message"),
			confirmLabel: t("externalInvocation.closeConfirm.confirm"),
			destructive: true,
		}));
		return () => handleRef.current.setCloseGuard(null);
	}, [invocationId, status, t]);

	useEffect(() => {
		const container = containerRef.current;
		const api = window.vetta?.externalInvocations;
		if (!container || !invocationId || !sessionId || !api) return;
		const attached = attachExternalInvocationTerminal({
			tabId: handle.tabId,
			sessionId,
			invocationId,
			externalSessionId,
			status,
			active: handle.active,
			container,
			api,
			formatSeparator: (ordinal, startedAt) =>
				t("externalInvocation.separator", {
					n: ordinal,
					time: startedAt,
					status: t("externalInvocation.status.running"),
				}),
			formatTruncated: (discardedBytes) => t("externalInvocation.truncated", { bytes: discardedBytes }),
		});
		attachedRef.current = attached;
		return () => {
			if (attachedRef.current === attached) attachedRef.current = null;
			attached.detach();
		};
	}, [handle.tabId, sessionId, t]);

	useEffect(() => {
		attachedRef.current?.update({
			invocationId,
			externalSessionId,
			status,
			active: handle.active,
		});
	}, [externalSessionId, handle.active, invocationId, status]);

	useEffect(() => {
		if (!handle.active) return;
		const frame = requestAnimationFrame(() => {
			attachedRef.current?.refit();
			if (fill && status === "running") attachedRef.current?.focus();
		});
		return () => cancelAnimationFrame(frame);
	}, [fill, handle.active, status]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			{fill ? null : (
				<p className="flex items-center gap-2 px-3 pt-1.5 text-[11px] text-muted-foreground">
					<span>{payload?.agentLabel || t("externalInvocation.panel")}</span>
					<span>{payload?.projectLabel}</span>
					<span>{status === "running" ? t("externalInvocation.status.running") : t("externalInvocation.status.completed")}</span>
				</p>
			)}
			<div ref={containerRef} className={fill ? "min-h-0 flex-1" : "min-h-0 flex-1 px-2 py-1.5"} />
			{fill ? null : (
				<Button
					variant="ghost"
					size="sm"
					className="self-start"
					disabled={status === "running"}
					onClick={() => attachedRef.current?.clear()}
				>
					{t("externalInvocation.clear")}
				</Button>
			)}
		</div>
	);
}

export const externalInvocationPanelBuiltin: BottomPanelBuiltin = {
	id: EXTERNAL_INVOCATION_PANEL_ID,
	order: 1,
	icon: "icon-[solar--monitor-linear]",
	labelKey: "externalInvocation.panel",
	omitFromAddMenu: true,
	component: ExternalInvocationSurface,
};
