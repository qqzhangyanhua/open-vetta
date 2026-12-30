import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getVettaHomePath } from "@vetta/action-rpc";
import { atomicWriteJSONAsync } from "@vetta/toolkit/atomic-write";
import {
	DEFAULT_WORKSPACE_PROFILE_ID,
	SYSTEM_AGENT_ACCOUNT_ID,
	type WorkspaceProfileColor,
} from "../../shared/agent-accounts-ipc.js";
import { computeProfileInitials, normalizeWorkspacePath, sanitizeEnvOverrides } from "./routing.js";

export const AGENT_ACCOUNTS_SCHEMA_VERSION = 1;

export interface StoredClaudeAccount {
	readonly id: string;
	readonly label: string;
	readonly email: string | null;
	readonly organizationName: string | null;
	readonly organizationUuid: string | null;
	readonly accountUuid: string | null;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface StoredCodexAccount {
	readonly id: string;
	readonly label: string;
	readonly email: string | null;
	readonly planLabel: string | null;
	readonly workspaceLabel: string | null;
	readonly providerAccountId: string | null;
	readonly workspaceAccountId: string | null;
	readonly expiresAt: number | null;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface StoredWorkspaceProfile {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly initials: string;
	readonly color: WorkspaceProfileColor;
	readonly claudeAccountId: string | null;
	readonly codexAccountId: string | null;
	readonly envOverrides: Readonly<Record<string, string>>;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly lastUsedAt: number;
}

export interface AgentAccountsDocument {
	readonly schemaVersion: number;
	readonly activeProfileId: string;
	readonly activeClaudeAccountId: string;
	readonly activeCodexAccountId: string;
	readonly claudeAccounts: readonly StoredClaudeAccount[];
	readonly codexAccounts: readonly StoredCodexAccount[];
	readonly profiles: readonly StoredWorkspaceProfile[];
	readonly workspaceBindings: Readonly<Record<string, string>>;
	readonly spaceBindings: Readonly<Record<string, string>>;
}

const VALID_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_COLORS = new Set<WorkspaceProfileColor>(["primary", "emerald", "amber", "muted"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function readTimestamp(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

function readColor(value: unknown): WorkspaceProfileColor {
	return typeof value === "string" && VALID_COLORS.has(value as WorkspaceProfileColor)
		? (value as WorkspaceProfileColor)
		: "primary";
}

export function createDefaultWorkspaceProfile(now: number): StoredWorkspaceProfile {
	const name = "Default";
	return {
		id: DEFAULT_WORKSPACE_PROFILE_ID,
		name,
		description: "",
		initials: computeProfileInitials(name),
		color: "primary",
		claudeAccountId: null,
		codexAccountId: null,
		envOverrides: {},
		createdAt: now,
		updatedAt: now,
		lastUsedAt: now,
	};
}

export function createDefaultAgentAccountsDocument(now: number = Date.now()): AgentAccountsDocument {
	return {
		schemaVersion: AGENT_ACCOUNTS_SCHEMA_VERSION,
		activeProfileId: DEFAULT_WORKSPACE_PROFILE_ID,
		activeClaudeAccountId: SYSTEM_AGENT_ACCOUNT_ID,
		activeCodexAccountId: SYSTEM_AGENT_ACCOUNT_ID,
		claudeAccounts: [],
		codexAccounts: [],
		profiles: [createDefaultWorkspaceProfile(now)],
		workspaceBindings: {},
		spaceBindings: {},
	};
}

export function isValidManagedAccountId(id: string): boolean {
	return id !== SYSTEM_AGENT_ACCOUNT_ID && VALID_ID.test(id);
}

export function isValidWorkspaceProfileId(id: string): boolean {
	return VALID_ID.test(id);
}

export function normalizeAgentAccountsDocument(raw: unknown, now: number = Date.now()): AgentAccountsDocument {
	if (!isRecord(raw)) return createDefaultAgentAccountsDocument(now);

	const claudeIds = new Set<string>();
	const claudeAccounts: StoredClaudeAccount[] = [];
	for (const item of Array.isArray(raw.claudeAccounts) ? raw.claudeAccounts : []) {
		if (
			!isRecord(item) ||
			typeof item.id !== "string" ||
			!isValidManagedAccountId(item.id) ||
			claudeIds.has(item.id)
		) {
			continue;
		}
		claudeIds.add(item.id);
		const createdAt = readTimestamp(item.createdAt, now);
		const email = readOptionalString(item.email);
		const label = readOptionalString(item.label) ?? email ?? item.id;
		claudeAccounts.push({
			id: item.id,
			label,
			email,
			organizationName: readOptionalString(item.organizationName),
			organizationUuid: readOptionalString(item.organizationUuid),
			accountUuid: readOptionalString(item.accountUuid),
			createdAt,
			updatedAt: readTimestamp(item.updatedAt, createdAt),
		});
	}

	const codexIds = new Set<string>();
	const codexAccounts: StoredCodexAccount[] = [];
	for (const item of Array.isArray(raw.codexAccounts) ? raw.codexAccounts : []) {
		if (
			!isRecord(item) ||
			typeof item.id !== "string" ||
			!isValidManagedAccountId(item.id) ||
			codexIds.has(item.id)
		) {
			continue;
		}
		codexIds.add(item.id);
		const createdAt = readTimestamp(item.createdAt, now);
		const email = readOptionalString(item.email);
		const label = readOptionalString(item.label) ?? email ?? item.id;
		const expiresAt =
			typeof item.expiresAt === "number" && Number.isFinite(item.expiresAt) ? Math.trunc(item.expiresAt) : null;
		codexAccounts.push({
			id: item.id,
			label,
			email,
			planLabel: readOptionalString(item.planLabel),
			workspaceLabel: readOptionalString(item.workspaceLabel),
			providerAccountId: readOptionalString(item.providerAccountId),
			workspaceAccountId: readOptionalString(item.workspaceAccountId),
			expiresAt,
			createdAt,
			updatedAt: readTimestamp(item.updatedAt, createdAt),
		});
	}

	const resolveAccountRef = (value: unknown, validIds: ReadonlySet<string>): string | null => {
		if (value === null || value === undefined || value === "") return null;
		if (typeof value !== "string") return null;
		if (value === SYSTEM_AGENT_ACCOUNT_ID || validIds.has(value)) return value;
		return null;
	};

	const profileIds = new Set<string>();
	const profiles: StoredWorkspaceProfile[] = [];
	for (const item of Array.isArray(raw.profiles) ? raw.profiles : []) {
		if (
			!isRecord(item) ||
			typeof item.id !== "string" ||
			!isValidWorkspaceProfileId(item.id) ||
			profileIds.has(item.id)
		) {
			continue;
		}
		profileIds.add(item.id);
		const createdAt = readTimestamp(item.createdAt, now);
		const name = readOptionalString(item.name) ?? (item.id === DEFAULT_WORKSPACE_PROFILE_ID ? "Default" : item.id);
		profiles.push({
			id: item.id,
			name,
			description: typeof item.description === "string" ? item.description.trim().slice(0, 200) : "",
			initials: computeProfileInitials(name),
			color: readColor(item.color),
			claudeAccountId: resolveAccountRef(item.claudeAccountId, claudeIds),
			codexAccountId: resolveAccountRef(item.codexAccountId, codexIds),
			envOverrides: sanitizeEnvOverrides(item.envOverrides),
			createdAt,
			updatedAt: readTimestamp(item.updatedAt, createdAt),
			lastUsedAt: readTimestamp(item.lastUsedAt, createdAt),
		});
	}

	if (!profileIds.has(DEFAULT_WORKSPACE_PROFILE_ID)) {
		profiles.unshift(createDefaultWorkspaceProfile(now));
		profileIds.add(DEFAULT_WORKSPACE_PROFILE_ID);
	}

	const activeProfileId =
		typeof raw.activeProfileId === "string" && profileIds.has(raw.activeProfileId)
			? raw.activeProfileId
			: DEFAULT_WORKSPACE_PROFILE_ID;
	const activeClaudeAccountId =
		typeof raw.activeClaudeAccountId === "string" && claudeIds.has(raw.activeClaudeAccountId)
			? raw.activeClaudeAccountId
			: SYSTEM_AGENT_ACCOUNT_ID;
	const activeCodexAccountId =
		typeof raw.activeCodexAccountId === "string" && codexIds.has(raw.activeCodexAccountId)
			? raw.activeCodexAccountId
			: SYSTEM_AGENT_ACCOUNT_ID;

	const workspaceBindings: Record<string, string> = {};
	if (isRecord(raw.workspaceBindings)) {
		for (const [rawPath, profileId] of Object.entries(raw.workspaceBindings)) {
			if (typeof profileId !== "string" || !profileIds.has(profileId)) continue;
			const normalized = normalizeWorkspacePath(rawPath);
			if (!normalized) continue;
			workspaceBindings[normalized] = profileId;
		}
	}

	const spaceBindings: Record<string, string> = {};
	if (isRecord(raw.spaceBindings)) {
		for (const [spaceId, profileId] of Object.entries(raw.spaceBindings)) {
			const trimmedSpace = spaceId.trim();
			if (!trimmedSpace || typeof profileId !== "string" || !profileIds.has(profileId)) continue;
			spaceBindings[trimmedSpace] = profileId;
		}
	}

	return {
		schemaVersion: AGENT_ACCOUNTS_SCHEMA_VERSION,
		activeProfileId,
		activeClaudeAccountId,
		activeCodexAccountId,
		claudeAccounts,
		codexAccounts,
		profiles,
		workspaceBindings,
		spaceBindings,
	};
}

export function defaultAgentAccountsStorePath(vettaHome: string = getVettaHomePath()): string {
	return join(vettaHome, "agent-accounts.v1.json");
}

export function defaultManagedAccountsRoot(vettaHome: string = getVettaHomePath()): string {
	return join(vettaHome, "agent-accounts");
}

export class AgentAccountsStore {
	private cached: AgentAccountsDocument | null = null;
	private writeQueue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly filePath: string = defaultAgentAccountsStorePath(),
		private readonly now: () => number = Date.now,
	) {}

	getPath(): string {
		return this.filePath;
	}

	readSync(): AgentAccountsDocument {
		if (this.cached) return this.cached;
		if (!existsSync(this.filePath)) {
			this.cached = createDefaultAgentAccountsDocument(this.now());
			return this.cached;
		}
		try {
			const raw = readFileSync(this.filePath, "utf8");
			const parsed: unknown = JSON.parse(raw);
			this.cached = normalizeAgentAccountsDocument(parsed, this.now());
			return this.cached;
		} catch {
			// 损坏文件留档，避免用户已有其他数据无声丢失。
			try {
				const raw = readFileSync(this.filePath, "utf8");
				writeFileSync(`${this.filePath}.corrupt-${this.now()}`, raw, "utf8");
			} catch {
				// Ignore backup failure.
			}
			this.cached = createDefaultAgentAccountsDocument(this.now());
			return this.cached;
		}
	}

	async update(updater: (current: AgentAccountsDocument) => AgentAccountsDocument): Promise<AgentAccountsDocument> {
		const run = async (): Promise<AgentAccountsDocument> => {
			const current = this.readSync();
			const next = normalizeAgentAccountsDocument(updater(current), this.now());
			mkdirSync(dirname(this.filePath), { recursive: true });
			await atomicWriteJSONAsync(this.filePath, next);
			this.cached = next;
			return next;
		};
		const task = this.writeQueue.then(run, run);
		this.writeQueue = task.catch(() => undefined);
		return task;
	}

	invalidateCache(): void {
		this.cached = null;
	}
}
