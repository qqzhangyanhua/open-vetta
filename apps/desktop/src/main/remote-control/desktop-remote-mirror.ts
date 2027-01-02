import type { CodingAgentQuestionFunctionRequest } from "@vetta/coding-agent/function-extensions";
import type {
	RemoteDiagnosticsSnapshot,
	RemoteMessageEvent,
	RemoteProjectSummary,
	RemoteRequest,
	RemoteSessionState,
	RemoteSessionSummary,
	RemoteSpace,
	RemoteToolEvent,
	RemoteTranscriptEntry,
} from "@vetta/remote-control";
import type { HistoryEntry, PromptRequest, SessionStateSnapshot, SettingsPatch } from "@vetta/runtime-core";
import { preparedPromptRef, prepareInputPrompt } from "../../renderer/shared/lib/input-tokens/prepare.js";
import type { DesktopSessionHistoryInfo } from "../../shared/session-access.js";
import { stopSessionBackgroundWork } from "../agent-runtime/stop-session-work.js";
import type { DesktopConversationSession } from "../conversations/desktop-conversation-service.js";
import { getAppLogger } from "../logger.js";
import type {
	DesktopRemoteMirrorOptions,
	RemoteMirrorProject,
	SessionHandle,
	SwarmReach,
	TrackedSession,
} from "./desktop-remote-mirror-types.js";
import { runRemoteAction } from "./remote-actions.js";
import { RemoteOperationError } from "./remote-error-mapping.js";
import {
	assignRemoteConversationToSpace,
	loadRemoteSpaceCatalog,
	resolveRemoteSpaceId,
	resolveSessionSpaceId,
} from "./remote-space-catalog.js";
import { buildRemoteModelOptions, RemoteStreamDispatcher, toRemoteModelState } from "./remote-stream-dispatcher.js";
import { RemoteSwarmBroadcaster } from "./remote-swarm-broadcaster.js";
import { readEarlierSwarm, readSwarmBoard, readSwarmRecord, runSwarmAction } from "./remote-swarm-requests.js";
import {
	describe,
	findToolCall,
	findToolResult,
	keyForPath,
	lastUserTimestamp,
	pageTranscript,
	previousUserTimestamp,
	readQuestionResult,
	safeErrorMessage,
	toRemoteQuestion,
	toTranscript,
} from "./remote-transcript.js";
import { RemoteUploadRegistry } from "./remote-upload-registry.js";

export type {
	DesktopRemoteMirrorOptions,
	RemoteMirrorArchives,
	RemoteMirrorConversations,
	RemoteMirrorPins,
	RemoteMirrorProject,
	RemoteMirrorQuestions,
	RemoteMirrorRuntime,
	RemoteMirrorSpaces,
	RemoteMirrorWorktrees,
	RemoteUploadWriter,
} from "./desktop-remote-mirror-types.js";

const log = getAppLogger("remote-mirror");
const MAX_LIST = 80;
const MAX_TITLE_LENGTH = 200;

/**
 * Presents the desktop's conversations to paired phones as a live mirror:
 * the same runtime sessions the desktop window shows, every project's
 * history, turns started from either side, and questions either side may
 * answer. It exists only while at least one phone is online; `stop()`
 * unhooks everything so an idle desktop pays nothing for it.
 */
export class DesktopRemoteMirror {
	private readonly handles = new Map<string, SessionHandle>();
	private readonly handlesByPath = new Map<string, SessionHandle>();
	private readonly tracked = new Map<string, TrackedSession>();
	private readonly uploads: RemoteUploadRegistry;
	private readonly swarm: RemoteSwarmBroadcaster;
	private readonly stream: RemoteStreamDispatcher;
	private readonly unsubscribes: Array<() => void> = [];
	/** Phones that asked for `plugin.views`; released apps never do and do not know the event. */
	private readonly pluginViewDevices = new Set<string>();
	private listTimer: ReturnType<typeof setTimeout> | undefined;
	private summariesCache: { at: number; sessions: RemoteSessionSummary[] } | undefined;
	private readonly listRefreshMs: number;
	private readonly now: () => number;
	private started = false;

	constructor(private readonly options: DesktopRemoteMirrorOptions) {
		this.listRefreshMs = options.listRefreshMs ?? 750;
		this.now = options.now ?? Date.now;
		this.uploads = new RemoteUploadRegistry(options.saveUpload, this.now);
		this.swarm = new RemoteSwarmBroadcaster(options.runtime, options.emitTo, options.swarmCoalesceMs ?? 400);
		this.stream = new RemoteStreamDispatcher({
			coalesceMs: options.coalesceMs ?? 80,
			now: this.now,
			getMessages: (sessionId) => this.options.runtime.getMessages(sessionId),
			modelFor: (sessionId) => this.modelFor(sessionId),
			emitMessage: (key, payload) => this.emitMessage(key, payload),
			emitTool: (key, payload) => this.emitTool(key, payload),
			emitState: (key, payload) => this.emitState(key, payload),
			onSwarmView: (tracked, view) => this.swarm.queue(tracked, view),
			onPathChanged: (tracked, nextPath) => {
				this.handlesByPath.delete(tracked.handle.path);
				tracked.handle.path = nextPath;
				this.handlesByPath.set(nextPath, tracked.handle);
			},
			onListRefreshNeeded: () => this.scheduleListRefresh(),
		});
	}

	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		this.unsubscribes.push(
			this.options.runtime.onRunningChanged((sessionPath, running, sessionId) => {
				void this.handleRunningChanged(sessionPath, running, sessionId);
			}),
			this.options.questions.onQuestionAsked((request) => void this.handleQuestionAsked(request)),
			this.options.questions.onQuestionResolved(({ requestId, sessionId }) => {
				void this.handleQuestionResolved(requestId, sessionId);
			}),
			// Pins, archives, renames and deletes made on the desktop reach the phone's list too.
			this.options.pins.onChanged(() => this.scheduleListRefresh()),
			this.options.archives?.onChanged(() => this.scheduleListRefresh()) ?? (() => undefined),
			this.options.onCatalogChanged?.(() => this.scheduleListRefresh()) ?? (() => undefined),
			this.options.spaces?.onChanged?.(() => this.scheduleListRefresh()) ?? (() => undefined),
			this.options.worktrees?.onChanged?.(() => this.scheduleListRefresh()) ?? (() => undefined),
			this.options.pluginViews?.onChanged(() => void this.emitPluginViews()) ?? (() => undefined),
		);
		// Turns already in flight when the first phone arrives must be visible
		// too: open them (the runtime dedupes by path) and subscribe.
		for (const path of this.options.runtime.getRunningSessionPaths()) {
			try {
				const handle = await this.handleForPath(path);
				if (handle) await this.ensureOpen(handle, false);
			} catch (error) {
				log.debug("remote mirror could not attach to a running session", { error: describe(error) });
			}
		}
	}

	stop(): void {
		if (!this.started) return;
		this.started = false;
		for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
		for (const tracked of this.tracked.values()) this.untrack(tracked, false);
		this.tracked.clear();
		if (this.listTimer) clearTimeout(this.listTimer);
		this.listTimer = undefined;
		this.summariesCache = undefined;
		this.pluginViewDevices.clear();
		this.swarm.clearDevices();
	}

	/** A phone went offline; it asks for the plugin views and swarms again when it comes back. */
	forgetDevice(deviceId: string): void {
		this.pluginViewDevices.delete(deviceId);
		this.swarm.forgetDevice(deviceId);
	}

	async handleRequest(request: RemoteRequest, deviceId?: string): Promise<unknown> {
		switch (request.method) {
			case "project.list":
				return await this.listProjects();
			case "session.list": {
				const payload = asRecord(request.payload);
				const projectCwd = typeof payload.projectCwd === "string" ? payload.projectCwd : undefined;
				const limit = typeof payload.limit === "number" ? Math.max(1, Math.min(MAX_LIST, payload.limit)) : MAX_LIST;
				const sessions = await this.listSessions();
				return { sessions: sessions.filter((s) => !projectCwd || s.projectCwd === projectCwd).slice(0, limit) };
			}
			case "session.create": {
				const payload = asRecord(request.payload);
				const projectCwd =
					typeof payload.projectCwd === "string" && payload.projectCwd ? payload.projectCwd : undefined;
				const spaceId = typeof payload.spaceId === "string" ? payload.spaceId : undefined;
				return { session: await this.createSession(projectCwd, spaceId) };
			}
			case "session.open": {
				const handle = this.requireHandle(request.sessionId);
				await this.ensureOpen(handle, true);
				return { session: await this.summaryFor(handle), state: this.stateFor(handle) };
			}
			case "session.history": {
				const handle = this.requireHandle(request.sessionId);
				const page = pageTranscript(await this.historyFor(handle), asRecord(request.payload));
				return { entries: page.entries, hasMore: page.hasMore, state: this.stateFor(handle) };
			}
			case "session.prompt": {
				const handle = this.requireHandle(request.sessionId);
				const payload = asRecord(request.payload);
				const text = typeof payload.text === "string" ? payload.text : "";
				if (!text.trim()) throw new RemoteOperationError("invalid_frame", "prompt text is required");
				const prepared = prepareRemotePrompt(text);
				await this.prompt(handle, text, prepared, payload.attachments);
				return { accepted: true };
			}
			case "session.upload": {
				const handle = this.requireHandle(request.sessionId);
				return { uploadId: await this.uploads.store(handle.key, asRecord(request.payload)) };
			}
			case "model.list": {
				const handle = this.requireHandle(request.sessionId);
				const tracked = await this.ensureOpen(handle, false);
				return {
					models: buildRemoteModelOptions(this.options.runtime.readSessionAvailableModels(tracked.sessionId)),
				};
			}
			case "skill.list":
				return { skills: await this.options.listSkills(await this.skillScope(request.payload)) };
			case "session.configure": {
				const handle = this.requireHandle(request.sessionId);
				const tracked = await this.ensureOpen(handle, true);
				await this.configure(tracked.sessionId, asRecord(request.payload));
				const state = this.stateFor(handle);
				await this.emitState(handle.key, state);
				return { state };
			}
			case "session.rename": {
				const handle = this.requireHandle(request.sessionId);
				const payload = asRecord(request.payload);
				const title = typeof payload.title === "string" ? payload.title.trim().slice(0, MAX_TITLE_LENGTH) : "";
				if (!title) throw new RemoteOperationError("invalid_frame", "title is required");
				await this.options.sessionCommands.rename(handle.path, title);
				return { session: await this.summaryFor(handle) };
			}
			case "session.pin": {
				const handle = this.requireHandle(request.sessionId);
				this.options.pins.set(handle.path, asRecord(request.payload).pinned === true);
				return { session: await this.summaryFor(handle) };
			}
			case "session.delete": {
				const handle = this.requireHandle(request.sessionId);
				if (this.isRunning(handle)) {
					throw new RemoteOperationError("busy", "Finish or stop the current turn before deleting", true);
				}
				await this.options.sessionCommands.delete(handle.path);
				this.forget(handle);
				this.scheduleListRefresh();
				return { deleted: true };
			}
			case "session.respond": {
				this.requireHandle(request.sessionId);
				const payload = asRecord(request.payload);
				const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
				if (!requestId) throw new RemoteOperationError("invalid_frame", "question requestId is required");
				const result = readQuestionResult(payload);
				if (!this.options.questions.answer(requestId, result)) {
					throw new RemoteOperationError("not_found", "Question request is no longer pending");
				}
				return { responded: true };
			}
			case "session.abort": {
				const handle = this.requireHandle(request.sessionId);
				const sessionId = handle.sessionId;
				// The same stop as the desktop's button: subagents, workflows and a swarm stop with the turn.
				if (sessionId) {
					await Promise.allSettled([
						this.options.runtime.abort(sessionId),
						stopSessionBackgroundWork(this.options.runtime, sessionId),
					]);
				}
				return { aborted: true };
			}
			case "session.resume":
				return { resumed: true };
			case "diagnostics.snapshot":
				return this.diagnostics();
			case "file.list":
				return await this.options.files.list(this.requireHandle(request.sessionId).cwd, request.payload);
			case "file.stat":
				return await this.options.files.stat(this.requireHandle(request.sessionId).cwd, request.payload);
			case "file.read":
				return await this.options.files.read(this.requireHandle(request.sessionId).cwd, request.payload);
			case "tool.result": {
				const handle = this.requireHandle(request.sessionId);
				const toolCallId = asRecord(request.payload).toolCallId;
				if (typeof toolCallId !== "string" || !toolCallId) {
					throw new RemoteOperationError("invalid_frame", "toolCallId is required");
				}
				return findToolResult(await this.readHistory(handle), toolCallId);
			}
			case "action.run":
				if (!this.options.actions) throw new RemoteOperationError("not_found", "Action is not offered to phones");
				return runRemoteAction(this.options.actions, request.payload);
			case "plugin.views": {
				const snapshot = await this.requirePluginViews().snapshot();
				if (deviceId) this.pluginViewDevices.add(deviceId);
				return snapshot;
			}
			case "plugin.asset":
				return await this.requirePluginViews().asset(request.payload);
			case "plugin.call":
				return await this.requirePluginViews().call(request.payload);
			case "session.swarm": {
				const handle = this.requireHandle(request.sessionId);
				const tracked = await this.ensureOpen(handle, true);
				const reach: SwarmReach = asRecord(request.payload).detail === true ? "panel" : "card";
				this.swarm.registerDevice(deviceId, reach);
				return { swarm: await this.swarm.readView(tracked.sessionId, reach) };
			}
			case "swarm.board":
				return await readSwarmBoard(
					this.options.runtime,
					await this.openSessionId(request.sessionId),
					asRecord(request.payload),
				);
			case "swarm.earlier":
				return await readEarlierSwarm(
					this.options.runtime,
					await this.openSessionId(request.sessionId),
					asRecord(request.payload),
				);
			case "swarm.record":
				return await readSwarmRecord(
					this.options.runtime,
					await this.openSessionId(request.sessionId),
					asRecord(request.payload),
				);
			case "swarm.action":
				return await runSwarmAction(
					this.options.runtime,
					await this.openSessionId(request.sessionId),
					asRecord(request.payload),
				);
			case "tool.call": {
				const handle = this.requireHandle(request.sessionId);
				const toolCallId = asRecord(request.payload).toolCallId;
				if (typeof toolCallId !== "string" || !toolCallId) {
					throw new RemoteOperationError("invalid_frame", "toolCallId is required");
				}
				return findToolCall(await this.readHistory(handle), toolCallId);
			}
		}
	}

	private requirePluginViews(): NonNullable<DesktopRemoteMirrorOptions["pluginViews"]> {
		if (!this.options.pluginViews) throw new RemoteOperationError("not_found", "Plugin views are not available");
		return this.options.pluginViews;
	}

	/** The runtime session behind the phone's key, opened if it is not yet. */
	private async openSessionId(key: string | undefined): Promise<string> {
		return (await this.ensureOpen(this.requireHandle(key), true)).sessionId;
	}

	private async emitPluginViews(): Promise<void> {
		if (this.pluginViewDevices.size === 0) return;
		try {
			const snapshot = await this.requirePluginViews().snapshot();
			for (const deviceId of [...this.pluginViewDevices]) {
				await this.options.emitTo(deviceId, "plugin.views", snapshot);
			}
		} catch (error) {
			log.debug("remote plugin views push failed", { error: describe(error) });
		}
	}

	diagnostics(): RemoteDiagnosticsSnapshot {
		return {
			...this.options.deviceStatus(),
			liveSessionCount: this.tracked.size,
			...(this.options.hardware?.() ?? {}),
		};
	}

	// ---- catalog ----

	/**
	 * The phone names a project by its cwd. Only the desktop's own projects may
	 * scope the lookup, so a phone cannot make the desktop scan arbitrary paths;
	 * anything else, the conversation root included, gets global skills.
	 */
	private async skillScope(payload: unknown): Promise<string | undefined> {
		const cwd = asRecord(payload).cwd;
		if (typeof cwd !== "string" || !cwd.trim()) return undefined;
		const projects = await this.options.listProjects();
		return projects.some((project) => project.cwd === cwd) ? cwd : undefined;
	}

	private async listProjects(): Promise<{ projects: RemoteProjectSummary[]; spaces?: RemoteSpace[] }> {
		const projects = await this.options.listProjects();
		const sessions = await this.listSessions();
		const catalog = await loadRemoteSpaceCatalog(this.options.spaces);
		const count = (cwd: string): number => sessions.filter((session) => session.projectCwd === cwd).length;
		const rows: RemoteProjectSummary[] = [
			{
				cwd: this.options.conversationCwd,
				name: this.options.conversationLabel,
				kind: "conversation",
				sessionCount: count(this.options.conversationCwd),
			},
			...projects.map((project) => {
				const spaceId = resolveRemoteSpaceId(catalog, catalog.projects[project.cwd]);
				return {
					cwd: project.cwd,
					name: project.name,
					kind: "project" as const,
					sessionCount: count(project.cwd),
					...(spaceId ? { spaceId } : {}),
				};
			}),
		];
		return catalog.spaces.length > 0 ? { projects: rows, spaces: [...catalog.spaces] } : { projects: rows };
	}

	private async listSessions(): Promise<RemoteSessionSummary[]> {
		const cached = this.summariesCache;
		if (cached && this.now() - cached.at < 1_500) return cached.sessions;
		const projects = await this.options.listProjects();
		const roots: RemoteMirrorProject[] = [
			{ cwd: this.options.conversationCwd, name: this.options.conversationLabel },
			...projects,
		];
		const running = new Set(this.options.runtime.getRunningSessionPaths());
		const waiting = this.pendingQuestionPaths();
		const pins = this.options.pins.list();
		const archives = this.options.archives?.list();
		const catalog = await loadRemoteSpaceCatalog(this.options.spaces);
		const summaries: RemoteSessionSummary[] = [];
		for (const root of roots) {
			let entries: DesktopSessionHistoryInfo[];
			try {
				entries = await this.options.conversations.listSessions(root.cwd);
			} catch (error) {
				log.debug("remote mirror could not list a project", { error: describe(error) });
				continue;
			}
			for (const entry of entries) {
				if (!entry.access.readHistory) continue;
				if (archives?.has(entry.path)) continue;
				const handle = this.registerHandle(entry.path, entry.cwd, root);
				summaries.push(
					this.summarize(
						handle,
						entry,
						running,
						waiting,
						pins.get(entry.path),
						resolveSessionSpaceId(catalog, handle, this.options.conversationCwd),
					),
				);
			}
		}
		summaries.sort((a, b) => b.updatedAt - a.updatedAt);
		// Pinned sessions stay listed however old they are; the phone keeps them on top.
		const sessions = summaries.filter((session, index) => index < MAX_LIST || session.pinnedAt !== undefined);
		this.summariesCache = { at: this.now(), sessions };
		return sessions;
	}

	private summarize(
		handle: SessionHandle,
		entry: DesktopSessionHistoryInfo,
		running: Set<string>,
		waiting: Set<string>,
		pinnedAt: number | undefined,
		spaceId: string | undefined,
	): RemoteSessionSummary {
		const tracked = handle.sessionId ? this.tracked.get(handle.sessionId) : undefined;
		const worktree = this.options.worktrees?.label(handle.cwd);
		return {
			id: handle.key,
			projectCwd: handle.projectCwd,
			projectName: handle.projectName,
			title: (entry.name ?? entry.firstMessage ?? "").trim(),
			preview: entry.lastMessagePreview,
			updatedAt: entry.modifiedAt,
			status: waiting.has(handle.path) ? "waiting_input" : running.has(handle.path) ? "running" : "idle",
			live: tracked !== undefined || running.has(handle.path),
			...(pinnedAt === undefined ? {} : { pinnedAt }),
			...(spaceId ? { spaceId } : {}),
			...(worktree ? { worktree } : {}),
		};
	}

	private async summaryFor(handle: SessionHandle): Promise<RemoteSessionSummary> {
		this.summariesCache = undefined;
		const sessions = await this.listSessions();
		const found = sessions.find((session) => session.id === handle.key);
		if (found) return found;
		const state = this.stateFor(handle);
		const spaceId = resolveSessionSpaceId(
			await loadRemoteSpaceCatalog(this.options.spaces),
			handle,
			this.options.conversationCwd,
		);
		const worktree = this.options.worktrees?.label(handle.cwd);
		return {
			id: handle.key,
			projectCwd: handle.projectCwd,
			projectName: handle.projectName,
			title: "",
			updatedAt: this.now(),
			status: state.status,
			live: handle.sessionId !== undefined,
			...(spaceId ? { spaceId } : {}),
			...(worktree ? { worktree } : {}),
		};
	}

	private registerHandle(path: string, cwd: string, root: RemoteMirrorProject): SessionHandle {
		const existing = this.handlesByPath.get(path);
		if (existing) {
			existing.cwd = cwd;
			existing.projectCwd = root.cwd;
			existing.projectName = root.name;
			return existing;
		}
		const handle: SessionHandle = {
			key: keyForPath(path),
			path,
			cwd,
			projectCwd: root.cwd,
			projectName: root.name,
		};
		this.handles.set(handle.key, handle);
		this.handlesByPath.set(path, handle);
		return handle;
	}

	private async handleForPath(path: string): Promise<SessionHandle | undefined> {
		const known = this.handlesByPath.get(path);
		if (known) return known;
		this.summariesCache = undefined;
		await this.listSessions();
		return this.handlesByPath.get(path);
	}

	private isRunning(handle: SessionHandle): boolean {
		if (this.options.runtime.getRunningSessionPaths().includes(handle.path)) return true;
		return handle.sessionId !== undefined && this.options.runtime.getState(handle.sessionId).isStreaming;
	}

	/** Drops everything the mirror kept for a session that no longer exists. */
	private forget(handle: SessionHandle): void {
		const tracked = handle.sessionId ? this.tracked.get(handle.sessionId) : undefined;
		if (tracked) this.untrack(tracked, true);
		this.handles.delete(handle.key);
		this.handlesByPath.delete(handle.path);
		this.uploads.forgetSession(handle.key);
		this.summariesCache = undefined;
	}

	private requireHandle(key: string | undefined): SessionHandle {
		const handle = key ? this.handles.get(key) : undefined;
		if (!handle) throw new RemoteOperationError("not_found", "Desktop session was not found");
		return handle;
	}

	// ---- live sessions ----

	private async createSession(
		projectCwd: string | undefined,
		spaceId: string | undefined,
	): Promise<RemoteSessionSummary> {
		const cwd = projectCwd ?? this.options.conversationCwd;
		const projects = await this.options.listProjects();
		const root =
			cwd === this.options.conversationCwd || this.options.isConversationCwd(cwd)
				? { cwd: this.options.conversationCwd, name: this.options.conversationLabel }
				: projects.find((project) => project.cwd === cwd);
		if (!root) throw new RemoteOperationError("not_found", "Project is not open on the desktop");
		const session = await this.options.conversations.createSession(
			{ cwd },
			root.cwd === this.options.conversationCwd ? "conversation" : "other",
			"interactive",
		);
		if (root.cwd === this.options.conversationCwd) {
			await assignRemoteConversationToSpace(this.options.spaces, session.sessionPath, spaceId);
		}
		const handle = this.registerHandle(session.sessionPath, session.cwd, root);
		this.adopt(handle, session, true);
		this.scheduleListRefresh();
		return await this.summaryFor(handle);
	}

	private async ensureOpen(handle: SessionHandle, pinned: boolean): Promise<TrackedSession> {
		const current = handle.sessionId ? this.tracked.get(handle.sessionId) : undefined;
		if (current) {
			if (pinned) current.pinned = true;
			return current;
		}
		const session = await this.options.conversations.openSession(handle.path, undefined, "interactive");
		return this.adopt(handle, session, pinned);
	}

	private adopt(handle: SessionHandle, session: DesktopConversationSession, pinned: boolean): TrackedSession {
		handle.sessionId = session.sessionId;
		const existing = this.tracked.get(session.sessionId);
		if (existing) {
			if (pinned) existing.pinned = true;
			return existing;
		}
		const tracked: TrackedSession = {
			handle,
			sessionId: session.sessionId,
			unsubscribe: () => undefined,
			assistantBuffer: "",
			thinkingBuffer: "",
			pendingToolUpdates: new Map(),
			pushedSwarm: {},
			observedText: "",
			lastUserTimestamp: lastUserTimestamp(this.options.runtime.getMessages(session.sessionId)),
			pinned,
		};
		tracked.unsubscribe = this.options.runtime.subscribe(session.sessionId, (event) =>
			this.stream.handleEvent(tracked, event),
		);
		this.tracked.set(session.sessionId, tracked);
		return tracked;
	}

	private untrack(tracked: TrackedSession, forget: boolean): void {
		if (tracked.flushTimer) clearTimeout(tracked.flushTimer);
		tracked.flushTimer = undefined;
		if (tracked.swarmTimer) clearTimeout(tracked.swarmTimer);
		tracked.swarmTimer = undefined;
		tracked.pendingSwarm = undefined;
		tracked.pendingToolUpdates.clear();
		tracked.unsubscribe();
		if (forget) this.tracked.delete(tracked.sessionId);
	}

	// ---- settings & prompts ----

	private async configure(sessionId: string, payload: Record<string, unknown>): Promise<void> {
		const patch: SettingsPatch = {};
		if (typeof payload.modelKey === "string" && payload.modelKey) {
			const available = buildRemoteModelOptions(this.options.runtime.readSessionAvailableModels(sessionId));
			if (!available.some((model) => model.key === payload.modelKey)) {
				throw new RemoteOperationError("not_found", "Model is not available on the desktop");
			}
			patch.modelKey = payload.modelKey;
		}
		if (typeof payload.thinkingLevel === "string" && payload.thinkingLevel) {
			patch.thinkingLevel = payload.thinkingLevel;
		}
		if (!patch.modelKey && !patch.thinkingLevel) {
			throw new RemoteOperationError("invalid_frame", "modelKey or thinkingLevel is required");
		}
		if (this.options.runtime.getState(sessionId).isStreaming) {
			throw new RemoteOperationError("busy", "Finish or stop the current turn before switching", true);
		}
		await this.options.runtime.updateSettings(sessionId, patch);
	}

	/**
	 * `text` is what the phone typed and is echoed as is; the runtime gets `prepared`.
	 */
	private async prompt(
		handle: SessionHandle,
		text: string,
		prepared: PromptRequest,
		uploadIds: unknown,
	): Promise<void> {
		const tracked = await this.ensureOpen(handle, true);
		if (this.options.runtime.getState(tracked.sessionId).isStreaming) {
			throw new RemoteOperationError("busy", "Desktop session is already processing a turn", true);
		}
		// Only now: a prompt refused above must leave its uploads for the retry.
		const attachments = this.uploads.take(handle.key, uploadIds);
		tracked.pendingUserText = prepared.text;
		const at = this.now();
		await this.emitMessage(handle.key, { kind: "user", text, at });
		await this.emitState(handle.key, { status: "running" });
		void this.options.conversations
			.promptInteractiveSession(
				tracked.sessionId,
				attachments.length > 0 ? { ...prepared, attachments } : prepared,
				handle.cwd,
			)
			.catch(async (error: unknown) => {
				log.warn("remote prompt failed", { error: describe(error) });
				await this.emitState(handle.key, {
					status: "error",
					error: { code: "turn_failed", message: safeErrorMessage(error) },
				});
			});
	}

	private async handleRunningChanged(sessionPath: string, running: boolean, sessionId?: string): Promise<void> {
		if (!this.started) return;
		this.scheduleListRefresh();
		if (!running) {
			const tracked = sessionId ? this.tracked.get(sessionId) : undefined;
			if (tracked && !tracked.pinned) this.untrack(tracked, true);
			return;
		}
		try {
			const handle = await this.handleForPath(sessionPath);
			if (!handle) return;
			if (sessionId && !this.tracked.has(sessionId)) {
				handle.sessionId = sessionId;
				const tracked = this.adopt(
					handle,
					{ sessionId, sessionPath, cwd: handle.cwd, listCwd: handle.projectCwd, source: "interactive" },
					false,
				);
				// "Running" is reported once the turn has begun, so the user's message
				// is already in history and `agent_start` may have fired before we
				// subscribed. Announce the turn now instead of waiting for it.
				tracked.lastUserTimestamp = previousUserTimestamp(this.options.runtime.getMessages(sessionId));
				this.stream.emitDesktopUserMessage(tracked);
				void this.emitState(handle.key, { status: "running", ...this.modelFor(sessionId) });
			} else if (!sessionId) {
				await this.ensureOpen(handle, false);
			}
		} catch (error) {
			log.debug("remote mirror could not follow a running session", { error: describe(error) });
		}
	}

	private scheduleListRefresh(): void {
		if (!this.started || this.listTimer) return;
		this.listTimer = setTimeout(() => {
			this.listTimer = undefined;
			this.summariesCache = undefined;
			void this.listSessions()
				.then((sessions) => this.options.emit("session.list", { sessions }))
				.catch((error: unknown) => log.debug("remote list refresh failed", { error: describe(error) }));
		}, this.listRefreshMs);
		this.listTimer.unref?.();
	}

	// ---- questions ----

	private async handleQuestionAsked(request: CodingAgentQuestionFunctionRequest): Promise<void> {
		const handle = await this.handleForSessionId(request.sessionId);
		if (!handle) return;
		const question = toRemoteQuestion(request);
		await this.options.emit("session.input", { kind: "question", request: question }, handle.key);
		await this.emitState(handle.key, { status: "waiting_input", pendingQuestion: question });
	}

	private async handleQuestionResolved(requestId: string, sessionId: string): Promise<void> {
		const handle = await this.handleForSessionId(sessionId);
		if (!handle) return;
		await this.options.emit("session.input", { kind: "resolved", requestId }, handle.key);
		const streaming = handle.sessionId ? this.options.runtime.getState(handle.sessionId).isStreaming : false;
		await this.emitState(handle.key, { status: streaming ? "running" : "idle" });
	}

	private async handleForSessionId(sessionId: string): Promise<SessionHandle | undefined> {
		const tracked = this.tracked.get(sessionId);
		if (tracked) return tracked.handle;
		const path = this.options.runtime.getSessionPath(sessionId);
		if (!path) return undefined;
		const handle = await this.handleForPath(path);
		if (handle) handle.sessionId = sessionId;
		return handle;
	}

	private pendingQuestionPaths(): Set<string> {
		const paths = new Set<string>();
		for (const request of this.options.questions.listPendingQuestions()) {
			const path = this.options.runtime.getSessionPath(request.sessionId);
			if (path) paths.add(path);
		}
		return paths;
	}

	// ---- state & history ----

	private stateFor(handle: SessionHandle): RemoteSessionState {
		const pending = this.options.questions
			.listPendingQuestions()
			.find((request) => request.sessionId === handle.sessionId);
		if (pending) {
			return {
				status: "waiting_input",
				pendingQuestion: toRemoteQuestion(pending),
				...this.modelFor(handle.sessionId),
			};
		}
		if (!handle.sessionId) {
			return { status: this.options.runtime.getRunningSessionPaths().includes(handle.path) ? "running" : "idle" };
		}
		let snapshot: SessionStateSnapshot | undefined;
		try {
			snapshot = this.options.runtime.getState(handle.sessionId);
		} catch {
			snapshot = undefined;
		}
		return {
			status: snapshot?.isStreaming ? "running" : "idle",
			...toRemoteModelState(snapshot),
			contextPercent: snapshot?.contextPercent ?? undefined,
		};
	}

	private modelFor(sessionId: string | undefined): Pick<RemoteSessionState, "model" | "modelKey" | "thinkingLevel"> {
		if (!sessionId) return {};
		try {
			return toRemoteModelState(this.options.runtime.getState(sessionId));
		} catch {
			return {};
		}
	}

	private async historyFor(handle: SessionHandle): Promise<RemoteTranscriptEntry[]> {
		return toTranscript(await this.readHistory(handle));
	}

	private async readHistory(handle: SessionHandle): Promise<HistoryEntry[]> {
		try {
			return handle.sessionId
				? this.options.runtime.getFullHistory(handle.sessionId)
				: (await this.options.runtime.readSessionHistoryFromFile(handle.path)).history;
		} catch (error) {
			log.debug("remote history read failed", { error: describe(error) });
			return (await this.options.runtime.readSessionHistoryFromFile(handle.path)).history;
		}
	}

	private async emitMessage(key: string, payload: RemoteMessageEvent): Promise<void> {
		await this.options.emit("session.message", payload, key);
	}

	private async emitTool(key: string, payload: RemoteToolEvent): Promise<void> {
		await this.options.emit("session.tool", payload, key);
	}

	private async emitState(key: string, payload: RemoteSessionState): Promise<void> {
		await this.options.emit("session.state", this.withPendingQuestion(key, payload), key);
	}

	/**
	 * The turn keeps producing events (usage, retries) while it waits on an
	 * AskUserQuestion; a plain "running" would tell the phone the question is
	 * gone. As long as it is pending, the session is waiting on the user.
	 */
	private withPendingQuestion(key: string, payload: RemoteSessionState): RemoteSessionState {
		if (payload.status !== "running" && payload.status !== "thinking") return payload;
		const pending = this.options.questions.listPendingQuestions().find((request) => {
			const path = this.options.runtime.getSessionPath(request.sessionId);
			return path !== undefined && keyForPath(path) === key;
		});
		return pending ? { ...payload, status: "waiting_input", pendingQuestion: toRemoteQuestion(pending) } : payload;
	}
}

/** 与桌面输入框和自动化任务一致：首个 `@skill:` 提升为 `promptRef` 硬展开，其余保留在正文中。 */
function prepareRemotePrompt(text: string): PromptRequest {
	const prepared = prepareInputPrompt(text);
	const promptRef = preparedPromptRef(prepared);
	return promptRef ? { text: prepared.text, promptRef } : { text: prepared.text };
}

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}
