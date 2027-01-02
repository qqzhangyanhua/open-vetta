import type { Api, Message, Model } from "@vetta/ai";
import type { CodingAgentSwarmView } from "@vetta/coding-agent/session-extensions";
import type {
	RemoteDeviceStatus,
	RemoteEventName,
	RemoteSessionWorktree,
	RemoteSkillOption,
	RemoteSpace,
	RemoteToolEvent,
	RemoteUploadKind,
} from "@vetta/remote-control";
import type { HistoryEntry, RuntimeHost, SessionEvent, SessionStateSnapshot, SettingsPatch } from "@vetta/runtime-core";
import type { SharedSpaceData } from "../../shared/spaces-ipc.js";
import type { DesktopConversationService } from "../conversations/desktop-conversation-service.js";
import type { DesktopSessionCommands } from "../conversations/desktop-session-commands.js";
import type { DesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import type { RemoteActionHost } from "./remote-actions.js";
import type { RemoteFiles } from "./remote-files.js";
import type { RemotePluginViewsHost } from "./remote-plugin-views.js";

export interface RemoteMirrorRuntime extends Pick<RuntimeHost, "hasSessionExtension" | "invokeSessionExtension"> {
	getState(sessionId: string): SessionStateSnapshot;
	subscribe(sessionId: string, handler: (event: SessionEvent) => void): () => void;
	getMessages(sessionId: string): Message[];
	getFullHistory(sessionId: string): HistoryEntry[];
	readSessionHistoryFromFile(path: string): Promise<{ history: HistoryEntry[] }>;
	getRunningSessionPaths(): string[];
	onRunningChanged(handler: (sessionPath: string, running: boolean, sessionId?: string) => void): () => void;
	getSessionPath(sessionId: string): string | undefined;
	abort(sessionId: string): Promise<void>;
	readSessionAvailableModels(sessionId: string): readonly Model<Api>[];
	updateSettings(sessionId: string, patch: SettingsPatch): Promise<void>;
}

/** Writes an attachment the phone uploaded and returns its absolute path. */
export type RemoteUploadWriter = (
	sessionKey: string,
	upload: { kind: RemoteUploadKind; name: string; mimeType: string; bytes: Buffer },
) => Promise<string>;

export type RemoteMirrorConversations = Pick<
	DesktopConversationService,
	"listSessions" | "openSession" | "createSession" | "promptInteractiveSession"
>;

export type RemoteMirrorQuestions = Pick<
	DesktopUserQuestionBroker,
	"listPendingQuestions" | "answer" | "onQuestionAsked" | "onQuestionResolved"
>;

/** The desktop's session pins (sidebar 置顶), shared with the phone. */
export interface RemoteMirrorPins {
	list(): ReadonlyMap<string, number>;
	set(sessionPath: string, pinned: boolean): void;
	onChanged(listener: () => void): () => void;
}

/** The desktop's session archives (sidebar 归档); archived sessions stay hidden from the default list. */
export interface RemoteMirrorArchives {
	list(): ReadonlyMap<string, number>;
	onChanged(listener: () => void): () => void;
}

export interface RemoteMirrorProject {
	readonly cwd: string;
	readonly name: string;
}

export interface RemoteMirrorWorktrees {
	/** Undefined for a session that runs in its project directory. */
	readonly label: (sessionCwd: string) => RemoteSessionWorktree | undefined;
	/** A worktree was created, removed or had its branch renamed. */
	readonly onChanged?: (listener: () => void) => () => void;
}

export interface RemoteMirrorSpaces {
	readonly read: () => Promise<SharedSpaceData>;
	/** Files a new conversation session under a custom workspace, as the desktop sidebar does. */
	readonly assignConversation: (sessionPath: string, spaceId: string) => Promise<void>;
	readonly onChanged?: (listener: () => void) => () => void;
}

export interface DesktopRemoteMirrorOptions {
	readonly runtime: RemoteMirrorRuntime;
	readonly conversations: RemoteMirrorConversations;
	readonly questions: RemoteMirrorQuestions;
	readonly listProjects: () => Promise<readonly RemoteMirrorProject[]>;
	/** Skills for the composer's picker; `cwd` is a known project, or undefined for global ones. */
	readonly listSkills: (cwd: string | undefined) => Promise<readonly RemoteSkillOption[]>;
	readonly conversationCwd: string;
	readonly conversationLabel: string;
	readonly isConversationCwd: (cwd: string) => boolean;
	readonly emit: (name: RemoteEventName, payload?: unknown, sessionId?: string) => Promise<void>;
	/** Sends one event to one phone; its journal records it for that phone only. */
	readonly emitTo: (
		deviceId: string,
		name: RemoteEventName,
		payload?: unknown,
		sessionId?: string,
	) => Promise<unknown>;
	readonly deviceStatus: () => RemoteDeviceStatus;
	readonly saveUpload: RemoteUploadWriter;
	/** Lists and reads files for the phone, relative to a session's working directory (ADR-0139). */
	readonly files: Pick<RemoteFiles, "list" | "stat" | "read">;
	/** Rename and delete exactly as the sidebar does, cleanup included. */
	readonly sessionCommands: Pick<DesktopSessionCommands, "rename" | "delete">;
	readonly pins: RemoteMirrorPins;
	/** Desktop archived sessions; absent where no sessions are archived. */
	readonly archives?: RemoteMirrorArchives;
	/** Sessions were created, renamed or deleted on the desktop. */
	readonly onCatalogChanged?: (listener: () => void) => () => void;
	/** Desktop workspaces (ADR-0155); absent where the phone should see none. */
	readonly spaces?: RemoteMirrorSpaces;
	/** Which sessions run in a Git worktree (ADR-0172); absent where there are none. */
	readonly worktrees?: RemoteMirrorWorktrees;
	readonly hardware?: () => { cpu?: string; ram?: string };
	/** Plugin actions offered to phones (`action.run`); absent where the App Action system is not up. */
	readonly actions?: RemoteActionHost;
	/** Plugin tool-call views for phones (ADR-0173); absent where the plugin runtime is not up. */
	readonly pluginViews?: Pick<RemotePluginViewsHost, "snapshot" | "asset" | "call" | "onChanged">;
	/** Streamed text is batched at this interval so a long answer costs tens of frames, not thousands. */
	readonly coalesceMs?: number;
	/** A swarm's view is pushed at most once per this window; each push is the whole view. */
	readonly swarmCoalesceMs?: number;
	readonly listRefreshMs?: number;
	readonly now?: () => number;
}

/** Custom workspaces as phones see them, with memberships keyed the way the desktop stores them. */
export interface SpaceCatalog {
	readonly spaces: readonly RemoteSpace[];
	readonly projects: Readonly<Record<string, string>>;
	readonly conversations: Readonly<Record<string, string>>;
}

export const NO_SPACES: SpaceCatalog = { spaces: [], projects: {}, conversations: {} };

export interface SessionHandle {
	readonly key: string;
	path: string;
	cwd: string;
	projectCwd: string;
	projectName: string;
	sessionId?: string;
}

/** How much of a swarm a phone draws: the card, or the whole panel. */
export type SwarmReach = "card" | "panel";

export interface TrackedSession {
	readonly handle: SessionHandle;
	sessionId: string;
	unsubscribe: () => void;
	assistantBuffer: string;
	thinkingBuffer: string;
	pendingToolUpdates: Map<string, RemoteToolEvent>;
	flushTimer?: ReturnType<typeof setTimeout>;
	/** Text already delivered for the current turn; the assistant `done` event only sends the remainder. */
	observedText: string;
	/** Prompt text this mirror sent itself, so `agent_start` does not echo it a second time. */
	pendingUserText?: string;
	lastUserTimestamp: number;
	/** Keep tracking after the turn ends because a phone explicitly opened it. */
	pinned: boolean;
	/** The latest swarm view not yet pushed, held while a burst of changes settles. */
	pendingSwarm?: { readonly view: CodingAgentSwarmView | null };
	swarmTimer?: ReturnType<typeof setTimeout>;
	/** The last swarm view pushed to each kind of phone, serialized, so a change it cannot see is not sent. */
	pushedSwarm: Partial<Record<SwarmReach, string>>;
}
