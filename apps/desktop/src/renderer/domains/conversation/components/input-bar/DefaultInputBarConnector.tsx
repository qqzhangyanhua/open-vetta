import { InputBarToolbar } from "./InputBarToolbarActions";
import { InputBarModelAction } from "./InputBarToolbar";
import { PluginComposerActions } from "./PluginComposerActions";
import { useBottomPanelPills } from "@domains/bottom-panel/hooks/useBottomPanelPills";
import { launchExternalAgentInNewSession } from "@shared/lib/launch-external-agent-session";
import { pathBasename, toVettaFileUrl } from "@shared/lib/utils";
import {
	activeSessionAtom,
	bottomPanelStateAtomFamily,
	browserCapturesAtom,
	chatMessagesAtom,
	currentScenarioAtom,
	sessionExternalAgentsAtom,
} from "@shared/store/atoms";
import type { InputBarContextMenuViewProps } from "@vetta-org/theme-ui/chat";
import { inputValueAtom, mentionedFilesAtom } from "@shared/store/atoms";
import { activeInputDraftKeyAtom } from "@shared/store/session-input-draft";
import {
	externalRecipientFor,
	externalRecipientVersion,
	rememberExternalRecipient,
	subscribeExternalRecipient,
} from "@shared/store/external-recipient";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { useAtomValue, useStore } from "jotai";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { externalAgentLabel } from "../external-invocation/external-agent-label";
import { openLiveExternalInvocation } from "../external-invocation/open-external-invocation-tab";
import { shouldForkExternalAgentSession } from "../external-invocation/recipient-surface";
import { SessionExternalInvocationPage } from "../external-invocation/SessionExternalInvocationPage";
import { useTranslation } from "react-i18next";
import { InputBar } from "../InputBar";
import type { ActiveActionCapsule } from "./ActiveActionCapsules";
import type {
	ConnectedInputBarProps,
	InputBarDrawerItem,
	InputBarGoalModel,
	InputBarModel,
	InputBarTodoModel,
} from "./types";
import { setExternalImagesBlocked } from "./editor/inputEditorHandle";
import { useInputBarAttachmentModel } from "./useInputBarAttachmentModel";
import { useInputBarContextMenuModel } from "./useInputBarContextMenuModel";
import {
	useInputBarDraftSource,
	useInputBarInteractionSource,
	useInputBarQueueSource,
	useInputBarSessionSource,
	useInputBarTodoSource,
} from "./useInputBarSources";
import { useInlinePromptSuggestion } from "./useInlinePromptSuggestion";
import { useInputBarTriggerModel } from "./useInputBarTriggerModel";
import { useSpeechInput } from "./useSpeechInput";
import { useSwarmComposer } from "@domains/swarm/useSwarmComposer";
import { useSessionDropZoneModel } from "../../hooks/useSessionDropZoneModel";
import { useInputActionBarModel } from "../useInputActionBarModel";
import { useDefaultContextRingModel } from "../../hooks/useContextRingModel";
import { useDefaultExecutionModeSelectorModel } from "../../hooks/useExecutionModeSelectorModel";
import { usePlanModeModel } from "../../hooks/usePlanModeModel";
import { useGoalModeModel } from "../../hooks/useGoalModeModel";
import { useSwarmSkillSendGate } from "../../hooks/useSwarmAvailability";

/** 普通 Chat 的默认配方；每项能力由独立 source/model 提供，其他 Connector 可自行取舍。 */
export const DefaultInputBarConnector = memo(function DefaultInputBarConnector(props: ConnectedInputBarProps): JSX.Element {
	const { t } = useTranslation("chat");
	const store = useStore();
	const session = useInputBarSessionSource(props.cwdOverride);
	const draft = useInputBarDraftSource();
	const inputValue = useAtomValue(inputValueAtom);
	const mentionedFiles = useAtomValue(mentionedFilesAtom);
	const draftKey = useAtomValue(activeInputDraftKeyAtom);
	const recipientVersion = useSyncExternalStore(subscribeExternalRecipient, externalRecipientVersion, () => 0);
	const storedRecipient = recipientVersion >= 0 ? externalRecipientFor(draftKey) : "penguin";
	const [externalRecipientId, setExternalRecipientId] = useState(storedRecipient);
	const [recipientForm, setRecipientForm] = useState<"one-shot" | "interactive" | undefined>();
	const [hideComposer, setHideComposer] = useState(false);
	const externalSendRef = useRef<(() => void) | null>(null);
	const bindExternalSend = useCallback((send: (() => void) | null) => {
		externalSendRef.current = send;
	}, []);
	useEffect(() => {
		setExternalRecipientId(storedRecipient);
	}, [storedRecipient]);
	useEffect(() => {
		if (externalRecipientId === "penguin") setHideComposer(false);
	}, [externalRecipientId]);
	useEffect(() => {
		const blocked = externalRecipientId !== "penguin";
		setExternalImagesBlocked(blocked);
		return () => setExternalImagesBlocked(false);
	}, [externalRecipientId]);
	const invocationStatus = useRef<Record<string, "running" | "finished">>({});
	const captures = useAtomValue(browserCapturesAtom);
	const runtimeId = session.activeSession?.runtimeId;
	const interactions = useInputBarInteractionSource(runtimeId);
	const inlineSuggestion = useInlinePromptSuggestion({
		runtimeId,
		hasSession: session.hasSession,
		isStreaming: session.isStreaming,
		placeholderVisible: session.placeholderVisible,
	});
	const firstSuggestion = inlineSuggestion.visible ? inlineSuggestion.suggestion : undefined;
	const queue = useInputBarQueueSource(runtimeId);
	const todoItems = useInputBarTodoSource(runtimeId);
	const currentScenario = useAtomValue(currentScenarioAtom);
	const goalMode = useGoalModeModel(props.startNewSessionGoal);
	const goalVisible =
		currentScenario === null || currentScenario === "conversation" || currentScenario === "project";
	const composingGoal = goalVisible && goalMode.composing;
	const actionBar = useInputActionBarModel(
		goalVisible && goalMode.canCompose
			? { active: composingGoal, onToggle: goalMode.onToggleCompose }
			: undefined,
	);
	const speechInput = useSpeechInput(session.hasSession);
	const executionModeModel = useDefaultExecutionModeSelectorModel();
	const planMode = usePlanModeModel();
	const contextUsageModel = useDefaultContextRingModel(true);
	const canSend = composingGoal
		? session.hasSession &&
			!session.isStreaming &&
			!session.isBlank &&
			!goalMode.busy &&
			externalRecipientId === "penguin"
		: session.hasSession &&
			!session.isStreaming &&
			(!session.isBlank || captures.length > 0 || Boolean(draft.appshotAttachment)) &&
			externalRecipientId === "penguin";
	const swarm = useSwarmComposer(runtimeId);
	const holdSwarmSkillDraft = useSwarmSkillSendGate(runtimeId, session.effectiveCwd || undefined);
	const handleSend = useCallback(
		async (overrideText?: string, context?: Parameters<ConnectedInputBarProps["onSend"]>[1]): Promise<void> => {
			if (composingGoal) {
				await goalMode.submitDraft(overrideText);
				return;
			}
			// A draft that names a worker goes to that worker, not the coordinator.
			if (overrideText === undefined && (await swarm.sendDirective())) return;
			if (overrideText === undefined && (await holdSwarmSkillDraft())) return;
			await props.onSend(overrideText, context);
		},
		[composingGoal, goalMode.submitDraft, holdSwarmSkillDraft, props.onSend, swarm.sendDirective],
	);
	const dropZone = useSessionDropZoneModel(session.effectiveCwd || undefined);
	const trigger = useInputBarTriggerModel({
		activeSession: session.activeSession,
		attentionDrawerTabId: interactions.sandboxPermission ? "sandbox-permission" : null,
		canSend: canSend,
		firstSuggestion: firstSuggestion,
		focusInputRequest: session.focusInputRequest,
		hasSession: session.hasSession,
		isEmpty: session.isBlank && captures.length === 0,
		isStreaming: session.isStreaming,
		onAbort: props.onAbort,
		onExpandedChange: props.onExpandedChange,
		onSend: handleSend,
		onAtItemSelect: swarm.selectAtItem,
	});
	const imageAttachments = useMemo(
		() => draft.imagePaths.map((path, index) => ({ path, name: pathBasename(path), url: toVettaFileUrl(path), label: t("inputBar.capsule.imageBadge", { index: index + 1 }) })),
		[draft.imagePaths, t],
	);
	const attachments = useInputBarAttachmentModel({
		activeRuntimeId: session.activeSession?.runtimeId,
		effectiveCwd: session.effectiveCwd,
		hasSession: session.hasSession,
		imageAttachments,
		setAppshotAttachment: draft.setAppshotAttachment,
		setFilePreview: draft.setFilePreview,
		setInputValue: draft.setInputValue,
		setMentionedFiles: draft.setMentionedFiles,
		setPendingMessageEdit: draft.setPendingMessageEdit,
		setPromptAttachment: draft.setPromptAttachment,
	});
	const contextMenuModel = useInputBarContextMenuModel({
		activeRuntimeId: session.activeSession?.runtimeId,
		hasSession: session.hasSession,
	});
	const activeActions = useMemo<ActiveActionCapsule[]>(
		() => [
			...actionBar.builtins
				.filter((builtin) => builtin.active)
				.map((builtin) => ({ id: builtin.id, label: builtin.label, icon: <span className={`${builtin.iconClass} h-3 w-3`} />, onToggle: builtin.onToggle })),
			...actionBar.items.filter((item) => item.active).map((item) => ({ id: item.id, label: item.label, icon: item.icon, onToggle: () => actionBar.actions.toggleItem(item.id) })),
		],
		[actionBar],
	);
	const hasCapsules = captures.length > 0 || imageAttachments.length > 0 || Boolean(draft.appshotAttachment) || Boolean(draft.pendingMessageEdit);
	const drawerItems = useMemo<InputBarDrawerItem[]>(() => {
		const items: InputBarDrawerItem[] = [];
		if (interactions.sandboxPermission) {
			items.push({ kind: "sandbox-permission", id: "sandbox-permission", label: t("inputBar.drawer.permissionLabel"), desc: t("inputBar.drawer.permissionDesc"), pulsing: true, request: interactions.sandboxPermission });
		}
		if (queue.items.length > 0 && session.activeSession) {
			const runtimeId = session.activeSession.runtimeId;
			items.push({ kind: "queue", id: "queue", label: t("inputBar.drawer.queueLabel"), desc: queue.paused ? t("inputBar.drawer.queuePausedDesc", { count: queue.items.length }) : t("inputBar.drawer.queueDesc", { count: queue.items.length }), pulsing: queue.paused, runtimeId, onSendNow: (id) => props.onSendQueued?.(runtimeId, id) });
		}
		return items;
	}, [props.onSendQueued, session.activeSession, queue.items.length, queue.paused, interactions.sandboxPermission, t]);
	const bottomPanelPills = useBottomPanelPills(props.workSurface ?? null);
	const todo = useMemo<InputBarTodoModel | null>(() => todoItems.length > 0 ? { items: todoItems, onOpenPanel: trigger.openTodoPanel } : null, [todoItems, trigger.openTodoPanel]);
	const goal = useMemo<InputBarGoalModel | null>(
		() =>
			goalVisible && goalMode.state
				? {
						state: goalMode.state,
						busy: goalMode.busy,
						onPause: goalMode.pause,
						onResume: goalMode.resume,
						onClear: goalMode.clear,
					}
				: null,
		[goalMode.busy, goalMode.clear, goalMode.pause, goalMode.resume, goalMode.state, goalVisible],
	);
	const defaultPlaceholders = useMemo(() => {
		const raw = t("inputBar.placeholder.defaults", { returnObjects: true });
		return (Array.isArray(raw) ? raw : []).filter((item): item is string => typeof item === "string" && item.length > 0);
	}, [t]);
	const placeholderModel = useMemo(() => {
		if (!session.hasSession) return { placeholderTexts: [t("inputBar.placeholder.noSession")], placeholderRotating: false };
		if (externalRecipientId !== "penguin") {
			const agent = externalAgentLabel(externalRecipientId, t) || externalRecipientId;
			const key =
				recipientForm === "one-shot"
					? "externalInvocation.placeholder"
					: "externalInvocation.interactivePlaceholder";
			return { placeholderTexts: [t(key, { agent })], placeholderRotating: false };
		}
		if (session.isStreaming) return { placeholderTexts: [t("inputBar.placeholder.thinking")], placeholderRotating: false };
		return { placeholderTexts: defaultPlaceholders, placeholderRotating: defaultPlaceholders.length > 1 };
	}, [defaultPlaceholders, externalRecipientId, recipientForm, session.hasSession, session.isStreaming, t]);
	const labels = useMemo<InputBarModel["labels"]>(() => ({
		capsule: { removeDefault: t("inputBar.capsule.removeDefault"), removeImage: t("inputBar.capsule.removeImage"), removeTooltip: (path) => t("inputBar.capsule.removeTooltip", { path }), activeGroup: (count) => t("inputBar.capsule.activeGroup", { count }) },
		permission: { deny: t("inputBar.permission.deny"), allow: t("inputBar.permission.allow"), allowSession: t("inputBar.permission.allowSession") },
		toolbar: { skills: t("inputBar.toolbar.skills"), addImage: t("inputBar.toolbar.addImage"), attachFile: t("inputBar.toolbar.attachFile"), queue: t("inputBar.drawer.queueLabel") },
	}), [t]);
	const contextMenu: InputBarContextMenuViewProps | null = contextMenuModel.contextMenu;

	const handleKeyDown = useCallback(
		(event: KeyboardEvent): boolean => {
			// `/`、`@` 菜单打开时 Tab / Esc 归菜单。
			if (!trigger.slashOpen && !trigger.atOpen && inlineSuggestion.handleKeyDown(event)) return true;
			return planMode.handleKeyDown(event);
		},
		[inlineSuggestion.handleKeyDown, planMode.handleKeyDown, trigger.atOpen, trigger.slashOpen],
	);

	const model: InputBarModel = {
		contentWidth: props.contentWidth ?? "compact",
		dropZone,
		isStreaming: session.isStreaming,
		sendPending: props.sendPending,
		cardDecor: props.cardDecor,
		pendingQuestion: interactions.pendingQuestion,
		pendingMcpElicitation: interactions.pendingMcpElicitation,
		pendingPlanReview: interactions.pendingPlanReview,
		imageAttachments,
		activeActions,
		appshotAttachment: draft.appshotAttachment,
		hasSession: session.hasSession,
		canSend: canSend,
		canSendExternally:
			externalRecipientId !== "penguin" &&
			!hideComposer &&
			inputValue.trim().length > 0 &&
			imageAttachments.length === 0 &&
			!isSshProjectUri(session.effectiveCwd) &&
			(Boolean(session.activeSession) || Boolean(props.onEnsureSession)) &&
			Boolean(window.vetta?.externalInvocations),
		isEmpty: session.isBlank && captures.length === 0,
		showPlaceholder: session.placeholderVisible,
		hasCapsules,
		effectiveCwd: session.effectiveCwd,
		placeholderTexts: placeholderModel.placeholderTexts,
		placeholderRotating: placeholderModel.placeholderRotating,
		isFocused: trigger.isFocused,
		commands: {
			inputActions: actionBar,
			slashOpen: trigger.slashOpen,
			slashVisible: trigger.slashVisible,
			slashFilter: trigger.slashFilter,
			atOpen: trigger.atOpen,
			atFilter: trigger.atFilter,
			atItems: swarm.atItems,
			onTriggerChange: trigger.handleTriggerChange,
			onSlashClose: trigger.handleSlashClose,
			onSlashSelect: trigger.handleSlashSelect,
			onConnectorSelect: trigger.handleConnectorSelect,
			onAtClose: trigger.handleAtClose,
			onAtSelect: trigger.handleAtSelect,
				onOpen: trigger.handlePlusClick,
				allowCompaction: Boolean(session.activeSession),
			},
		drawerItems,
		drawerActiveTab: trigger.drawerActiveTab,
		todo,
		goal,
		bottomPanelPills,
		speechInput: speechInput,
		hasPromptAttachment: Boolean(draft.promptAttachment),
		promptAttachmentIcon: draft.promptAttachment?.icon,
		promptAttachmentIconUrl: draft.promptAttachment?.ownerPluginIconUrl,
		promptAttachmentLabel: draft.promptAttachment?.label,
		promptAttachmentLabels: draft.promptAttachment?.labels ?? (draft.promptAttachment ? [draft.promptAttachment.label] : undefined),
		pendingMessageEdit: Boolean(draft.pendingMessageEdit),
		pendingEditHint: t(
			draft.pendingMessageEdit?.mode === "branch" ? "messageList.edit.pendingBranchHint" : "messageList.edit.pendingHint",
		),
		cancelPendingEditLabel: t("messageList.interrupt.cancel"),
		contextMenu,
		editor: { namespace: "chat-input", cwd: session.effectiveCwd || null },
		sendingExternally: externalRecipientId !== "penguin",
		externalInvocation: {
			session: session.activeSession ? { sessionId: session.activeSession.runtimeId, cwd: session.effectiveCwd } : null,
			client: window.vetta?.externalInvocations ?? null,
			prompt: inputValue,
			onPromptChange: draft.setInputValue,
			onRecipientChange: setExternalRecipientId,
			onProcessFormChange: setRecipientForm,
			draftKey,
			images: imageAttachments.map((image) => ({ path: image.path, name: image.name })),
			onRemoveImage: attachments.removeImage,
			referencedPaths: mentionedFiles.map((file) => file.path),
			remote: isSshProjectUri(session.effectiveCwd),
			ensureSession: props.onEnsureSession,
			recipientId: externalRecipientId,
			hideComposer,
			onHideComposer: setHideComposer,
			onBindSend: bindExternalSend,
			onEditorSend: () => externalSendRef.current?.(),
			onInvocationEvent: (event) => {
				// one-shot 的结果留在会话里，不另开终端。当前外部代理都是交互式 TUI。
				if (event.processForm === "one-shot") return;
				if (event.type !== "running" && event.type !== "completed" && event.type !== "failed" && event.type !== "interrupted") {
					return;
				}
				const status = event.type === "running" ? "running" : "finished";
				invocationStatus.current[event.invocationId] = status;
				const eventAgentId = event.agentId ?? (event.type === "running" ? externalRecipientId : undefined);
				openLiveExternalInvocation({
					workSurfaceKey: props.workSurface?.key,
					fallbackCwd: session.effectiveCwd,
					invocationId: event.invocationId,
					status,
					agentLabel: eventAgentId ? externalAgentLabel(eventAgentId, t) || eventAgentId : undefined,
					externalSessionId: event.externalSessionId,
					agentId: eventAgentId,
					exitCode: event.exitCode,
					failed: event.type === "failed",
					failureReason: event.reason ?? null,
					createIfMissing: event.type === "running",
					// penguin 委派时它还在对话里干活，终端只放在底部面板，不铺满主区。
					fill: !event.delegation,
				});
			},
			onViewInTerminal: (invocationId) => {
				openLiveExternalInvocation({
					workSurfaceKey: props.workSurface?.key,
					fallbackCwd: session.effectiveCwd,
					invocationId,
					status: invocationStatus.current[invocationId] ?? "finished",
					agentLabel: externalAgentLabel(externalRecipientId, t) || externalRecipientId,
					createIfMissing: true,
				});
			},
		},
		leadingTools: [{ kind: "execution-mode", model: executionModeModel }],
		executionModeInModelMenu: true,
		trailingTools: contextUsageModel ? [{ kind: "context-usage", model: contextUsageModel }] : [],
		sendBehavior: "queueable",
		labels,
		actions: {
			setFocused: trigger.setIsFocused,
			setDrawerActiveTab: trigger.setDrawerActiveTab,
			handleEnter: trigger.handleEnter,
			handleKeyDown,
			handleContextMenu: contextMenuModel.onContextMenu,
			removeImage: attachments.removeImage,
			openImagePreview: attachments.openImagePreview,
			removePromptAttachment: attachments.removePromptAttachment,
			removeAppshot: attachments.removeAppshot,
			handleSelectImages: attachments.handleSelectImages,
			handleSelectFiles: attachments.handleSelectFiles,
			handleSend: trigger.handleSend,
			handleAbort: trigger.handleAbort,
			cancelPendingEdit: attachments.cancelPendingEdit,
		},
	};

	const handleBeforeLaunchInExistingSession = useCallback(
		async (request: {
			readonly agentId: string;
			readonly agentLabel: string;
			readonly prompt: string;
			readonly referencedPaths: readonly string[];
			readonly historyResume?: { readonly externalSessionId: string; readonly cwd: string; readonly title?: string };
			readonly explicitNewSession: boolean;
			readonly isolated?: boolean;
			readonly onRestorePrompt: (prompt: string) => void;
		}): Promise<boolean> => {
			const active = session.activeSession;
			if (!active) return false;
			const activeSessionPath = store.get(activeSessionAtom)?.sessionPath ?? "";
			const scopeKey = props.workSurface?.key ?? activeSessionPath;
			const panel = scopeKey ? store.get(bottomPanelStateAtomFamily(scopeKey)) : null;
			const hasConversationMessages = store.get(chatMessagesAtom).length > 0;
			const recordedAgentId = store.get(sessionExternalAgentsAtom)?.get(active.runtimeId)?.agentId ?? null;
			if (
				!shouldForkExternalAgentSession({
					targetAgentId: request.agentId,
					hasConversationMessages,
					panel,
					recordedAgentId,
					explicitNewSession: request.explicitNewSession,
				})
			) {
				return false;
			}
			const sourceDraftKey = activeSessionPath || draftKey;
			const restoreRecipient = hasConversationMessages ? "penguin" : (recordedAgentId ?? "penguin");
			const launched = await launchExternalAgentInNewSession({
				sourceCwd: session.effectiveCwd || active.cwd,
				agentId: request.agentId,
				agentLabel: request.agentLabel,
				prompt: request.prompt,
				referencedPaths: request.referencedPaths,
				historyResume: request.historyResume,
				...(request.isolated ? { isolated: true } : {}),
				onRestorePrompt: request.onRestorePrompt,
				client: window.vetta?.externalInvocations ?? null,
				store,
			});
			// 仅在新会话建好后把原会话的接收方还原回它原本归属的 Agent：失败时保留用户选中的 Agent 与输入方便重试。
			if (launched) {
				rememberExternalRecipient(sourceDraftKey, restoreRecipient);
			}
			return true;
		},
		[draftKey, props.workSurface?.key, session.activeSession, session.effectiveCwd, store],
	);

	const external = model.externalInvocation;
	return (
		<InputBar model={model}>
			<InputBarToolbar model={model} leading={props.toolbarLeading}>
				{external ? (
					<SessionExternalInvocationPage
						session={external.session}
						client={external.client}
						prompt={external.prompt}
						onPromptChange={external.onPromptChange}
						showPrompt={false}
						allowQuickOpenTerminal
						penguinTools={null}
						draftKey={external.draftKey}
						images={external.images}
						onRemoveImage={external.onRemoveImage}
						referencedPaths={external.referencedPaths}
						remote={external.remote}
						ensureSession={external.ensureSession}
						onBeforeLaunchInExistingSession={external.session ? handleBeforeLaunchInExistingSession : undefined}
						onBindSend={external.onBindSend}
						onHideComposer={external.onHideComposer}
						onRecipientChange={external.onRecipientChange}
						onProcessFormChange={external.onProcessFormChange}
						onInvocationEvent={external.onInvocationEvent}
						onViewInTerminal={external.onViewInTerminal}
					/>
				) : null}
				{!model.sendingExternally ? (
					<PluginComposerActions
						surface={session.activeSession ? "conversation" : "new-session"}
						cwd={session.effectiveCwd || null}
					/>
				) : null}
				<InputBarModelAction visible={!model.commands?.slashOpen && !model.sendingExternally} />
			</InputBarToolbar>
		</InputBar>
	);
});
