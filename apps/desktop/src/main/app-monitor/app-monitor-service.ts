import type { RuntimeHost, SessionEvent } from "@vetta/runtime-core";
import type {
	AppMonitorEvent,
	UsageReport,
	UsageReportDay,
	UsageReportSeries,
	UsageTokenTotals,
} from "../../preload/api-types/app-monitor.js";
import { type AbilityLifecycleLogContext, logAbilityLifecycleEvent } from "../abilities/ability-lifecycle-log.js";
import { getAppLogger } from "../logger.js";
import { formatDayKey, getDayBounds, getHourOfDay, getPreviousMonthKey } from "./app-monitor-calendar.js";
import { type AppMonitorData, createDefaultAppMonitorData } from "./app-monitor-data.js";
import { applyAppMonitorEvent, normalizeAmountDelta, normalizeDelta } from "./app-monitor-event-reducers.js";
import {
	type AppMonitorDayBucket,
	type AppMonitorMonthData,
	createDefaultAppMonitorMonthData,
	getAppMonitorMonthKey,
	getOrCreateAppMonitorDayBucket,
} from "./app-monitor-month-data.js";
import { type AppMonitorProfile, createDefaultAppMonitorProfile } from "./app-monitor-profile.js";
import {
	emptyUsageTotals,
	ensureEngagementDay,
	markActiveDay,
	recordToolEnd,
	recordToolStart,
	type SessionEngagementStats,
	updateLongestConversation,
} from "./app-monitor-session-reducers.js";
import {
	appMonitorProfileStore,
	appMonitorStore,
	createAppMonitorMonthStore,
	listPersistedAppMonitorMonths,
} from "./app-monitor-store.js";
import { type AppMonitorUsageSample, recordUsageSample } from "./app-monitor-usage.js";
import { assembleUsageReport, buildUsageReportMonthDays } from "./app-monitor-usage-report.js";
import { runAppMonitorFileMigrations } from "./migrations/index.js";

const ACTIVE_TIMEOUT_MS = 2 * 60 * 1000;
const FLUSH_INTERVAL_MS = 2 * 60 * 1000;
const log = getAppLogger("app-monitor");

export type MonitoredSessionKind = "interactive" | "batch" | "automation";

/**
 * A swarm worker's session. Workers run on their own RuntimeHost, so the host hands over a
 * subscription instead of the RuntimeHost that `monitorSession` needs.
 */
export interface SwarmWorkerSessionSource {
	readonly coordinatorSessionId: string;
	readonly workerSessionId: string;
	subscribe(listener: (event: SessionEvent) => void): () => void;
}

interface SwarmWorkerSubscription {
	readonly coordinatorSessionId: string;
	readonly unsubscribe: () => void;
}

export interface KnowledgeBaseMonitorSnapshot {
	kbCount: number;
	totalSourceFiles: number;
	wikiPageCount: number;
}

export interface KnowledgeBaseProcessingUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	costTotal: number;
}

interface ArchivedUsageMonth {
	days: UsageReportDay[];
	series: UsageReportSeries[];
}

class AppMonitorService {
	private data = createDefaultAppMonitorData();
	private profile: AppMonitorProfile = createDefaultAppMonitorProfile();
	private readonly months = new Map<string, AppMonitorMonthData>();
	private readonly persistedMonthRevisions = new Map<string, number>();
	private initialized = false;
	private visible = false;
	private lastActivityAt = Date.now();
	private lastAccountedAt = Date.now();
	private revision = 0;
	private persistedRevision = 0;
	private flushTimer: ReturnType<typeof setInterval> | undefined;
	private flushPromise: Promise<void> | undefined;
	private readonly runtimeSubscriptions = new Map<string, () => void>();
	private readonly workerSubscriptions = new Map<string, SwarmWorkerSubscription>();
	/** Workers already counted this process, so a reopened worker is not counted twice. */
	private readonly countedWorkers = new Set<string>();
	/** Token usage of each monitored session since it was opened, its swarm workers included. */
	private readonly sessionUsage = new Map<string, UsageTokenTotals>();
	private readonly sessionStats = new Map<string, SessionEngagementStats>();
	private readonly dailySessionStats = new Map<string, SessionEngagementStats>();
	/** Months not held in memory are never written again by this process, so their rows are cached once read. */
	private readonly archivedUsageMonths = new Map<string, ArchivedUsageMonth>();

	async initialize(): Promise<void> {
		if (this.initialized) return;
		try {
			await runAppMonitorFileMigrations(log);
		} catch (error) {
			log.warn("file migration failed", error);
		}
		try {
			this.profile = await appMonitorProfileStore.read();
			await appMonitorProfileStore.write(this.profile);
		} catch (error) {
			log.warn("profile initialization failed, using in-memory defaults", error);
		}
		try {
			this.data = await appMonitorStore.read();
		} catch (error) {
			log.warn("summary initialization failed, using in-memory defaults", error);
		}
		const now = Date.now();
		const monthKeys = new Set([
			getAppMonitorMonthKey(now, this.profile),
			getPreviousMonthKey(now, this.profile.reportingTimeZone),
		]);
		for (const monthKey of monthKeys) {
			try {
				const month = await createAppMonitorMonthStore(monthKey, this.profile).read();
				this.months.set(monthKey, month);
				this.persistedMonthRevisions.set(monthKey, month.revision);
			} catch (error) {
				log.warn("monthly data initialization failed, using in-memory defaults", { month: monthKey }, error);
			}
		}
		this.lastActivityAt = now;
		this.lastAccountedAt = now;
		this.initialized = true;
		this.ensureDayBucket(now);
		this.ensureEngagementDay(now);
		this.flushTimer = setInterval(() => {
			void this.flush();
		}, FLUSH_INTERVAL_MS);
		this.flushTimer.unref?.();
	}

	setWindowVisible(visible: boolean): void {
		const now = Date.now();
		this.accountDuration(now);
		this.visible = visible;
		if (visible) this.lastActivityAt = now;
	}

	recordUserActivity(): void {
		const now = Date.now();
		this.accountDuration(now);
		this.lastActivityAt = now;
	}

	recordEvent(event: AppMonitorEvent): void {
		const now = Date.now();
		this.mutate((data) => {
			applyAppMonitorEvent(data, event, now);
		}, now);
	}

	recordBatchProjectCreated(): void {
		this.mutate((data) => {
			data.batchTasks.projectsCreated += 1;
		});
	}

	recordBatchRunStarted(): void {
		this.mutate((data) => {
			data.batchTasks.runsStarted += 1;
		});
	}

	recordAutomationTaskCreated(): void {
		this.mutate((data) => {
			data.automationTasks.tasksCreated += 1;
		});
	}

	recordAutomationRunStarted(): void {
		this.mutate((data) => {
			data.automationTasks.runsStarted += 1;
		});
	}

	recordKnowledgeBaseManualScan(): void {
		this.mutate((data) => {
			data.knowledgeBase.manualScanCount += 1;
		});
	}

	recordKnowledgeBaseRetryFailed(): void {
		this.mutate((data) => {
			data.knowledgeBase.retryFailedCount += 1;
		});
	}

	recordKnowledgeBaseClearWiki(): void {
		this.mutate((data) => {
			data.knowledgeBase.clearWikiCount += 1;
		});
	}

	recordKnowledgeBaseFilesAdded(count: number): void {
		const normalized = normalizeDelta(count);
		if (normalized === 0) return;
		this.mutate((data) => {
			data.knowledgeBase.filesAdded += normalized;
		});
	}

	recordKnowledgeBaseFilesDeleted(count: number): void {
		const normalized = normalizeDelta(count);
		if (normalized === 0) return;
		this.mutate((data) => {
			data.knowledgeBase.filesDeleted += normalized;
		});
	}

	recordKnowledgeBaseProcessingRound(): void {
		this.mutate((data) => {
			data.knowledgeBase.processingRounds += 1;
		});
	}

	recordKnowledgeBaseProcessingUsage(usage: KnowledgeBaseProcessingUsage): void {
		this.mutate((data) => {
			data.knowledgeBase.processingInputTokens += normalizeDelta(usage.inputTokens);
			data.knowledgeBase.processingOutputTokens += normalizeDelta(usage.outputTokens);
			data.knowledgeBase.processingCacheReadTokens += normalizeDelta(usage.cacheReadTokens);
			data.knowledgeBase.processingCacheWriteTokens += normalizeDelta(usage.cacheWriteTokens);
			data.knowledgeBase.processingCostTotal += normalizeAmountDelta(usage.costTotal);
		});
	}

	recordKnowledgeBaseProcessingResult(filesProcessed: number, filesFailed: number): void {
		const processed = normalizeDelta(filesProcessed);
		const failed = normalizeDelta(filesFailed);
		if (processed === 0 && failed === 0) return;
		this.mutate((data) => {
			data.knowledgeBase.filesProcessed += processed;
			data.knowledgeBase.filesFailed += failed;
		});
	}

	recordKnowledgeBaseSnapshot(snapshot: KnowledgeBaseMonitorSnapshot): void {
		this.mutate((data) => {
			data.knowledgeBase.kbCount = normalizeDelta(snapshot.kbCount);
			data.knowledgeBase.totalSourceFiles = normalizeDelta(snapshot.totalSourceFiles);
			data.knowledgeBase.wikiPageCount = normalizeDelta(snapshot.wikiPageCount);
		});
	}

	getSnapshot(): AppMonitorData {
		const now = Date.now();
		this.accountDuration(now);
		this.ensureEngagementDay(now);
		return structuredClone(this.data);
	}

	/**
	 * Daily token usage across every persisted month plus the live in-memory ones.
	 * Reads happen only when the usage page asks; months already in memory are never re-read from disk.
	 */
	async getUsageReport(): Promise<UsageReport> {
		const now = Date.now();
		const seriesByKey = new Map<string, UsageReportSeries>();
		const days: UsageReportDay[] = [];
		const persistedMonths = await listPersistedAppMonitorMonths();
		for (const monthKey of persistedMonths) {
			if (this.months.has(monthKey)) continue;
			const archived = await this.readArchivedUsageMonth(monthKey);
			days.push(...archived.days);
			for (const entry of archived.series) if (!seriesByKey.has(entry.key)) seriesByKey.set(entry.key, entry);
		}
		for (const month of this.months.values()) {
			days.push(...buildUsageReportMonthDays(month, seriesByKey));
		}
		return assembleUsageReport({
			timeZone: this.profile.reportingTimeZone,
			today: formatDayKey(now, this.profile.reportingTimeZone),
			days,
			seriesByKey,
		});
	}

	private async readArchivedUsageMonth(monthKey: string): Promise<ArchivedUsageMonth> {
		const cached = this.archivedUsageMonths.get(monthKey);
		if (cached) return cached;
		try {
			const month = await createAppMonitorMonthStore(monthKey, this.profile).read();
			const seriesByKey = new Map<string, UsageReportSeries>();
			const archived = { days: buildUsageReportMonthDays(month, seriesByKey), series: [...seriesByKey.values()] };
			this.archivedUsageMonths.set(monthKey, archived);
			return archived;
		} catch (error) {
			log.warn("usage report month read failed", { month: monthKey }, error);
			return { days: [], series: [] };
		}
	}

	monitorSession(runtime: RuntimeHost, sessionId: string, kind: MonitoredSessionKind): void {
		this.mutate((data) => {
			data.sessions[kind] += 1;
		});
		if (this.runtimeSubscriptions.has(sessionId)) return;

		try {
			const unsubscribe = runtime.subscribe(sessionId, (event: SessionEvent) => {
				try {
					this.recordSessionEvent(event);
				} catch (error) {
					log.warn("runtime event recording failed", { sessionId, type: event.type }, error);
				}
			});
			this.runtimeSubscriptions.set(sessionId, unsubscribe);
		} catch (error) {
			log.warn("runtime subscription failed", { sessionId }, error);
		}
	}

	/**
	 * Counts a swarm worker's usage, tools, compactions and errors as part of its coordinator's
	 * session. The worker's turns and messages are not user conversation, so engagement skips them.
	 * Returns the release; stopping the coordinator's monitoring releases its workers too.
	 */
	monitorSwarmWorkerSession(source: SwarmWorkerSessionSource): () => void {
		const { coordinatorSessionId, workerSessionId } = source;
		this.releaseSwarmWorker(workerSessionId);
		if (!this.countedWorkers.has(workerSessionId)) {
			this.countedWorkers.add(workerSessionId);
			this.mutate((data) => {
				data.sessions.swarmWorkers += 1;
			});
		}
		let unsubscribe: () => void;
		try {
			unsubscribe = source.subscribe((event) => {
				try {
					this.recordWorkerEvent(coordinatorSessionId, event);
				} catch (error) {
					log.warn("swarm worker event recording failed", { workerSessionId, type: event.type }, error);
				}
			});
		} catch (error) {
			log.warn("swarm worker subscription failed", { workerSessionId }, error);
			return () => undefined;
		}
		const subscription = { coordinatorSessionId, unsubscribe };
		this.workerSubscriptions.set(workerSessionId, subscription);
		return () => {
			if (this.workerSubscriptions.get(workerSessionId) === subscription) this.releaseSwarmWorker(workerSessionId);
		};
	}

	/** Usage of a monitored session since it was opened, with its swarm workers' usage added in. */
	readSessionUsage(sessionId: string): UsageTokenTotals {
		return { ...(this.sessionUsage.get(sessionId) ?? emptyUsageTotals()) };
	}

	private releaseSwarmWorker(workerSessionId: string): void {
		const subscription = this.workerSubscriptions.get(workerSessionId);
		if (!subscription) return;
		this.workerSubscriptions.delete(workerSessionId);
		try {
			subscription.unsubscribe();
		} catch (error) {
			log.warn("swarm worker unsubscribe failed", { workerSessionId }, error);
		}
	}

	stopMonitoringSession(sessionId: string): void {
		for (const [workerSessionId, subscription] of [...this.workerSubscriptions]) {
			if (subscription.coordinatorSessionId === sessionId) this.releaseSwarmWorker(workerSessionId);
		}
		this.sessionUsage.delete(sessionId);
		const unsubscribe = this.runtimeSubscriptions.get(sessionId);
		if (!unsubscribe) return;
		try {
			unsubscribe();
		} catch (error) {
			log.warn("runtime unsubscribe failed", { sessionId }, error);
		}
		this.runtimeSubscriptions.delete(sessionId);
		this.sessionStats.delete(sessionId);
		for (const key of this.dailySessionStats.keys()) {
			if (key.endsWith(`\0${sessionId}`)) this.dailySessionStats.delete(key);
		}
	}

	async flush(): Promise<void> {
		this.accountDuration(Date.now());
		const dirtyMonths = [...this.months.entries()].filter(
			([monthKey, month]) => month.revision !== this.persistedMonthRevisions.get(monthKey),
		);
		if (this.revision === this.persistedRevision && dirtyMonths.length === 0) return;
		if (this.flushPromise) {
			await this.flushPromise;
			if (
				this.revision !== this.persistedRevision ||
				[...this.months.entries()].some(
					([monthKey, month]) => month.revision !== this.persistedMonthRevisions.get(monthKey),
				)
			) {
				await this.flush();
			}
			return;
		}

		const snapshot = this.revision === this.persistedRevision ? undefined : structuredClone(this.data);
		const snapshotRevision = this.revision;
		const monthSnapshots = dirtyMonths.map(([monthKey, month]) => ({
			monthKey,
			revision: month.revision,
			snapshot: structuredClone(month),
		}));
		const writes: Promise<void>[] = [];
		if (snapshot) writes.push(appMonitorStore.write(snapshot));
		for (const month of monthSnapshots) {
			writes.push(createAppMonitorMonthStore(month.monthKey, this.profile).write(month.snapshot));
		}
		this.flushPromise = Promise.all(writes)
			.then(() => {
				if (snapshot) this.persistedRevision = Math.max(this.persistedRevision, snapshotRevision);
				for (const month of monthSnapshots) {
					this.persistedMonthRevisions.set(
						month.monthKey,
						Math.max(this.persistedMonthRevisions.get(month.monthKey) ?? 0, month.revision),
					);
				}
			})
			.catch((error: unknown) => {
				log.warn("periodic flush failed", error);
			})
			.finally(() => {
				this.flushPromise = undefined;
			});
		return this.flushPromise;
	}

	async shutdown(): Promise<void> {
		if (this.flushTimer) {
			clearInterval(this.flushTimer);
			this.flushTimer = undefined;
		}
		for (const sessionId of [...this.runtimeSubscriptions.keys()]) {
			this.stopMonitoringSession(sessionId);
		}
		for (const workerSessionId of [...this.workerSubscriptions.keys()]) {
			this.releaseSwarmWorker(workerSessionId);
		}
		await this.flush();
	}

	private accountDuration(now: number): void {
		if (!this.initialized || now <= this.lastAccountedAt) return;
		const from = this.lastAccountedAt;
		this.lastAccountedAt = now;

		if (!this.visible) {
			this.addDuration("backgroundMs", from, now);
			return;
		}

		const activeUntil = this.lastActivityAt + ACTIVE_TIMEOUT_MS;
		const activeEnd = Math.min(now, Math.max(from, activeUntil));
		if (activeEnd > from) {
			this.addDuration("foregroundActiveMs", from, activeEnd);
		}
		if (now > activeEnd) {
			this.addDuration("foregroundInactiveMs", activeEnd, now);
		}
	}

	private addDuration(key: keyof AppMonitorData["durations"], from: number, to: number): void {
		if (to <= from) return;
		let cursor = from;
		while (cursor < to) {
			const nextBoundary = Math.min(to, getDayBounds(cursor, this.profile.reportingTimeZone).endUtc);
			const durationMs = nextBoundary - cursor;
			if (durationMs <= 0) break;
			this.mutate((data) => {
				data.durations[key] += durationMs;
				if (key === "foregroundActiveMs") {
					markActiveDay(data, cursor, this.profile.reportingTimeZone);
					data.engagement.todayForegroundActiveMs += durationMs;
				}
			}, cursor);
			cursor = nextBoundary;
		}
	}

	private recordSessionEvent(event: SessionEvent): void {
		if (event.channel === "assistant") {
			if (event.type === "done" || event.type === "error") {
				this.recordSessionMessage(event.sessionId, event.timestamp);
			}
			return;
		}
		if (event.type === "session.lifecycle") {
			if (event.phase === "turn_start") this.recordSessionTurn(event.sessionId, event.timestamp);
			return;
		}
		this.recordWorkEvent(event.sessionId, event);
	}

	private recordWorkerEvent(coordinatorSessionId: string, event: SessionEvent): void {
		if (event.type === "session.lifecycle") return;
		this.recordWorkEvent(coordinatorSessionId, event);
	}

	/** Tools, usage, compactions and errors; `sessionId` is the session the usage is counted toward. */
	private recordWorkEvent(sessionId: string, event: SessionEvent): void {
		if (event.channel === "assistant") return;
		switch (event.type) {
			case "tool.start":
				this.mutate((data) => {
					data.tools.started += 1;
					recordToolStart(data, event.toolName);
				}, event.timestamp);
				break;
			case "tool.end":
				this.mutate((data) => {
					data.tools.completed += 1;
					if (event.isError) data.tools.failed += 1;
					data.tools.totalDurationMs += Math.max(0, event.durationMs);
					recordToolEnd(data, event.toolName, event.isError, event.durationMs);
				}, event.timestamp);
				break;
			case "usage.update": {
				const hour = getHourOfDay(event.timestamp, this.profile.reportingTimeZone);
				const sample: AppMonitorUsageSample = {
					input: event.input,
					output: event.output,
					cacheRead: event.cacheRead,
					cacheWrite: event.cacheWrite,
					costTotal: event.costTotal,
					...(event.model ? { model: { provider: event.model.provider, id: event.model.id } } : {}),
				};
				this.mutate((data) => {
					recordUsageSample(data.usage, sample, hour);
				}, event.timestamp);
				this.addSessionUsage(sessionId, sample);
				break;
			}
			case "compaction.start":
				this.mutate((data) => {
					data.compactions.started += 1;
				}, event.timestamp);
				break;
			case "compaction.end":
				this.mutate((data) => {
					data.compactions[event.success ? "succeeded" : "failed"] += 1;
				}, event.timestamp);
				break;
			case "error":
				this.mutate((data) => {
					data.errors[event.error.origin] += 1;
				}, event.timestamp);
				break;
		}
	}

	private addSessionUsage(sessionId: string, sample: AppMonitorUsageSample): void {
		const totals = this.sessionUsage.get(sessionId) ?? emptyUsageTotals();
		totals.inputTokens += Math.max(0, sample.input);
		totals.outputTokens += Math.max(0, sample.output);
		totals.cacheReadTokens += Math.max(0, sample.cacheRead);
		totals.cacheWriteTokens += Math.max(0, sample.cacheWrite);
		totals.costTotal += Math.max(0, sample.costTotal);
		totals.requests += 1;
		this.sessionUsage.set(sessionId, totals);
	}

	private ensureEngagementDay(timestamp: number): void {
		const dayKey = formatDayKey(timestamp, this.profile.reportingTimeZone);
		if (this.data.engagement.currentDay === dayKey) return;
		this.mutate((data) => {
			ensureEngagementDay(data, dayKey);
		}, timestamp);
	}

	private recordSessionTurn(sessionId: string, timestamp: number): void {
		const stats = this.sessionStats.get(sessionId) ?? { turns: 0, messages: 0 };
		stats.turns += 1;
		this.sessionStats.set(sessionId, stats);
		const dailyStats = this.getDailySessionStats(sessionId, timestamp);
		dailyStats.turns += 1;
		this.mutate(
			(data) => {
				data.sessions.turns += 1;
				markActiveDay(data, timestamp, this.profile.reportingTimeZone);
				updateLongestConversation(data, stats);
			},
			timestamp,
			(data) => {
				data.sessions.turns += 1;
				markActiveDay(data, timestamp, this.profile.reportingTimeZone);
				updateLongestConversation(data, dailyStats);
			},
		);
	}

	private recordSessionMessage(sessionId: string, timestamp: number): void {
		const stats = this.sessionStats.get(sessionId) ?? { turns: 0, messages: 0 };
		stats.messages += 1;
		this.sessionStats.set(sessionId, stats);
		const dailyStats = this.getDailySessionStats(sessionId, timestamp);
		dailyStats.messages += 1;
		this.mutate(
			(data) => {
				data.sessions.messages += 1;
				markActiveDay(data, timestamp, this.profile.reportingTimeZone);
				data.engagement.todayMessages += 1;
				updateLongestConversation(data, stats);
			},
			timestamp,
			(data) => {
				data.sessions.messages += 1;
				markActiveDay(data, timestamp, this.profile.reportingTimeZone);
				data.engagement.todayMessages += 1;
				updateLongestConversation(data, dailyStats);
			},
		);
	}

	private getDailySessionStats(sessionId: string, timestamp: number): SessionEngagementStats {
		const dayKey = formatDayKey(timestamp, this.profile.reportingTimeZone);
		const key = `${dayKey}\0${sessionId}`;
		const stats = this.dailySessionStats.get(key) ?? { turns: 0, messages: 0 };
		this.dailySessionStats.set(key, stats);
		return stats;
	}

	private mutate(
		update: (data: AppMonitorData) => void,
		timestamp = Date.now(),
		updateDaily: (data: AppMonitorData) => void = update,
	): void {
		try {
			update(this.data);
			this.data.updatedAt = timestamp;
			this.revision += 1;
		} catch (error) {
			log.warn("in-memory update failed", error);
		}
		if (!this.initialized) return;
		try {
			const bucket = this.ensureDayBucket(timestamp);
			updateDaily(bucket.data);
			bucket.data.updatedAt = timestamp;
			this.touchMonth(timestamp);
		} catch (error) {
			log.warn("daily in-memory update failed", error);
		}
	}

	private ensureDayBucket(timestamp: number): AppMonitorDayBucket {
		const monthKey = getAppMonitorMonthKey(timestamp, this.profile);
		let month = this.months.get(monthKey);
		if (!month) {
			month = createDefaultAppMonitorMonthData(monthKey, this.profile, timestamp);
			this.months.set(monthKey, month);
			this.persistedMonthRevisions.set(monthKey, 0);
		}
		const dayKey = formatDayKey(timestamp, this.profile.reportingTimeZone);
		const existing = month.days[dayKey];
		if (existing) return existing;
		const bucket = getOrCreateAppMonitorDayBucket(month, timestamp);
		this.touchMonth(timestamp);
		return bucket;
	}

	private touchMonth(timestamp: number): void {
		const monthKey = getAppMonitorMonthKey(timestamp, this.profile);
		const month = this.months.get(monthKey);
		if (!month) return;
		month.updatedAt = timestamp;
		month.revision += 1;
	}
}

const appMonitor = new AppMonitorService();

export function initializeAppMonitor(): Promise<void> {
	return appMonitor.initialize();
}

export function setAppMonitorWindowVisible(visible: boolean): void {
	appMonitor.setWindowVisible(visible);
}

export function recordAppMonitorUserActivity(): void {
	appMonitor.recordUserActivity();
}

export function recordAppMonitorEvent(event: AppMonitorEvent, logContext?: AbilityLifecycleLogContext): void {
	appMonitor.recordEvent(event);
	if (event.type === "resource.lifecycle") {
		try {
			logAbilityLifecycleEvent(event, logContext);
		} catch {
			// Logging must not affect the lifecycle operation or monitoring data.
		}
	}
}

export function recordBatchProjectCreated(): void {
	appMonitor.recordBatchProjectCreated();
}

export function recordBatchRunStarted(): void {
	appMonitor.recordBatchRunStarted();
}

export function recordAutomationTaskCreated(): void {
	appMonitor.recordAutomationTaskCreated();
}

export function recordAutomationRunStarted(): void {
	appMonitor.recordAutomationRunStarted();
}

export function recordKnowledgeBaseManualScan(): void {
	appMonitor.recordKnowledgeBaseManualScan();
}

export function recordKnowledgeBaseRetryFailed(): void {
	appMonitor.recordKnowledgeBaseRetryFailed();
}

export function recordKnowledgeBaseClearWiki(): void {
	appMonitor.recordKnowledgeBaseClearWiki();
}

export function recordKnowledgeBaseFilesAdded(count: number): void {
	appMonitor.recordKnowledgeBaseFilesAdded(count);
}

export function recordKnowledgeBaseFilesDeleted(count: number): void {
	appMonitor.recordKnowledgeBaseFilesDeleted(count);
}

export function recordKnowledgeBaseProcessingRound(): void {
	appMonitor.recordKnowledgeBaseProcessingRound();
}

export function recordKnowledgeBaseProcessingUsage(usage: KnowledgeBaseProcessingUsage): void {
	appMonitor.recordKnowledgeBaseProcessingUsage(usage);
}

export function recordKnowledgeBaseProcessingResult(filesProcessed: number, filesFailed: number): void {
	appMonitor.recordKnowledgeBaseProcessingResult(filesProcessed, filesFailed);
}

export function recordKnowledgeBaseSnapshot(snapshot: KnowledgeBaseMonitorSnapshot): void {
	appMonitor.recordKnowledgeBaseSnapshot(snapshot);
}

export function getAppMonitorSnapshot(): AppMonitorData {
	return appMonitor.getSnapshot();
}

export function getAppMonitorUsageReport(): Promise<UsageReport> {
	return appMonitor.getUsageReport();
}

export function monitorRuntimeSession(runtime: RuntimeHost, sessionId: string, kind: MonitoredSessionKind): void {
	appMonitor.monitorSession(runtime, sessionId, kind);
}

export function monitorSwarmWorkerSession(source: SwarmWorkerSessionSource): () => void {
	return appMonitor.monitorSwarmWorkerSession(source);
}

export function readMonitoredSessionUsage(sessionId: string): UsageTokenTotals {
	return appMonitor.readSessionUsage(sessionId);
}

export function stopMonitoringRuntimeSession(sessionId: string): void {
	appMonitor.stopMonitoringSession(sessionId);
}

export function shutdownAppMonitor(): Promise<void> {
	return appMonitor.shutdown();
}
