import { useEffect, useRef, useState, useSyncExternalStore, type JSX, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { reloadExternalInvocationOrigins } from "@shared/hooks/useExternalInvocationOrigins";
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

export interface ExternalInvocationClientEvent {
	readonly type: "running" | "queued" | "completed" | "failed" | "interrupted" | "output" | "truncated";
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
		historyResume?: { readonly externalSessionId: string; readonly cwd: string };
	}): Promise<{ invocationId: string }>;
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
	if (event.type === "output" || event.type === "truncated") return cards;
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

type DetectedAgentItem = { id: string; label: string; processForm?: "one-shot" | "interactive" };

/** 按 client 实例缓存已探测的外部智能体：同一渲染进程切换会话或顶栏/输入栏切换时无需重复 IPC 闪烁。 */
const detectedAgentsByClient = new WeakMap<ExternalInvocationClient, readonly DetectedAgentItem[]>();
const pendingAgentsByClient = new WeakMap<ExternalInvocationClient, Promise<readonly DetectedAgentItem[]>>();

function readDetectedAgents(client: ExternalInvocationClient): Promise<readonly DetectedAgentItem[]> {
	const cached = detectedAgentsByClient.get(client);
	if (cached) return Promise.resolve(cached);
	const inFlight = pendingAgentsByClient.get(client);
	if (inFlight) return inFlight;
	const pending = client
		.listAgents()
		.then((agents) => {
			detectedAgentsByClient.set(client, agents);
			return agents;
		})
		.finally(() => {
			if (pendingAgentsByClient.get(client) === pending) pendingAgentsByClient.delete(client);
		});
	pendingAgentsByClient.set(client, pending);
	return pending;
}

export function SessionExternalInvocationPage({
	session,
	client,
	prompt,
	onPromptChange,
	showPrompt,
	switcherOnly = false,
	penguinTools,
	draftKey = null,
	images = [],
	onRemoveImage,
	referencedPaths = [],
	remote = false,
	skills = null,
	onRecipientChange,
	onProcessFormChange,
	onViewInTerminal,
	onInvocationEvent,
	ensureSession,
	onBindSend,
	onHideComposer,
}: {
	readonly session: { sessionId: string; cwd: string } | null;
	readonly client: ExternalInvocationClient | null;
	readonly prompt: string;
	readonly onPromptChange: (value: string) => void;
	readonly showPrompt: boolean;
	readonly switcherOnly?: boolean;
	readonly penguinTools: ReactNode;
	readonly draftKey?: string | null;
	readonly images?: readonly ExternalInvocationImage[];
	readonly onRemoveImage?: (path: string) => void;
	readonly referencedPaths?: readonly string[];
	readonly remote?: boolean;
	readonly skills?: ReactNode;
	readonly onRecipientChange?: (recipientId: string) => void;
	readonly onProcessFormChange?: (processForm: "one-shot" | "interactive" | undefined) => void;
	readonly onViewInTerminal?: (invocationId: string) => void;
	readonly onInvocationEvent?: (event: ExternalInvocationClientEvent) => void;
	readonly ensureSession?: () => Promise<{ sessionId: string; cwd: string } | null>;
	readonly onBindSend?: (send: (() => void) | null) => void;
	readonly onHideComposer?: (hide: boolean) => void;
}): JSX.Element {
	const { t } = useTranslation("chat");
	const [detected, setDetected] = useState<readonly DetectedAgentItem[]>(() =>
		client ? (detectedAgentsByClient.get(client) ?? []) : [],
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
	const canStartNewSession = Boolean(historyResume || resumeSessionId);
	const hideComposer =
		(detected.find((agent) => agent.id === recipientId)?.processForm === "interactive" || recipientId === "grok") &&
		cards.some((card) => card.live && card.agentId === recipientId) &&
		!newSession;
	useEffect(() => {
		if (!client) {
			setDetected([]);
			return;
		}
		const cached = detectedAgentsByClient.get(client);
		if (cached) {
			setDetected(cached);
			return;
		}
		let cancelled = false;
		void readDetectedAgents(client)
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
			if (event.externalSessionId) setResumeSessionId(event.externalSessionId);
			if (event.type === "completed" || event.type === "failed" || event.type === "interrupted") {
				void reloadExternalInvocationOrigins();
			}
			const processForm =
				event.processForm ?? detectedRef.current.find((agent) => agent.id === event.agentId)?.processForm;
			const stamped = processForm ? { ...event, processForm } : event;
			if (event.type === "output" || event.type === "truncated") {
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
	const sendNowRef = useRef<() => void>(() => {});
	sendNowRef.current = () => {
		if (!external || sendBlocked || !client || prompt.trim().length === 0) return;
		const text = prompt.trim();
		// 输入栏没有「开新会话」开关。没有正在续的外部会话时，这一发就是新终端。
		const opensNewTerminal = !showPrompt && !historyResume && !resumeSessionId;
		const startNew = opensNewTerminal || (canStartNewSession && newSession);
		const bound = startNew ? null : historyResume;
		const resumeId = startNew ? null : resumeSessionId;
		onPromptChange("");
		setNewSession(false);
		void (async () => {
			try {
				const target = session ?? (await ensureSession?.()) ?? null;
				if (!target) {
					onPromptChange(text);
					return;
				}
				const started = await client.start({
					sessionId: target.sessionId,
					cwd: bound?.cwd ?? target.cwd,
					prompt: text,
					agentId: recipientId,
					referencedPaths,
					externalSessionId: bound?.externalSessionId ?? resumeId,
					newSession: startNew,
					...(bound ? { historyResume: { externalSessionId: bound.externalSessionId, cwd: bound.cwd } } : {}),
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
				});
			} catch {
				onPromptChange(text);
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
			sendNowRef.current();
		});
		return () => onBindSend?.(null);
	}, [hideComposer, onBindSend]);

	return (
		<SessionExternalInvocationView
			model={{
				agents,
				recipientId,
				onRecipientChange: (next) => {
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
					sendNowRef.current();
				},
				cards,
				onViewInTerminal,
				newSession,
				canStartNewSession,
				onNewSession: () => setNewSession((current) => !current),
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
