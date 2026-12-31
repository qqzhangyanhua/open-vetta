import { getDefaultStore } from "jotai";
import { useEffect, useRef, useState, useSyncExternalStore, type JSX, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { reloadExternalInvocationOrigins } from "@shared/hooks/useExternalInvocationOrigins";
import { ipcErrorReason } from "@shared/lib/ipc-error";
import {
	activeSessionAtom,
	bumpExternalInvocationAgentsVersion,
	type CachedExternalAgentItem,
	conversationBucketCwd,
	defaultConversationCwdAtom,
	estimateExternalTerminalSize,
	getCachedExternalAgents,
	readCachedExternalAgents,
	recordOptimisticSessionExternalAgent,
	sessionExternalAgentsAtom,
	sessionsMapAtom,
	showToast,
	upsertLocalSession,
} from "@shared/store/atoms";
import {
	clearExternalHistoryResume,
	externalHistoryResumeFor,
	subscribeExternalHistoryResume,
} from "@shared/store/external-history-resume";
import {
	externalRecipientFor,
	externalRecipientVersion,
	rememberExternalRecipient,
	subscribeExternalRecipient,
} from "@shared/store/external-recipient";
import type { ProgramStatusFacet } from "@/shared/program-status";
import {
	type ExternalWorkingCopyUnavailableReason,
	readExternalWorkingCopyUnavailable,
} from "../../../../../shared/external-working-copy";
import { externalAgentLabel } from "./external-agent-label";
import {
	SessionExternalInvocationView,
	type ExternalInvocationCardModel,
	type ExternalInvocationAgentOption,
	type ExternalInvocationImage,
} from "./SessionExternalInvocationView";

const externalInvocationStatusKey = {
	queued: "externalInvocation.status.queued",
	running: "externalInvocation.status.running",
	completed: "externalInvocation.status.completed",
	failed: "externalInvocation.status.failed",
	interruptedUser: "externalInvocation.status.interruptedUser",
	interruptedAppExit: "externalInvocation.status.interruptedAppExit",
	interruptedCancelled: "externalInvocation.status.interruptedCancelled",
} as const;

const workingCopyUnavailableKey = {
	"no-cheap-clone": "externalInvocation.workingCopy.unavailable.noCheapClone",
	"git-unavailable": "externalInvocation.workingCopy.unavailable.gitUnavailable",
	"unborn-repository": "externalInvocation.workingCopy.unavailable.unbornRepository",
	"copies-inside-directory": "externalInvocation.workingCopy.unavailable.copiesInsideDirectory",
} as const satisfies Record<ExternalWorkingCopyUnavailableReason, string>;

export interface ExternalInvocationClientEvent {
	readonly type:
		| "running"
		| "queued"
		| "completed"
		| "failed"
		| "interrupted"
		| "output"
		| "truncated"
		| "program-status";
	readonly invocationId: string;
	readonly prompt?: string;
	readonly agentId?: string;
	readonly processForm?: "one-shot" | "interactive";
	readonly exitCode?: number | null;
	readonly reason?: "user" | "app-exit" | "cancelled" | string;
	readonly message?: string;
	readonly chunk?: string;
	readonly discardedBytes?: number;
	readonly ordinal?: number;
	readonly externalSessionId?: string | null;
	readonly startedAt?: string;
	readonly facet?: ProgramStatusFacet | null;
	/** penguin 用工具交出去的调用（ADR-0199）。 */
	readonly delegation?: { readonly toolCallId: string };
	/** 在独立工作副本里运行的调用（ADR-0200）。 */
	readonly workingCopyId?: string;
}

export interface ExternalInvocationClient {
	listAgents(): Promise<readonly { id: string; label: string; processForm?: "one-shot" | "interactive" }[]>;
	start(request: {
		sessionId: string;
		cwd: string;
		prompt: string;
		agentId: string;
		referencedPaths?: readonly string[];
		externalSessionId?: string | null;
		newSession?: boolean;
		historyResume?: { readonly externalSessionId: string; readonly cwd: string; readonly title?: string };
		/** 在会话目录的独立工作副本里运行（ADR-0200）。 */
		isolated?: boolean;
		cols?: number;
		rows?: number;
	}): Promise<{ invocationId: string; workingCopy?: { readonly id: string; readonly cwd: string } }>;
	subscribe(sessionId: string, listener: (event: ExternalInvocationClientEvent) => void): () => void;
	subscribeRunning?(listener: (sessionIds: readonly string[]) => void): () => void;
	stop?(invocationId: string): void;
	writeInput?(invocationId: string, data: string): void;
}

function previousAgentId(cards: readonly ExternalInvocationCardModel[], invocationId: string): string {
	return cards.find((card) => card.invocationId === invocationId)?.agentId ?? "";
}

export function applyExternalInvocationEvent(
	cards: readonly ExternalInvocationCardModel[],
	event: ExternalInvocationClientEvent,
	agentLabel: string,
	statusLabel: (status: keyof typeof externalInvocationStatusKey) => string,
): readonly ExternalInvocationCardModel[] {
	if (event.type === "output" || event.type === "truncated" || event.type === "program-status") return cards;
	if (event.type === "interrupted") {
		const status =
			event.reason === "app-exit"
				? "interruptedAppExit"
				: event.reason === "cancelled"
					? "interruptedCancelled"
					: "interruptedUser";
		const next = {
			invocationId: event.invocationId,
			agentId: event.agentId ?? previousAgentId(cards, event.invocationId),
			agentLabel,
			prompt: event.prompt ?? "",
			statusLabel: statusLabel(status),
			exitCode: null,
			failureReason: null,
			ordinal: event.ordinal ?? 1,
			queued: false,
			live: false,
		};
		const previous = cards.find((card) => card.invocationId === event.invocationId);
		const nextCard = { ...next, ordinal: event.ordinal ?? previous?.ordinal ?? 1 };
		return previous
			? cards.map((card) => (card.invocationId === event.invocationId ? { ...card, ...nextCard } : card))
			: [...cards, nextCard];
	}
	if (event.type === "running" || event.type === "queued") {
		const status = event.type === "queued" ? "queued" : "running";
		return [
			...cards.filter((card) => card.invocationId !== event.invocationId),
			{
				invocationId: event.invocationId,
				agentId: event.agentId ?? "",
				agentLabel,
				prompt: event.prompt ?? "",
				statusLabel: statusLabel(status),
				exitCode: null,
				failureReason: null,
				ordinal: event.ordinal ?? 1,
				queued: event.type === "queued",
				live: event.type === "running",
			},
		];
	}
	const status = event.type === "failed" ? "failed" : "completed";
	return cards.map((card) =>
		card.invocationId === event.invocationId
				? {
					...card,
					statusLabel: statusLabel(status),
					exitCode: event.exitCode ?? null,
					failureReason: event.reason ?? null,
					queued: false,
					live: false,
				}
			: card,
	);
}

type DetectedAgentItem = CachedExternalAgentItem;

export function SessionExternalInvocationPage({
	session,
	client,
	prompt,
	onPromptChange,
	showPrompt,
	switcherOnly = false,
	allowQuickOpenTerminal = false,
	penguinTools,
	draftKey = null,
	images = [],
	onRemoveImage,
	referencedPaths = [],
	remote = false,
	skills = null,
	onRecipientChange,
	onSelectRecipient,
	onProcessFormChange,
	onViewInTerminal,
	onInvocationEvent,
	ensureSession,
	onBeforeLaunchInExistingSession,
	onBindSend,
	onHideComposer,
}: {
	readonly session: { sessionId: string; cwd: string } | null;
	readonly client: ExternalInvocationClient | null;
	readonly prompt: string;
	readonly onPromptChange: (value: string) => void;
	readonly showPrompt: boolean;
	readonly switcherOnly?: boolean;
	/** 输入栏模式下允许用户在空输入时一键直接打开交互式外部终端。 */
	readonly allowQuickOpenTerminal?: boolean;
	readonly penguinTools: ReactNode;
	readonly draftKey?: string | null;
	readonly images?: readonly ExternalInvocationImage[];
	readonly onRemoveImage?: (path: string) => void;
	readonly referencedPaths?: readonly string[];
	readonly remote?: boolean;
	readonly skills?: ReactNode;
	readonly onRecipientChange?: (recipientId: string) => void;
	/** 接收方切换时的拦截回调；返回 true 表示宿主已接管（例如新建独立会话），不再改写当前草稿接收方。 */
	readonly onSelectRecipient?: (agent: {
		readonly id: string;
		readonly label: string;
		readonly processForm?: "one-shot" | "interactive";
	}) => boolean;
	readonly onProcessFormChange?: (processForm: "one-shot" | "interactive" | undefined) => void;
	readonly onViewInTerminal?: (invocationId: string) => void;
	readonly onInvocationEvent?: (event: ExternalInvocationClientEvent) => void;
	readonly ensureSession?: () => Promise<{ sessionId: string; cwd: string } | null>;
	/**
	 * 在已有会话中发起外部调用前的拆分钩子；返回 true 表示宿主已改为在新建独立会话中发起，
	 * 不再复用到当前会话里。
	 */
	readonly onBeforeLaunchInExistingSession?: (request: {
		readonly agentId: string;
		readonly agentLabel: string;
		readonly prompt: string;
		readonly referencedPaths: readonly string[];
		readonly historyResume?: { readonly externalSessionId: string; readonly cwd: string; readonly title?: string };
		readonly explicitNewSession: boolean;
		readonly isolated?: boolean;
		readonly onRestorePrompt: (prompt: string) => void;
	}) => Promise<boolean> | boolean;
	readonly onBindSend?: (send: (() => void) | null) => void;
	readonly onHideComposer?: (hide: boolean) => void;
}): JSX.Element {
	const { t } = useTranslation("chat");
	const [detected, setDetected] = useState<readonly DetectedAgentItem[]>(() =>
		getCachedExternalAgents(client) ?? [],
	);
	const detectedRef = useRef(detected);
	detectedRef.current = detected;
	const historyResume = useSyncExternalStore(
		subscribeExternalHistoryResume,
		() => externalHistoryResumeFor(draftKey),
		() => null,
	);
	const recipientVersion = useSyncExternalStore(subscribeExternalRecipient, externalRecipientVersion, () => 0);
	const [recipientId, setRecipientId] = useState(() => externalRecipientFor(draftKey));
	useEffect(() => {
		setRecipientId(historyResume?.agentId ?? externalRecipientFor(draftKey));
	}, [draftKey, historyResume, recipientVersion]);
	useEffect(() => {
		onRecipientChange?.(recipientId);
	}, [onRecipientChange, recipientId]);
	useEffect(() => {
		onProcessFormChange?.(detected.find((agent) => agent.id === recipientId)?.processForm);
	}, [detected, onProcessFormChange, recipientId]);
	const [cards, setCards] = useState<readonly ExternalInvocationCardModel[]>([]);
	const [newSession, setNewSession] = useState(false);
	// 勾上后这一页之后的每次发送都开一份工作副本，直到取消勾选（ADR-0200）。
	const [isolated, setIsolated] = useState(false);
	const [resumeSessionId, setResumeSessionId] = useState<string | null>(null);
	const sessionId = session?.sessionId ?? null;
	const [resumeScope, setResumeScope] = useState(sessionId);
	if (resumeScope !== sessionId) {
		setResumeScope(sessionId);
		setResumeSessionId(null);
		setNewSession(false);
	}
	const [cardsSessionId, setCardsSessionId] = useState(sessionId);
	if (cardsSessionId !== sessionId) {
		setCardsSessionId(sessionId);
		setCards([]);
	}
	const agents: ExternalInvocationAgentOption[] = [
		{ id: "penguin", label: t("externalInvocation.agent.penguin") },
		...detected.map((agent) => ({
			id: agent.id,
			label: externalAgentLabel(agent.id, t) || agent.label,
			disabled: remote,
		})),
	];
	const recipient = agents.find((agent) => agent.id === recipientId) ?? agents[0];
	const recipientForm = detected.find((agent) => agent.id === recipientId)?.processForm;
	const terminalHosted = recipientForm !== "one-shot";
	const external = recipientId !== "penguin";
	const sendBlocked = images.length > 0 || remote || (!session && !ensureSession);
	// 续跑的外部会话记在原目录名下，换到副本里接不上；远程项目开不了本机副本。
	const isolationAvailable = external && !remote && !historyResume;
	const sendIsolated = isolated && isolationAvailable;
	const canStartNewSession = Boolean(historyResume || resumeSessionId) && !sendIsolated;
	const hideComposer =
		(detected.find((agent) => agent.id === recipientId)?.processForm === "interactive" || recipientId === "grok") &&
		cards.some((card) => card.live && card.agentId === recipientId) &&
		!newSession &&
		!sendIsolated;
	useEffect(() => {
		if (!client) {
			setDetected([]);
			return;
		}
		const cached = getCachedExternalAgents(client);
		if (cached) {
			setDetected(cached);
			return;
		}
		let cancelled = false;
		void readCachedExternalAgents(client)
			.then((agents) => {
				if (!cancelled) setDetected(agents);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [client]);

	const cwd = session?.cwd ?? null;
	useEffect(() => {
		if (!client || !sessionId || !cwd) return;
		return client.subscribe(sessionId, (event) => {
			// 委派和带副本的调用各开各的终端，不在用户那条线上：不续接、不生成这里的卡片。
			const ownLane = !event.delegation && !event.workingCopyId;
			if (event.externalSessionId && ownLane) setResumeSessionId(event.externalSessionId);
			if (
				!event.delegation &&
				(event.type === "completed" || event.type === "failed" || event.type === "interrupted")
			) {
				bumpExternalInvocationAgentsVersion();
				void reloadExternalInvocationOrigins();
			}
			const processForm =
				event.processForm ?? detectedRef.current.find((agent) => agent.id === event.agentId)?.processForm;
			const stamped = processForm ? { ...event, processForm } : event;
			// penguin 委派和独立副本终端不往用户自己的卡片流里加卡片。
			if (
				event.type === "output" ||
				event.type === "truncated" ||
				event.type === "program-status" ||
				!ownLane
			) {
				onInvocationEvent?.(stamped);
				return;
			}
			onInvocationEvent?.(stamped);
			const label = externalAgentLabel(event.agentId, t) || (recipient?.label ?? "");
			setCards((current) =>
				applyExternalInvocationEvent(current, event, label, (status) => t(externalInvocationStatusKey[status])),
			);
		});
	}, [client, cwd, recipient?.label, sessionId, t]);
	const startingRef = useRef(false);
	const launchExternalRef = useRef<(allowEmpty: boolean) => void>(() => {});
	launchExternalRef.current = (allowEmpty: boolean) => {
		if (!external || sendBlocked || !client || startingRef.current) return;
		const text = prompt.trim();
		if (!allowEmpty && text.length === 0) return;
		const store = getDefaultStore();
		const recordedForSession = session
			? store.get(sessionExternalAgentsAtom)?.get(session.sessionId)
			: undefined;
		const knownResumeId =
			resumeSessionId ??
			(recordedForSession?.agentId === recipientId ? recordedForSession.externalSessionId : null);
		const explicitNewSession = canStartNewSession && newSession;
		// 输入栏没有「开新会话」开关。没有正在续的外部会话时，这一发就是新终端。
		const opensNewTerminal = !showPrompt && !historyResume && !knownResumeId;
		const startNew = sendIsolated || opensNewTerminal || explicitNewSession;
		const bound = startNew ? null : historyResume;
		const resumeId = startNew ? null : knownResumeId;
		const agentLabel = recipient?.label ?? recipientId;
		if (text.length > 0) onPromptChange("");
		setNewSession(false);
		startingRef.current = true;
		void (async () => {
			try {
				if (session && onBeforeLaunchInExistingSession) {
					const handled = await onBeforeLaunchInExistingSession({
						agentId: recipientId,
						agentLabel,
						prompt: text,
						referencedPaths,
						...(bound
							? {
									historyResume: {
										externalSessionId: bound.externalSessionId,
										cwd: bound.cwd,
										...(text.length === 0 && bound.title.trim() ? { title: bound.title.trim() } : {}),
									},
								}
							: {}),
						explicitNewSession,
						...(sendIsolated ? { isolated: true } : {}),
						onRestorePrompt: onPromptChange,
					});
					if (handled) return;
				}
				const target = session ?? (await ensureSession?.()) ?? null;
				if (!target) {
					if (text.length > 0) onPromptChange(text);
					return;
				}
				const active = store.get(activeSessionAtom);
				const sessionPath = active?.runtimeId === target.sessionId ? active.sessionPath : "";
				const sessionCwd = active?.runtimeId === target.sessionId ? active.cwd : target.cwd;
				const optimisticLabel =
					text.replace(/\s+/g, " ").trim().slice(0, 80) ||
					bound?.title.replace(/\s+/g, " ").trim().slice(0, 80) ||
					agentLabel;
				recordOptimisticSessionExternalAgent(
					target.sessionId,
					recipientId,
					bound?.externalSessionId ?? resumeId,
					store,
				);
				if (sessionPath && optimisticLabel) {
					const bucketCwd = conversationBucketCwd(sessionCwd, store.get(defaultConversationCwdAtom));
					store.set(sessionsMapAtom, (prev) =>
						upsertLocalSession(prev, bucketCwd, {
							id: target.sessionId,
							path: sessionPath,
							cwd: sessionCwd,
							firstMessage: optimisticLabel,
							modifiedAt: Date.now(),
						}),
					);
				}
				const size = estimateExternalTerminalSize();
				const started = await client.start({
					sessionId: target.sessionId,
					cwd: bound?.cwd ?? target.cwd,
					prompt: text,
					agentId: recipientId,
					referencedPaths,
					externalSessionId: bound?.externalSessionId ?? resumeId,
					newSession: startNew,
					...(bound
						? {
								historyResume: {
									externalSessionId: bound.externalSessionId,
									cwd: bound.cwd,
									...(text.length === 0 && bound.title.trim() ? { title: bound.title.trim() } : {}),
								},
							}
						: {}),
					...(sendIsolated ? { isolated: true } : {}),
					...(size ? { cols: size.cols, rows: size.rows } : {}),
				});
				// 新会话页要先建会话再跳走，running 事件的订阅经常接不上。终端在 start 返回时就打开。
				const processForm = detectedRef.current.find((agent) => agent.id === recipientId)?.processForm;
				onInvocationEvent?.({
					type: "running",
					invocationId: started.invocationId,
					agentId: recipientId,
					prompt: text,
					processForm,
					externalSessionId: bound?.externalSessionId ?? resumeId,
					...(started.workingCopy ? { workingCopyId: started.workingCopy.id } : {}),
				});
			} catch (error) {
				if (text.length > 0) onPromptChange(text);
				const reason = sendIsolated ? readExternalWorkingCopyUnavailable(error) : null;
				showToast({
					variant: "error",
					message: sendIsolated
						? reason
							? t(workingCopyUnavailableKey[reason])
							: t("externalInvocation.workingCopy.openFailed", { message: ipcErrorReason(error) })
						: t("externalInvocation.startFailed", { agent: agentLabel }),
				});
			} finally {
				startingRef.current = false;
			}
		})();
	};
	useEffect(() => {
		onHideComposer?.(hideComposer);
		return () => onHideComposer?.(false);
	}, [hideComposer, onHideComposer]);
	useEffect(() => {
		if (hideComposer) {
			onBindSend?.(null);
			return () => onBindSend?.(null);
		}
		onBindSend?.(() => {
			launchExternalRef.current(false);
		});
		return () => onBindSend?.(null);
	}, [hideComposer, onBindSend]);

	const canQuickOpenTerminal =
		allowQuickOpenTerminal &&
		external &&
		terminalHosted &&
		!showPrompt &&
		!switcherOnly &&
		!hideComposer &&
		!historyResume &&
		prompt.trim().length === 0;

	return (
		<SessionExternalInvocationView
			model={{
				agents,
				recipientId,
				onRecipientChange: (next) => {
					const selectedAgent = agents.find((agent) => agent.id === next);
					const processForm = detected.find((agent) => agent.id === next)?.processForm;
					if (
						onSelectRecipient?.({
							id: next,
							label: selectedAgent?.label ?? next,
							processForm,
						})
					) {
						return;
					}
					rememberExternalRecipient(draftKey, next);
					setRecipientId(next);
				},
				placeholder: t(
					terminalHosted ? "externalInvocation.interactivePlaceholder" : "externalInvocation.placeholder",
					{ agent: recipient?.label ?? "" },
				),
				permissionNote: t("externalInvocation.permission", { agent: recipient?.label ?? "" }),
				sendLabel: t("externalInvocation.sendLabel", { agent: recipient?.label ?? "" }),
				prompt,
				onPromptChange,
				showPrompt,
				switcherOnly,
				hideComposer,
				onSend: () => {
					launchExternalRef.current(false);
				},
				onOpenTerminal: canQuickOpenTerminal ? () => launchExternalRef.current(true) : undefined,
				cards,
				onViewInTerminal,
				newSession,
				canStartNewSession,
				onNewSession: () => setNewSession((current) => !current),
				isolation: isolationAvailable ? { checked: isolated, onChange: setIsolated } : null,
				onCancel: (invocationId) => client?.stop?.(invocationId),
				historyResume: historyResume
					? {
							title: historyResume.title,
							directoryNote:
								historyResume.cwd === session?.cwd
									? null
									: t("externalInvocation.resume.directory", { directory: historyResume.cwd }),
						}
					: null,
				onDismissResume: () => clearExternalHistoryResume(draftKey),
				images,
				onRemoveImage: (path) => onRemoveImage?.(path),
				imageRejectedLabel: t("externalInvocation.imageRejected", { agent: recipient?.label ?? "" }),
				remoteNote: remote ? t("externalInvocation.remoteUnsupported") : null,
				sendBlocked,
			}}
			skills={skills}
			penguinTools={penguinTools}
		/>
	);
}
