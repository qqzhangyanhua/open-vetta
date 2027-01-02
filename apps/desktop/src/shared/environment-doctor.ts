import { invokeChannel } from "./ipc-contract.js";

export const ENVIRONMENT_DOCTOR_CHANNELS = {
	scan: invokeChannel<[options?: EnvironmentDoctorScanOptions], EnvironmentDoctorReport>(
		"vetta:environment-doctor:scan",
	),
	updateCli: invokeChannel<[agentId: ExternalCliId], ExternalCliUpdateResult>("vetta:environment-doctor:update-cli"),
} as const;

export type ExternalCliId =
	| "claude-code"
	| "codex"
	| "grok"
	| "cursor-agent"
	| "agy"
	| "omp"
	| "pi"
	| "droid"
	| "opencode";

export type ExternalCliAuthStatus = "signed-in" | "signed-out" | "unknown";

export type ExternalCliInstallGuide =
	| { readonly kind: "command"; readonly command: string }
	| { readonly kind: "url"; readonly url: string };

export type ExternalCliUpdatePlan =
	| {
			readonly kind: "self-update";
			readonly args: readonly string[];
			readonly commandDisplay: string;
	  }
	| {
			readonly kind: "manual-command";
			readonly command: string;
	  }
	| {
			readonly kind: "url";
			readonly url: string;
	  };

export interface ExternalCliStatusItem {
	readonly id: ExternalCliId;
	readonly label: string;
	readonly executable: string;
	readonly installed: boolean;
	readonly binaryPath: string | null;
	readonly installedVersion: string | null;
	readonly latestVersion: string | null;
	readonly updateAvailable: boolean;
	readonly authStatus: ExternalCliAuthStatus;
	readonly signInCommand: string | null;
	readonly installGuide: ExternalCliInstallGuide;
	readonly updatePlan: ExternalCliUpdatePlan | null;
}

export type EnvironmentDoctorCheckId = "git-identity" | "github-cli" | "disk-space" | "recent-hangs";

export type EnvironmentDoctorCheckStatus = "pass" | "warn" | "fail";

export type EnvironmentDoctorCheckFacts =
	| {
			readonly kind: "git-identity";
			readonly gitInstalled: boolean;
			readonly userName: string | null;
			readonly userEmail: string | null;
	  }
	| {
			readonly kind: "github-cli";
			readonly installed: boolean;
			readonly version: string | null;
			readonly authenticated: boolean;
	  }
	| {
			readonly kind: "disk-space";
			readonly freeBytes: number | null;
			readonly targetPath: string;
	  }
	| {
			readonly kind: "recent-hangs";
			readonly count: number;
			readonly worstDurationMs: number | null;
	  };

export interface EnvironmentDoctorCheckItem {
	readonly id: EnvironmentDoctorCheckId;
	readonly status: EnvironmentDoctorCheckStatus;
	readonly facts: EnvironmentDoctorCheckFacts;
	readonly remediationCommand: string | null;
	readonly remediationUrl: string | null;
}

export interface EnvironmentDoctorScanOptions {
	readonly checkUpdates?: boolean;
}

export interface EnvironmentDoctorReport {
	readonly checkedAt: number;
	readonly updatesChecked: boolean;
	readonly agents: readonly ExternalCliStatusItem[];
	readonly checks: readonly EnvironmentDoctorCheckItem[];
}

export type ExternalCliUpdateErrorCode =
	| "agent-busy"
	| "not-installed"
	| "manual-only"
	| "command-failed"
	| "timed-out";

export interface ExternalCliUpdateResult {
	readonly agentId: ExternalCliId;
	readonly ok: boolean;
	readonly previousVersion: string | null;
	readonly currentVersion: string | null;
	readonly output: string;
	readonly errorCode?: ExternalCliUpdateErrorCode;
}
