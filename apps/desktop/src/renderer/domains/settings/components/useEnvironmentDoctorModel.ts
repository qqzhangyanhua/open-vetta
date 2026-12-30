import type {
	EnvironmentDoctorCheckItem,
	EnvironmentDoctorCheckStatus,
	EnvironmentDoctorReport,
	ExternalCliId,
	ExternalCliStatusItem,
	ExternalCliUpdateResult,
} from "@preload/api-types/environment-doctor";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SETTINGS_SECTION } from "../registry";
import { recordSettingsUsage } from "./recordSettingsUsage";

const COPIED_FEEDBACK_MS = 1_500;
const GIB = 1024 ** 3;

export interface ExternalCliFeedbackBanner {
	readonly agentId: ExternalCliId;
	readonly tone: "success" | "error";
	readonly message: string;
	readonly detail: string | null;
}

export interface EnvironmentDoctorCheckRowView {
	readonly id: EnvironmentDoctorCheckItem["id"];
	readonly title: string;
	readonly summary: string;
	readonly status: EnvironmentDoctorCheckStatus;
	readonly remediationCommand: string | null;
	readonly remediationUrl: string | null;
}

export interface EnvironmentDoctorSectionLabels {
	readonly externalClisTitle: string;
	readonly externalClisDescription: string;
	readonly externalClisLoading: string;
	readonly redetect: string;
	readonly redetecting: string;
	readonly checkUpdates: string;
	readonly checkingUpdates: string;
	readonly showNotInstalled: (count: number) => string;
	readonly hideNotInstalled: string;
	readonly allMissingHint: string;
	readonly versionUnknown: string;
	readonly upToDate: string;
	readonly updateAvailable: (version: string) => string;
	readonly signedIn: string;
	readonly signedOut: string;
	readonly notInstalled: string;
	readonly update: string;
	readonly updating: string;
	readonly copyUpgrade: string;
	readonly copyInstall: string;
	readonly copySignIn: string;
	readonly openDocs: string;
	readonly copied: string;
	readonly doctorTitle: string;
	readonly doctorDescription: string;
	readonly doctorLoading: string;
	readonly doctorCopyFix: string;
	readonly doctorOpenGuide: string;
}

export interface EnvironmentDoctorModel {
	readonly available: boolean;
	readonly loading: boolean;
	readonly scanPhase: "idle" | "detecting" | "checking-updates";
	readonly updatingAgentId: ExternalCliId | null;
	readonly copiedKey: string | null;
	readonly uninstalledExpanded: boolean;
	readonly updatesChecked: boolean;
	readonly error: string | null;
	readonly feedback: ExternalCliFeedbackBanner | null;
	readonly installedAgents: readonly ExternalCliStatusItem[];
	readonly uninstalledAgents: readonly ExternalCliStatusItem[];
	readonly checks: readonly EnvironmentDoctorCheckRowView[];
	readonly labels: EnvironmentDoctorSectionLabels;
	readonly actions: {
		readonly redetect: () => Promise<void>;
		readonly checkUpdates: () => Promise<void>;
		readonly updateCli: (agentId: ExternalCliId) => Promise<void>;
		readonly copyCommand: (copyKey: string, command: string) => Promise<void>;
		readonly openUrl: (url: string) => void;
		readonly toggleUninstalled: () => void;
	};
}

function getEnvironmentDoctorApi() {
	const vetta = window.vetta as Partial<typeof window.vetta> | undefined;
	return vetta?.environmentDoctor;
}

function formatGiB(bytes: number): string {
	return `${(bytes / GIB).toFixed(1)} GB`;
}

function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export function useEnvironmentDoctorModel(): EnvironmentDoctorModel {
	const { t } = useTranslation("settings");
	const [report, setReport] = useState<EnvironmentDoctorReport | null>(null);
	const [scanPhase, setScanPhase] = useState<"idle" | "detecting" | "checking-updates">("idle");
	const [updatingAgentId, setUpdatingAgentId] = useState<ExternalCliId | null>(null);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const [uninstalledExpanded, setUninstalledExpanded] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [feedback, setFeedback] = useState<ExternalCliFeedbackBanner | null>(null);
	const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const apiAvailable = Boolean(getEnvironmentDoctorApi());

	useEffect(() => {
		return () => {
			if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
		};
	}, []);

	const runScan = useCallback(async (checkUpdates: boolean) => {
		const api = getEnvironmentDoctorApi();
		if (!api) return;
		setScanPhase(checkUpdates ? "checking-updates" : "detecting");
		setError(null);
		try {
			const next = await api.scan({ checkUpdates });
			setReport(next);
		} catch (err) {
			setError(messageOf(err));
		} finally {
			setScanPhase("idle");
		}
	}, []);

	useEffect(() => {
		if (!apiAvailable) return;
		void runScan(false);
	}, [apiAvailable, runScan]);

	const redetect = useCallback(async () => {
		setFeedback(null);
		await runScan(false);
	}, [runScan]);

	const checkUpdates = useCallback(async () => {
		setFeedback(null);
		await runScan(true);
		recordSettingsUsage({
			tab: "environment",
			action: "tested",
			target: "external-clis",
			value: "check-updates",
		});
	}, [runScan]);

	const buildFeedbackForResult = useCallback(
		(label: string, result: ExternalCliUpdateResult): ExternalCliFeedbackBanner => {
			if (result.ok) {
				const message = result.currentVersion
					? t("environmentExternalClis.updatedSuccess", {
							label,
							version: result.currentVersion,
						})
					: t("environmentExternalClis.updatedCompleted", { label });
				return {
					agentId: result.agentId,
					tone: "success",
					message,
					detail: null,
				};
			}
			let message: string;
			switch (result.errorCode) {
				case "agent-busy":
					message = t("environmentExternalClis.errorBusy", { label });
					break;
				case "not-installed":
					message = t("environmentExternalClis.errorNotInstalled", { label });
					break;
				case "manual-only":
					message = t("environmentExternalClis.errorManualOnly", { label });
					break;
				case "timed-out":
					message = t("environmentExternalClis.errorTimedOut", { label });
					break;
				default:
					message = t("environmentExternalClis.errorFailed", { label });
					break;
			}
			return {
				agentId: result.agentId,
				tone: "error",
				message,
				detail: result.output ? result.output : null,
			};
		},
		[t],
	);

	const updateCli = useCallback(
		async (agentId: ExternalCliId) => {
			const api = getEnvironmentDoctorApi();
			if (!api) return;
			const target = report?.agents.find((agent) => agent.id === agentId);
			const label = target?.label ?? agentId;
			setUpdatingAgentId(agentId);
			setFeedback(null);
			setError(null);
			try {
				const result = await api.updateCli(agentId);
				setFeedback(buildFeedbackForResult(label, result));
				if (result.ok) {
					const refreshed = await api.scan({ checkUpdates: report?.updatesChecked === true });
					setReport(refreshed);
					recordSettingsUsage({
						tab: "environment",
						action: "reinstalled",
						target: "external-cli",
						value: agentId,
					});
				}
			} catch (err) {
				setFeedback({
					agentId,
					tone: "error",
					message: t("environmentExternalClis.errorFailed", { label }),
					detail: messageOf(err),
				});
			} finally {
				setUpdatingAgentId(null);
			}
		},
		[buildFeedbackForResult, report?.agents, report?.updatesChecked, t],
	);

	const copyCommand = useCallback(async (copyKey: string, command: string) => {
		try {
			await navigator.clipboard.writeText(command);
			setCopiedKey(copyKey);
			if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
			copiedTimerRef.current = setTimeout(() => {
				setCopiedKey((current) => (current === copyKey ? null : current));
			}, COPIED_FEEDBACK_MS);
		} catch (err) {
			setError(messageOf(err));
		}
	}, []);

	const openUrl = useCallback((url: string) => {
		void window.vetta.shell.openExternal(url).catch((err: unknown) => setError(messageOf(err)));
	}, []);

	const toggleUninstalled = useCallback(() => {
		setUninstalledExpanded((prev) => !prev);
	}, []);

	const { installedAgents, uninstalledAgents } = useMemo(() => {
		const agents = report?.agents ?? [];
		return {
			installedAgents: agents.filter((agent) => agent.installed),
			uninstalledAgents: agents.filter((agent) => !agent.installed),
		};
	}, [report?.agents]);

	const checks = useMemo<readonly EnvironmentDoctorCheckRowView[]>(() => {
		if (!report) return [];
		return report.checks.map((item): EnvironmentDoctorCheckRowView => {
			if (item.facts.kind === "git-identity") {
				const { gitInstalled, userName, userEmail } = item.facts;
				const summary = !gitInstalled
					? t("environmentDoctor.gitIdentityMissingGit")
					: userName && userEmail
						? t("environmentDoctor.gitIdentityPass", { name: userName, email: userEmail })
						: !userName && !userEmail
							? t("environmentDoctor.gitIdentityMissingBoth")
							: !userName
								? t("environmentDoctor.gitIdentityMissingName", { email: userEmail ?? "" })
								: t("environmentDoctor.gitIdentityMissingEmail", { name: userName ?? "" });
				return {
					id: item.id,
					title: t("environmentDoctor.gitIdentityTitle"),
					summary,
					status: item.status,
					remediationCommand: item.remediationCommand,
					remediationUrl: item.remediationUrl,
				};
			}
			if (item.facts.kind === "github-cli") {
				const { installed, version, authenticated } = item.facts;
				const versionSuffix = version ? ` · v${version}` : "";
				const summary = !installed
					? t("environmentDoctor.githubCliMissing")
					: authenticated
						? t("environmentDoctor.githubCliPass", { version: versionSuffix })
						: t("environmentDoctor.githubCliUnauthenticated", { version: versionSuffix });
				return {
					id: item.id,
					title: t("environmentDoctor.githubCliTitle"),
					summary,
					status: item.status,
					remediationCommand: item.remediationCommand,
					remediationUrl: item.remediationUrl,
				};
			}
			if (item.facts.kind === "recent-hangs") {
				const { count, worstDurationMs } = item.facts;
				const worstSeconds = worstDurationMs !== null ? (worstDurationMs / 1000).toFixed(1) : null;
				const summary =
					count === 0
						? t("environmentDoctor.recentHangsPass")
						: worstSeconds
							? t("environmentDoctor.recentHangsWarnWithDuration", { count, seconds: worstSeconds })
							: t("environmentDoctor.recentHangsWarn", { count });
				return {
					id: item.id,
					title: t("environmentDoctor.recentHangsTitle"),
					summary,
					status: item.status,
					remediationCommand: item.remediationCommand,
					remediationUrl: item.remediationUrl,
				};
			}
			const { freeBytes } = item.facts;
			const free = freeBytes !== null ? formatGiB(freeBytes) : "";
			const summary =
				freeBytes === null
					? t("environmentDoctor.diskSpaceUnknown")
					: item.status === "fail"
						? t("environmentDoctor.diskSpaceFail", { free })
						: item.status === "warn"
							? t("environmentDoctor.diskSpaceWarn", { free })
							: t("environmentDoctor.diskSpacePass", { free });
			return {
				id: item.id,
				title: t("environmentDoctor.diskSpaceTitle"),
				summary,
				status: item.status,
				remediationCommand: item.remediationCommand,
				remediationUrl: item.remediationUrl,
			};
		});
	}, [report, t]);

	const labels = useMemo<EnvironmentDoctorSectionLabels>(
		() => ({
			externalClisTitle: t(SETTINGS_SECTION["environment-external-clis"].titleKey),
			externalClisDescription: t("environmentExternalClis.description"),
			externalClisLoading: t("environmentExternalClis.loading"),
			redetect: t("environmentExternalClis.redetect"),
			redetecting: t("environmentExternalClis.redetecting"),
			checkUpdates: t("environmentExternalClis.checkUpdates"),
			checkingUpdates: t("environmentExternalClis.checkingUpdates"),
			showNotInstalled: (count: number) => t("environmentExternalClis.showNotInstalled", { count }),
			hideNotInstalled: t("environmentExternalClis.hideNotInstalled"),
			allMissingHint: t("environmentExternalClis.allMissingHint"),
			versionUnknown: t("environmentExternalClis.versionUnknown"),
			upToDate: t("environmentExternalClis.upToDate"),
			updateAvailable: (version: string) => t("environmentExternalClis.updateAvailable", { version }),
			signedIn: t("environmentExternalClis.signedIn"),
			signedOut: t("environmentExternalClis.signedOut"),
			notInstalled: t("environmentExternalClis.notInstalled"),
			update: t("environmentExternalClis.update"),
			updating: t("environmentExternalClis.updating"),
			copyUpgrade: t("environmentExternalClis.copyUpgrade"),
			copyInstall: t("environmentExternalClis.copyInstall"),
			copySignIn: t("environmentExternalClis.copySignIn"),
			openDocs: t("environmentExternalClis.openDocs"),
			copied: t("environmentExternalClis.copied"),
			doctorTitle: t(SETTINGS_SECTION["environment-doctor"].titleKey),
			doctorDescription: t("environmentDoctor.description"),
			doctorLoading: t("environmentDoctor.loading"),
			doctorCopyFix: t("environmentDoctor.copyFix"),
			doctorOpenGuide: t("environmentDoctor.openGuide"),
		}),
		[t],
	);

	return {
		available: apiAvailable,
		loading: apiAvailable && report === null,
		scanPhase,
		updatingAgentId,
		copiedKey,
		uninstalledExpanded,
		updatesChecked: report?.updatesChecked === true,
		error,
		feedback,
		installedAgents,
		uninstalledAgents,
		checks,
		labels,
		actions: {
			redetect,
			checkUpdates,
			updateCli,
			copyCommand,
			openUrl,
			toggleUninstalled,
		},
	};
}
