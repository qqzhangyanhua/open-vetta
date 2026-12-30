import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { launchExternalAgentInNewSession } from "@shared/lib/launch-external-agent-session";
import {
	activeInputDraftKeyAtom,
	bottomPanelStateAtomFamily,
	chatMessagesAtom,
	conversationBucketCwd,
	defaultConversationCwdAtom,
	dispatchBottomPanelAtomFamily,
	newSessionInputDraftKey,
	pageHeaderImmersiveAtom,
	pageHeaderLeftActionsAtom,
	pageHeaderLeftSlotAtom,
	pageHeaderRightSlotAtom,
	selectedSpaceAtom,
} from "@shared/store/atoms";
import { externalHistoryResumeFor } from "@shared/store/external-history-resume";
import {
	externalRecipientFor,
	externalRecipientVersion,
	rememberExternalRecipient,
	subscribeExternalRecipient,
} from "@shared/store/external-recipient";
import {
	activeExternalAgentIdOfPanel,
	hasExternalInvocationTabForAgent,
	resolveRecipientPanelTransition,
} from "./external-invocation/recipient-surface";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { useActiveSessionRuntimeIds } from "@shared/workspace/active-session-runtime";
import { createActivityWorkspace } from "@shared/workspace/activity-workspace";
import type { WorkSurfaceScope } from "@shared/workspace/work-surface";
import { useChatViewModel } from "../hooks/useChatViewModel";
import { useWindowPinAction } from "../hooks/useWindowPinAction";
import { useBottomPanelToggle } from "@domains/bottom-panel/hooks/useBottomPanelToggle";
import { useOpenTerminal } from "@domains/bottom-panel/hooks/useOpenTerminal";
import { ChatHeaderActions, type HeaderActionBarItem } from "@vetta-org/theme-ui/chat";
import { ConversationHeaderActions } from "@domains/header-actions/ConversationHeaderActions";
import { sessionMemoryElements } from "./memory/sessionMemoryElements";
import { MemoryReviewStartProvider, useMemoryReviewModel } from "./memory/useMemoryReviewModel";
import { BackgroundTasksBadge } from "./BackgroundTasksBadge";
import { SandboxGrantsBadge } from "./SandboxGrantsBadge";
import { SessionHeaderCrumb } from "./SessionHeaderCrumb";
import { ChatHeaderNewSessionButton } from "./chat-view/ChatHeaderNewSessionButton";
import { DefaultChatView, ChatComposer } from "./chat-view/DefaultChatView";
import { SessionConversation } from "../session-conversation/SessionConversation";
import { DefaultInputBarConnector } from "./input-bar/DefaultInputBarConnector";
import { SessionExternalInvocationPage } from "./external-invocation/SessionExternalInvocationPage";
import type { ChatViewProps } from "./chat-view/types";

const SessionFeed = memo(SessionConversation);

export const DefaultChatComposer = memo(function DefaultChatComposer({
	onSend,
	onAbort,
	onSendQueued,
	cwdOverride,
	workSurface,
}: ChatViewProps & { readonly workSurface?: WorkSurfaceScope | null }): JSX.Element {
	return (
		<ChatComposer>
			<DefaultInputBarConnector
				contentWidth="message"
				onSend={onSend}
				onAbort={onAbort}
				onSendQueued={onSendQueued}
				cwdOverride={cwdOverride}
				workSurface={workSurface}
			/>
		</ChatComposer>
	);
});

export function ChatView(props: ChatViewProps): JSX.Element {
	const { t } = useTranslation("chat");
	const store = useStore();
	const navigate = useNavigate();
	const { actions, model } = useChatViewModel();
	const runtimeIds = useActiveSessionRuntimeIds();
	const pin = useWindowPinAction();
	const terminal = useOpenTerminal(model.workSurface);
	const bottomPanel = useBottomPanelToggle(model.workSurface);
	const setHeaderRightSlot = useSetAtom(pageHeaderRightSlotAtom);
	const setHeaderLeftSlot = useSetAtom(pageHeaderLeftSlotAtom);
	const setHeaderLeftActions = useSetAtom(pageHeaderLeftActionsAtom);
	const setHeaderImmersive = useSetAtom(pageHeaderImmersiveAtom);
	const scopeKey = model.workSurface?.key ?? "bottom-panel:unbound";
	const dispatchBottomPanel = useSetAtom(dispatchBottomPanelAtomFamily(scopeKey));
	const panel = useAtomValue(bottomPanelStateAtomFamily(scopeKey));
	const draftKey = useAtomValue(activeInputDraftKeyAtom);
	const recipientVersion = useSyncExternalStore(subscribeExternalRecipient, externalRecipientVersion, () => 0);
	const recipient = recipientVersion >= 0 ? externalRecipientFor(draftKey) : "penguin";
	const surface = panel.filled ? "external-terminal" : "conversation";
	const workspace = useMemo(
		() =>
			createActivityWorkspace(
				model.cwd ?? model.sessionId ?? "conversation:unbound",
				model.cwd,
				runtimeIds,
			),
		[model.cwd, model.sessionId, runtimeIds],
	);
	const memory = useMemoryReviewModel(runtimeIds[0] ?? null, window.vetta?.memory ?? null);
	// 菜单只跟文案和开始动作走。改草稿时不要换掉标题栏插槽。
	const memoryMenu = useMemo(
		() => sessionMemoryElements(memory).menu,
		[memory.actions.start, memory.labels.generate, memory.labels.menu],
	);
	// 内置动作与插件动作同属一个按钮组（顶栏最多 7 格，可收纳、可拖动）；这里只给数据，渲染与布局在宿主按钮组里。
	const builtinHeaderActions = useMemo<HeaderActionBarItem[]>(
		() => [
			{
				key: "builtin:export",
				title: model.header.exportTitle,
				disabled: model.header.exportDisabled,
				icon: (
					<span
						className={
							model.header.exporting
								? "icon-[mdi--loading] animate-spin"
								: "icon-[solar--square-share-line-linear]"
						}
					/>
				),
				behavior: { type: "click", onClick: actions.openExport },
			},
			{
				key: "builtin:pin",
				title: pin.pinned ? t("chatView.pinButton.pinned") : t("chatView.pinButton.unpinned"),
				active: pin.pinned,
				// 窗口置顶开着时，即使被收纳也要在面板开关旁露出来，否则用户找不到取消的入口。
				promoteWhenActive: true,
				// 顶栏被挤窄、其余按钮收进「更多」时，置顶仍留在活动面板开关旁边。
				retainWhenNarrow: true,
				icon: <span className={pin.pinned ? "icon-[solar--pin-bold]" : "icon-[solar--pin-linear]"} />,
				behavior: { type: "click", onClick: pin.toggle },
			},
			{
				key: "builtin:terminal",
				title: !terminal.available
					? t("chatView.terminalButton.unavailable")
					: terminal.focused
						? t("chatView.terminalButton.focused")
						: t("chatView.terminalButton.open"),
				active: terminal.focused,
				disabled: !terminal.available,
				icon: <span className="icon-[solar--programming-linear]" />,
				behavior: { type: "click", onClick: terminal.open },
			},
			{
				key: "builtin:bottom-panel",
				title: bottomPanel.open ? t("chatView.bottomPanelButton.open") : t("chatView.bottomPanelButton.closed"),
				active: bottomPanel.open,
				icon: <span className="icon-[solar--window-frame-linear]" />,
				behavior: { type: "click", onClick: bottomPanel.toggle },
			},
		],
		[actions.openExport, bottomPanel, model.header, pin, t, terminal],
	);
	const headerActions = useMemo(
		() => (
			<>
				<BackgroundTasksBadge runtimeIds={runtimeIds} activityWorkspaceId={workspace.id} />
				<SandboxGrantsBadge runtimeIds={runtimeIds} />
				<ConversationHeaderActions
					builtins={builtinHeaderActions}
					cwd={model.cwd ?? null}
					pinned={
						<ChatHeaderActions.Panel
							title={model.header.panelTitle}
							open={model.header.panelOpen}
							onClick={actions.togglePanel}
						/>
					}
				/>
				{surface === "conversation" ? memoryMenu : null}
			</>
		),
		[
			actions.togglePanel,
			builtinHeaderActions,
			memoryMenu,
			model.cwd,
			model.header.panelOpen,
			model.header.panelTitle,
			runtimeIds,
			surface,
			workspace.id,
		],
	);
	const onAbort = useCallback(() => {
		void props.onAbort();
	}, [props.onAbort]);

	useEffect(() => {
		setHeaderRightSlot(headerActions);
		return () => setHeaderRightSlot(null);
	}, [headerActions, setHeaderRightSlot]);

	// 沉浸式顶栏：消息流滚到顶栏下面。渐隐在 Virtualizer 上，顶部留白在列表 Header 里（见 MessageFeedLayoutTopInset）。
	useEffect(() => {
		setHeaderImmersive(true);
		return () => setHeaderImmersive(false);
	}, [setHeaderImmersive]);

	const panelRef = useRef(panel);
	panelRef.current = panel;

	// 全屏外部终端顶栏「发给」切换另一个 Agent 时，新建独立会话而非塞进当前会话的标签栏；
	// 仅当当前会话已有历史遗留的同名标签（或内置对话消息）时切回原会话内视图。
	const handleHeaderRecipientSelect = useCallback(
		(agent: {
			readonly id: string;
			readonly label: string;
			readonly processForm?: "one-shot" | "interactive";
		}): boolean => {
			if (agent.id === recipient) return true;
			const sourceCwd = model.cwd;
			if (!sourceCwd) return false;
			const defaultCwd = store.get(defaultConversationCwdAtom);
			const bucketCwd = conversationBucketCwd(sourceCwd, defaultCwd);
			const spaceId = store.get(selectedSpaceAtom);
			if (agent.id === "penguin") {
				if (store.get(chatMessagesAtom).length > 0) return false;
				rememberExternalRecipient(newSessionInputDraftKey(bucketCwd, spaceId), "penguin");
				void navigate({ to: "/new-session/$cwd", params: { cwd: encodeURIComponent(bucketCwd) } });
				return true;
			}
			if (hasExternalInvocationTabForAgent(panelRef.current, agent.id)) return false;
			if (agent.processForm === "one-shot") {
				rememberExternalRecipient(newSessionInputDraftKey(bucketCwd, spaceId), agent.id);
				void navigate({ to: "/new-session/$cwd", params: { cwd: encodeURIComponent(bucketCwd) } });
				return true;
			}
			void launchExternalAgentInNewSession({
				sourceCwd,
				agentId: agent.id,
				agentLabel: agent.label,
				store,
			});
			return true;
		},
		[model.cwd, navigate, recipient, store],
	);

	// 标题前挂「项目 / 分支 /」；铺满外部终端时换成外部智能体切换器。
	const crumbCwd = model.cwd ?? null;
	useEffect(() => {
		setHeaderLeftSlot(
			surface === "external-terminal" ? (
				<SessionExternalInvocationPage
					session={
						model.sessionId && model.cwd ? { sessionId: model.sessionId, cwd: model.cwd } : null
					}
					client={window.vetta?.externalInvocations ?? null}
					prompt=""
					onPromptChange={() => undefined}
					showPrompt={false}
					switcherOnly
					penguinTools={null}
					draftKey={draftKey}
					remote={Boolean(model.cwd && isSshProjectUri(model.cwd))}
					onSelectRecipient={handleHeaderRecipientSelect}
				/>
			) : (
				<SessionHeaderCrumb cwd={crumbCwd} />
			),
		);
		return () => setHeaderLeftSlot(null);
	}, [crumbCwd, draftKey, handleHeaderRecipientSelect, model.cwd, model.sessionId, setHeaderLeftSlot, surface]);

	useEffect(() => {
		setHeaderLeftActions(<ChatHeaderNewSessionButton />);
		return () => setHeaderLeftActions(null);
	}, [setHeaderLeftActions]);

	const externalSurface = useRef({ recipient: "penguin", scopeKey: "" });
	useEffect(() => {
		const previous = externalSurface.current;
		if (previous.recipient === recipient && previous.scopeKey === scopeKey) return;
		const recipientChanged = previous.recipient !== recipient;
		// 首屏 scope 还是空的，不算换了面板。真正换主键时要在新面板上再做一次匹配。
		const scopeChanged = previous.scopeKey !== "" && previous.scopeKey !== scopeKey;
		externalSurface.current = { recipient, scopeKey };
		if (!recipientChanged && !scopeChanged) return;
		const currentPanel = panelRef.current;
		const transition = resolveRecipientPanelTransition({
			recipient,
			panel: currentPanel,
			hasHistoryResume: externalHistoryResumeFor(draftKey) !== null,
			currentlyFilled: currentPanel.filled,
		});
		if (transition.activateTabId) {
			dispatchBottomPanel({ type: "activate-tab", tabId: transition.activateTabId });
		}
		dispatchBottomPanel({ type: "set-filled", filled: transition.filled });
	}, [dispatchBottomPanel, draftKey, recipient, scopeKey]);

	// 全屏外部终端下，用户在 tab 条里点击切换不同 Agent 的标签时，顶栏「发给」同步跟上当前 tab。
	const activeExternalTabAgentId = panel.filled ? activeExternalAgentIdOfPanel(panel) : null;
	const previousActiveTabAgentRef = useRef<string | null>(activeExternalTabAgentId);
	useEffect(() => {
		const previousAgent = previousActiveTabAgentRef.current;
		previousActiveTabAgentRef.current = activeExternalTabAgentId;
		if (!panel.filled || !activeExternalTabAgentId || activeExternalTabAgentId === previousAgent) return;
		if (activeExternalTabAgentId === recipient) return;
		externalSurface.current = { recipient: activeExternalTabAgentId, scopeKey };
		rememberExternalRecipient(draftKey, activeExternalTabAgentId);
	}, [activeExternalTabAgentId, draftKey, panel.filled, recipient, scopeKey]);

	return (
		<DefaultChatView
			workspace={workspace}
			workSurface={model.workSurface}
			rootClassName={model.rootClassName}
			exportState={model.exporting ? { title: model.exportTitle, onFinished: actions.finishExport } : undefined}
			surface={surface}
		>
			<MemoryReviewStartProvider start={memory.actions.start}>
				<SessionFeed
					workspace={workspace}
					pendingLabel={model.pendingLabel}
					sessionId={model.sessionId}
					onSend={props.onSend}
					onAbort={onAbort}
				/>
				{sessionMemoryElements(memory).panel}
				<DefaultChatComposer {...props} workSurface={model.workSurface} />
			</MemoryReviewStartProvider>
		</DefaultChatView>
	);
}
