import type {
	EnvironmentDoctorCheckStatus,
	ExternalCliStatusItem,
} from "@preload/api-types/environment-doctor";
import {
	SettingSection,
	type SettingSectionMeta,
	settingRowDividerClass,
} from "@vetta-org/theme-ui/settings";
import { Button, cn } from "@vetta-org/ui";
import type { JSX } from "react";
import type {
	EnvironmentDoctorCheckRowView,
	EnvironmentDoctorModel,
	EnvironmentDoctorSectionLabels,
} from "./useEnvironmentDoctorModel";

export interface EnvironmentDoctorSectionsViewProps {
	readonly externalClisSection: SettingSectionMeta;
	readonly doctorSection: SettingSectionMeta;
	readonly model: EnvironmentDoctorModel;
}

function StatusIcon({ status }: { readonly status: EnvironmentDoctorCheckStatus }): JSX.Element {
	if (status === "pass") {
		return (
			<span
				aria-hidden="true"
				className="icon-[solar--check-circle-linear] h-4 w-4 shrink-0 text-emerald-500"
			/>
		);
	}
	if (status === "fail") {
		return (
			<span
				aria-hidden="true"
				className="icon-[solar--close-circle-linear] h-4 w-4 shrink-0 text-destructive"
			/>
		);
	}
	return (
		<span
			aria-hidden="true"
			className="icon-[solar--danger-circle-linear] h-4 w-4 shrink-0 text-amber-500"
		/>
	);
}

function statusTextClass(status: EnvironmentDoctorCheckStatus): string {
	if (status === "pass") return "text-emerald-500";
	if (status === "fail") return "text-destructive";
	return "text-amber-500";
}

function InstalledCliRow({
	agent,
	busy,
	copiedKey,
	labels,
	updatesChecked,
	updating,
	onCopyCommand,
	onOpenUrl,
	onUpdate,
}: {
	readonly agent: ExternalCliStatusItem;
	readonly busy: boolean;
	readonly copiedKey: string | null;
	readonly labels: EnvironmentDoctorSectionLabels;
	readonly updatesChecked: boolean;
	readonly updating: boolean;
	readonly onCopyCommand: (copyKey: string, command: string) => void;
	readonly onOpenUrl: (url: string) => void;
	readonly onUpdate: () => void;
}): JSX.Element {
	const versionLabel = agent.installedVersion
		? `v${agent.installedVersion}`
		: labels.versionUnknown;
	const signInCopyKey = `signin:${agent.id}`;
	const upgradeCopyKey = `upgrade:${agent.id}`;
	const plan = agent.updatePlan;
	const isUpToDate =
		updatesChecked &&
		!agent.updateAvailable &&
		agent.installedVersion !== null &&
		agent.latestVersion !== null;

	return (
		<div className={cn("relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5", settingRowDividerClass)}>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-[13px] font-medium text-foreground">{agent.label}</span>
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
						{agent.executable}
					</code>
					<span className="text-[12px] text-emerald-500">{versionLabel}</span>
					{agent.authStatus === "signed-in" && (
						<span className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-500">
							{labels.signedIn}
						</span>
					)}
					{agent.authStatus === "signed-out" && (
						<span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-500">
							{labels.signedOut}
						</span>
					)}
					{agent.updateAvailable && agent.latestVersion && (
						<span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-500">
							{labels.updateAvailable(agent.latestVersion)}
						</span>
					)}
					{isUpToDate && (
						<span className="text-[11px] text-muted-foreground">{labels.upToDate}</span>
					)}
				</div>
				{agent.binaryPath && (
					<div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80" title={agent.binaryPath}>
						{agent.binaryPath}
					</div>
				)}
			</div>

			<div className="flex shrink-0 items-center gap-2">
				{agent.authStatus === "signed-out" && agent.signInCommand && (
					<Button
						type="button"
						variant="field"
						size="sm"
						onClick={() => onCopyCommand(signInCopyKey, agent.signInCommand ?? "")}
					>
						<span aria-hidden="true" className="icon-[solar--copy-linear] h-3.5 w-3.5 text-muted-foreground" />
						{copiedKey === signInCopyKey ? labels.copied : labels.copySignIn}
					</Button>
				)}

				{plan?.kind === "self-update" && (agent.updateAvailable || !updatesChecked || updating) && (
					<Button
						type="button"
						variant={agent.updateAvailable ? "primary" : "field"}
						size="sm"
						disabled={busy}
						onClick={onUpdate}
					>
						{updating ? (
							<span aria-hidden="true" className="icon-[mdi--loading] h-3.5 w-3.5 animate-spin" />
						) : (
							<span aria-hidden="true" className="icon-[solar--download-minimalistic-linear] h-3.5 w-3.5" />
						)}
						{updating ? labels.updating : labels.update}
					</Button>
				)}

				{plan?.kind === "manual-command" && (agent.updateAvailable || !updatesChecked) && (
					<Button
						type="button"
						variant="field"
						size="sm"
						onClick={() => onCopyCommand(upgradeCopyKey, plan.command)}
					>
						<span aria-hidden="true" className="icon-[solar--copy-linear] h-3.5 w-3.5 text-muted-foreground" />
						{copiedKey === upgradeCopyKey ? labels.copied : labels.copyUpgrade}
					</Button>
				)}

				{plan?.kind === "url" && agent.updateAvailable && (
					<Button
						type="button"
						variant="field"
						size="sm"
						onClick={() => onOpenUrl(plan.url)}
					>
						<span aria-hidden="true" className="icon-[solar--square-top-down-linear] h-3.5 w-3.5 text-muted-foreground" />
						{labels.openDocs}
					</Button>
				)}
			</div>
		</div>
	);
}

function UninstalledCliRow({
	agent,
	copiedKey,
	labels,
	onCopyCommand,
	onOpenUrl,
}: {
	readonly agent: ExternalCliStatusItem;
	readonly copiedKey: string | null;
	readonly labels: EnvironmentDoctorSectionLabels;
	readonly onCopyCommand: (copyKey: string, command: string) => void;
	readonly onOpenUrl: (url: string) => void;
}): JSX.Element {
	const installCopyKey = `install:${agent.id}`;
	const guide = agent.installGuide;
	return (
		<div className={cn("relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5", settingRowDividerClass)}>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span className="text-[13px] font-medium text-foreground">{agent.label}</span>
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
						{agent.executable}
					</code>
					<span className="text-[11px] text-muted-foreground">{labels.notInstalled}</span>
				</div>
				{guide.kind === "command" && (
					<code
						className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground/80"
						title={guide.command}
					>
						{guide.command}
					</code>
				)}
			</div>

			<div className="flex shrink-0 items-center gap-2">
				{guide.kind === "command" ? (
					<Button
						type="button"
						variant="field"
						size="sm"
						onClick={() => onCopyCommand(installCopyKey, guide.command)}
					>
						<span aria-hidden="true" className="icon-[solar--copy-linear] h-3.5 w-3.5 text-muted-foreground" />
						{copiedKey === installCopyKey ? labels.copied : labels.copyInstall}
					</Button>
				) : (
					<Button
						type="button"
						variant="field"
						size="sm"
						onClick={() => onOpenUrl(guide.url)}
					>
						<span aria-hidden="true" className="icon-[solar--square-top-down-linear] h-3.5 w-3.5 text-muted-foreground" />
						{labels.openDocs}
					</Button>
				)}
			</div>
		</div>
	);
}

function DoctorCheckRow({
	check,
	copiedKey,
	labels,
	onCopyCommand,
	onOpenUrl,
}: {
	readonly check: EnvironmentDoctorCheckRowView;
	readonly copiedKey: string | null;
	readonly labels: EnvironmentDoctorSectionLabels;
	readonly onCopyCommand: (copyKey: string, command: string) => void;
	readonly onOpenUrl: (url: string) => void;
}): JSX.Element {
	const fixCopyKey = `doctor:${check.id}`;
	return (
		<div className={cn("relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5", settingRowDividerClass)}>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<StatusIcon status={check.status} />
					<span className="text-[13px] font-medium text-foreground">{check.title}</span>
				</div>
				<p className={cn("mt-0.5 pl-6 text-[12px]", statusTextClass(check.status))}>
					{check.summary}
				</p>
				{check.remediationCommand && (
					<code
						className="mt-1 ml-6 block truncate rounded bg-muted px-2 py-1 font-mono text-[11px] text-foreground"
						title={check.remediationCommand}
					>
						{check.remediationCommand}
					</code>
				)}
			</div>

			{(check.remediationCommand || check.remediationUrl) && (
				<div className="flex shrink-0 items-center gap-2">
					{check.remediationCommand && (
						<Button
							type="button"
							variant="field"
							size="sm"
							onClick={() => onCopyCommand(fixCopyKey, check.remediationCommand ?? "")}
						>
							<span aria-hidden="true" className="icon-[solar--copy-linear] h-3.5 w-3.5 text-muted-foreground" />
							{copiedKey === fixCopyKey ? labels.copied : labels.doctorCopyFix}
						</Button>
					)}
					{check.remediationUrl && (
						<Button
							type="button"
							variant="field"
							size="sm"
							onClick={() => onOpenUrl(check.remediationUrl ?? "")}
						>
							<span aria-hidden="true" className="icon-[solar--square-top-down-linear] h-3.5 w-3.5 text-muted-foreground" />
							{labels.doctorOpenGuide}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

export function EnvironmentDoctorSectionsView({
	externalClisSection,
	doctorSection,
	model,
}: EnvironmentDoctorSectionsViewProps): JSX.Element | null {
	if (!model.available) return null;

	const {
		loading,
		scanPhase,
		updatingAgentId,
		copiedKey,
		uninstalledExpanded,
		updatesChecked,
		error,
		feedback,
		installedAgents,
		uninstalledAgents,
		checks,
		labels,
		actions,
	} = model;

	const headerBusy = scanPhase !== "idle" || updatingAgentId !== null;
	const showAllUninstalledInline = installedAgents.length === 0;
	const visibleUninstalled =
		showAllUninstalledInline || uninstalledExpanded ? uninstalledAgents : [];

	const externalClisHeader = (
		<div className="flex flex-wrap items-center justify-between gap-2">
			<span>{labels.externalClisTitle}</span>
			<div className="flex items-center gap-2">
				<Button
					type="button"
					variant="field"
					size="xs"
					disabled={headerBusy}
					onClick={() => void actions.checkUpdates()}
				>
					<span
						aria-hidden="true"
						className={cn(
							"icon-[solar--refresh-circle-linear] h-3.5 w-3.5 text-muted-foreground",
							scanPhase === "checking-updates" && "animate-spin",
						)}
					/>
					{scanPhase === "checking-updates" ? labels.checkingUpdates : labels.checkUpdates}
				</Button>
				<Button
					type="button"
					variant="field"
					size="xs"
					disabled={headerBusy}
					onClick={() => void actions.redetect()}
				>
					<span
						aria-hidden="true"
						className={cn(
							"icon-[solar--refresh-linear] h-3.5 w-3.5 text-muted-foreground",
							scanPhase === "detecting" && "animate-spin",
						)}
					/>
					{scanPhase === "detecting" ? labels.redetecting : labels.redetect}
				</Button>
			</div>
		</div>
	);

	return (
		<div className="mx-auto w-full max-w-[680px] px-8 pb-6">
			{error && (
				<div
					role="alert"
					className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-[12px] text-destructive"
				>
					{error}
				</div>
			)}

			{feedback && (
				<div
					role={feedback.tone === "error" ? "alert" : "status"}
					className={cn(
						"mb-4 rounded-lg border px-4 py-2.5 text-[12px]",
						feedback.tone === "error"
							? "border-destructive/40 bg-destructive/10 text-destructive"
							: "border-emerald-500/30 bg-emerald-500/10 text-emerald-500",
					)}
				>
					<div className="font-medium">{feedback.message}</div>
					{feedback.detail && (
						<pre className="mt-1.5 max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] opacity-90">
							{feedback.detail}
						</pre>
					)}
				</div>
			)}

			<SettingSection
				section={externalClisSection}
				title={externalClisHeader}
				description={labels.externalClisDescription}
			>
				{loading ? (
					<div className="px-5 py-4 text-[12px] text-muted-foreground">
						{labels.externalClisLoading}
					</div>
				) : (
					<div>
						{installedAgents.length === 0 && (
							<div className="border-b border-border/60 px-4 py-2.5 text-[12px] text-muted-foreground">
								{labels.allMissingHint}
							</div>
						)}

						{installedAgents.map((agent) => (
							<InstalledCliRow
								key={agent.id}
								agent={agent}
								busy={headerBusy}
								copiedKey={copiedKey}
								labels={labels}
								updatesChecked={updatesChecked}
								updating={updatingAgentId === agent.id}
								onCopyCommand={(key, cmd) => void actions.copyCommand(key, cmd)}
								onOpenUrl={actions.openUrl}
								onUpdate={() => void actions.updateCli(agent.id)}
							/>
						))}

						{!showAllUninstalledInline && uninstalledAgents.length > 0 && (
							<div className={cn("px-4 py-2", visibleUninstalled.length > 0 && "border-t border-border/60")}>
								<button
									type="button"
									aria-expanded={uninstalledExpanded}
									onClick={actions.toggleUninstalled}
									className="flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
								>
									<span
										aria-hidden="true"
										className={cn(
											"icon-[solar--alt-arrow-down-linear] h-3.5 w-3.5 transition-transform",
											uninstalledExpanded && "rotate-180",
										)}
									/>
									{uninstalledExpanded
										? labels.hideNotInstalled
										: labels.showNotInstalled(uninstalledAgents.length)}
								</button>
							</div>
						)}

						{visibleUninstalled.map((agent) => (
							<UninstalledCliRow
								key={agent.id}
								agent={agent}
								copiedKey={copiedKey}
								labels={labels}
								onCopyCommand={(key, cmd) => void actions.copyCommand(key, cmd)}
								onOpenUrl={actions.openUrl}
							/>
						))}
					</div>
				)}
			</SettingSection>

			<SettingSection
				section={doctorSection}
				title={labels.doctorTitle}
				description={labels.doctorDescription}
			>
				{loading ? (
					<div className="px-5 py-4 text-[12px] text-muted-foreground">
						{labels.doctorLoading}
					</div>
				) : (
					<div>
						{checks.map((check) => (
							<DoctorCheckRow
								key={check.id}
								check={check}
								copiedKey={copiedKey}
								labels={labels}
								onCopyCommand={(key, cmd) => void actions.copyCommand(key, cmd)}
								onOpenUrl={actions.openUrl}
							/>
						))}
					</div>
				)}
			</SettingSection>
		</div>
	);
}
