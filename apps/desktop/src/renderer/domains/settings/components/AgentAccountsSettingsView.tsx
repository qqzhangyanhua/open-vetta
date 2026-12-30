import type {
	AgentAccountSignInProgress,
	ManagedClaudeAccountSummary,
	ManagedCodexAccountSummary,
	WorkspaceProfileColor,
	WorkspaceProfileSummary,
} from "@preload/api-types/agent-accounts";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@shared/components/ui/dialog";
import { Input } from "@shared/components/ui/input";
import { Textarea } from "@shared/components/ui/textarea";
import {
	SettingSection,
	SettingsPageShellView,
	settingRowDividerClass,
} from "@vetta-org/theme-ui/settings";
import { Button, cn } from "@vetta-org/ui";
import { ButtonGroup, ButtonGroupItem } from "@vetta-org/ui/button-group";
import type { JSX } from "react";
import { DEFAULT_WORKSPACE_PROFILE_ID, SYSTEM_AGENT_ACCOUNT_ID } from "@/shared/agent-accounts-ipc";
import { SETTINGS_SECTION } from "../registry";
import type { AgentAccountsSettingsModel } from "./useAgentAccountsSettingsModel";
import { useSettingsPageHeader } from "./useSettingsPageHeader";

export interface AgentAccountsSettingsViewProps {
	readonly model: AgentAccountsSettingsModel;
}

const PROFILE_COLOR_STYLES: Readonly<Record<WorkspaceProfileColor, string>> = {
	primary: "bg-primary/15 text-primary border-primary/30",
	emerald: "bg-emerald-500/15 text-emerald-500 border-emerald-500/30",
	amber: "bg-amber-500/15 text-amber-500 border-amber-500/30",
	muted: "bg-muted text-muted-foreground border-border/60",
};

const PROFILE_COLOR_OPTIONS: readonly WorkspaceProfileColor[] = ["primary", "emerald", "amber", "muted"];

function SignInProgressBanner({
	progress,
	copiedKey,
	labels,
	onCopy,
	onOpenUrl,
	onCancel,
}: {
	readonly progress: AgentAccountSignInProgress;
	readonly copiedKey: string | null;
	readonly labels: AgentAccountsSettingsModel["labels"];
	readonly onCopy: (key: string, text: string) => void;
	readonly onOpenUrl: (url: string) => void;
	readonly onCancel: () => void;
}): JSX.Element {
	const providerName = progress.provider === "claude" ? "Claude Code" : "Codex CLI";
	const subtitle =
		progress.phase === "waiting-device-code"
			? labels.signInWaitingDevice
			: progress.phase === "waiting-browser"
				? labels.signInWaitingBrowser
				: labels.signInStarting;

	return (
		<div
			role="status"
			className="mb-4 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3 text-[12px]"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-2 font-medium text-foreground">
					<span aria-hidden="true" className="icon-[mdi--loading] h-4 w-4 animate-spin text-primary" />
					<span>{labels.signInBannerTitle(providerName, progress.label)}</span>
				</div>
				<Button type="button" variant="outline" size="sm" onClick={onCancel}>
					{labels.signInCancel}
				</Button>
			</div>
			<p className="mt-1 text-muted-foreground">{subtitle}</p>
			{(progress.authUrl || progress.deviceCode) && (
				<div className="mt-2.5 flex flex-wrap items-center gap-2">
					{progress.deviceCode && (
						<code className="rounded-md border border-border bg-card px-2 py-1 font-mono text-[13px] font-semibold text-foreground">
							{progress.deviceCode}
						</code>
					)}
					{progress.deviceCode && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => onCopy("signin-code", progress.deviceCode ?? "")}
						>
							<span aria-hidden="true" className="icon-[solar--copy-linear] h-3.5 w-3.5" />
							{copiedKey === "signin-code" ? labels.signInCopied : labels.signInCopyCode}
						</Button>
					)}
					{progress.authUrl && (
						<>
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => onCopy("signin-url", progress.authUrl ?? "")}
							>
								<span aria-hidden="true" className="icon-[solar--copy-linear] h-3.5 w-3.5" />
								{copiedKey === "signin-url" ? labels.signInCopied : labels.signInCopyUrl}
							</Button>
							<Button
								type="button"
								variant="primary"
								size="sm"
								onClick={() => onOpenUrl(progress.authUrl ?? "")}
							>
								<span aria-hidden="true" className="icon-[solar--square-top-down-linear] h-3.5 w-3.5" />
								{labels.signInOpenUrl}
							</Button>
						</>
					)}
				</div>
			)}
		</div>
	);
}

function accountDisplayForProfile(
	accountId: string | null,
	accounts: readonly { readonly id: string; readonly label: string }[],
	labels: AgentAccountsSettingsModel["labels"],
): string {
	if (accountId === null) return labels.followGlobal;
	if (accountId === SYSTEM_AGENT_ACCOUNT_ID) return labels.systemDefault;
	return accounts.find((item) => item.id === accountId)?.label ?? labels.systemDefault;
}

function ProfileRow({
	profile,
	isActive,
	claudeLabel,
	codexLabel,
	busy,
	labels,
	onSelect,
	onEdit,
	onDelete,
}: {
	readonly profile: WorkspaceProfileSummary;
	readonly isActive: boolean;
	readonly claudeLabel: string;
	readonly codexLabel: string;
	readonly busy: boolean;
	readonly labels: AgentAccountsSettingsModel["labels"];
	readonly onSelect: () => void;
	readonly onEdit: () => void;
	readonly onDelete: () => void;
}): JSX.Element {
	const envCount = Object.keys(profile.envOverrides).length;
	const displayName =
		profile.id === DEFAULT_WORKSPACE_PROFILE_ID && profile.name === "Default"
			? labels.defaultProfileName
			: profile.name;

	return (
		<div
			className={cn(
				"relative flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors",
				isActive && "bg-primary/5",
				settingRowDividerClass,
			)}
		>
			<div className="flex min-w-0 flex-1 items-center gap-3">
				<div
					aria-hidden="true"
					className={cn(
						"flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-[11px] font-semibold",
						PROFILE_COLOR_STYLES[profile.color],
					)}
				>
					{profile.initials}
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<span className="truncate text-[13px] font-medium text-foreground">{displayName}</span>
						{isActive && (
							<span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
								{labels.active}
							</span>
						)}
						{envCount > 0 && (
							<span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
								{labels.profileEnvCount(envCount)}
							</span>
						)}
					</div>
					{profile.description && (
						<p className="mt-0.5 truncate text-[12px] text-muted-foreground">{profile.description}</p>
					)}
					<div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
						<span>
							{labels.profileClaudeLabel}: <strong className="font-medium text-foreground/90">{claudeLabel}</strong>
						</span>
						<span>
							{labels.profileCodexLabel}: <strong className="font-medium text-foreground/90">{codexLabel}</strong>
						</span>
					</div>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1.5">
				{!isActive && (
					<Button type="button" variant="primary" size="sm" disabled={busy} onClick={onSelect}>
						{labels.use}
					</Button>
				)}
				<Button type="button" variant="outline" size="sm" disabled={busy} onClick={onEdit}>
					{labels.profileEdit}
				</Button>
				{profile.id !== DEFAULT_WORKSPACE_PROFILE_ID && (
					<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onDelete}>
						{labels.profileDelete}
					</Button>
				)}
			</div>
		</div>
	);
}

function ClaudeAccountRow({
	account,
	isActive,
	busy,
	labels,
	onSelect,
	onReauth,
	onRename,
	onRemove,
}: {
	readonly account: ManagedClaudeAccountSummary;
	readonly isActive: boolean;
	readonly busy: boolean;
	readonly labels: AgentAccountsSettingsModel["labels"];
	readonly onSelect: () => void;
	readonly onReauth: () => void;
	readonly onRename: () => void;
	readonly onRemove: () => void;
}): JSX.Element {
	return (
		<div
			className={cn(
				"relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors",
				isActive && "bg-primary/5",
				settingRowDividerClass,
			)}
		>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-[13px] font-medium text-foreground">{account.label}</span>
					{isActive && (
						<span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
							{labels.active}
						</span>
					)}
					<span
						className={cn(
							"rounded-md px-1.5 py-0.5 text-[11px]",
							account.signedIn
								? "bg-emerald-500/15 text-emerald-500"
								: "bg-amber-500/15 text-amber-500",
						)}
					>
						{account.signedIn ? labels.signedIn : labels.signedOut}
					</span>
					{account.organizationName && (
						<span className="rounded-md bg-accent/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
							{account.organizationName}
						</span>
					)}
				</div>
				<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
					{account.email && <span>{account.email}</span>}
					<code className="truncate font-mono text-[11px] text-muted-foreground/80" title={account.configDir}>
						{account.configDir}
					</code>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1.5">
				{!isActive && (
					<Button type="button" variant="primary" size="sm" disabled={busy} onClick={onSelect}>
						{labels.use}
					</Button>
				)}
				<Button type="button" variant="outline" size="sm" disabled={busy} onClick={onReauth}>
					{labels.accountReauth}
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onRename}>
					{labels.accountRename}
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onRemove}>
					{labels.accountRemove}
				</Button>
			</div>
		</div>
	);
}

function CodexAccountRow({
	account,
	isActive,
	busy,
	labels,
	onSelect,
	onReauth,
	onRename,
	onRemove,
}: {
	readonly account: ManagedCodexAccountSummary;
	readonly isActive: boolean;
	readonly busy: boolean;
	readonly labels: AgentAccountsSettingsModel["labels"];
	readonly onSelect: () => void;
	readonly onReauth: () => void;
	readonly onRename: () => void;
	readonly onRemove: () => void;
}): JSX.Element {
	return (
		<div
			className={cn(
				"relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors",
				isActive && "bg-primary/5",
				settingRowDividerClass,
			)}
		>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-[13px] font-medium text-foreground">{account.label}</span>
					{isActive && (
						<span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
							{labels.active}
						</span>
					)}
					<span
						className={cn(
							"rounded-md px-1.5 py-0.5 text-[11px]",
							account.signedIn
								? "bg-emerald-500/15 text-emerald-500"
								: "bg-amber-500/15 text-amber-500",
						)}
					>
						{account.signedIn ? labels.signedIn : labels.signedOut}
					</span>
					{account.planLabel && (
						<span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
							{account.planLabel}
						</span>
					)}
					{account.workspaceLabel && account.workspaceLabel !== account.planLabel && (
						<span className="rounded-md bg-accent/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
							{account.workspaceLabel}
						</span>
					)}
				</div>
				<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
					{account.email && <span>{account.email}</span>}
					<code className="truncate font-mono text-[11px] text-muted-foreground/80" title={account.codexHome}>
						{account.codexHome}
					</code>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1.5">
				{!isActive && (
					<Button type="button" variant="primary" size="sm" disabled={busy} onClick={onSelect}>
						{labels.use}
					</Button>
				)}
				<Button type="button" variant="outline" size="sm" disabled={busy} onClick={onReauth}>
					{labels.accountReauth}
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onRename}>
					{labels.accountRename}
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onRemove}>
					{labels.accountRemove}
				</Button>
			</div>
		</div>
	);
}

export function AgentAccountsSettingsView({ model }: AgentAccountsSettingsViewProps): JSX.Element {
	const { labels, actions, snapshot } = model;

	useSettingsPageHeader({
		title: labels.title,
		description: model.loading ? undefined : labels.description,
		action: model.loading ? undefined : (
			<ButtonGroup blur={false}>
				<ButtonGroupItem
					label={labels.refresh}
					icon={<span className="icon-[solar--refresh-linear] size-3.5" aria-hidden="true" />}
					disabled={model.busy}
					onClick={() => void actions.refresh()}
				/>
				<ButtonGroupItem
					label={labels.newProfile}
					icon={<span className="icon-[solar--add-circle-linear] size-3.5" aria-hidden="true" />}
					disabled={model.busy}
					onClick={actions.openCreateProfile}
				/>
			</ButtonGroup>
		),
	});

	const selectClassName =
		"h-8 rounded-md border border-border bg-background px-2.5 text-[12px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring";

	return (
		<SettingsPageShellView loading={model.loading} loadingLabel={labels.loading}>
			{!model.loading && snapshot && (
				<>
					{model.signInProgress && (
						<SignInProgressBanner
							progress={model.signInProgress}
							copiedKey={model.copiedKey}
							labels={labels}
							onCopy={(key, text) => void actions.copyText(key, text)}
							onOpenUrl={actions.openExternalUrl}
							onCancel={() => void actions.cancelSignIn()}
						/>
					)}

					{model.feedback && (
						<div
							role={model.feedback.tone === "error" ? "alert" : "status"}
							className={cn(
								"mb-4 flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-[12px]",
								model.feedback.tone === "error"
									? "border-destructive/40 bg-destructive/10 text-destructive"
									: "border-emerald-500/40 bg-emerald-500/10 text-emerald-500",
							)}
						>
							<span>{model.feedback.text}</span>
							<Button type="button" variant="ghost" size="sm" onClick={actions.dismissFeedback}>
								<span aria-hidden="true" className="icon-[solar--close-circle-linear] h-3.5 w-3.5" />
							</Button>
						</div>
					)}

					{/* 1. Workspace Profiles & Routing Bindings */}
					<SettingSection section={SETTINGS_SECTION["agent-accounts-profiles"]}>
						<div
							className={cn(
								"relative flex flex-wrap items-center justify-between gap-2 px-4 py-2.5",
								settingRowDividerClass,
							)}
						>
							<p className="min-w-0 flex-1 text-[12px] text-muted-foreground">{labels.profilesHint}</p>
							<Button
								type="button"
								variant="primary"
								size="sm"
								disabled={model.busy}
								onClick={actions.openCreateProfile}
							>
								<span aria-hidden="true" className="icon-[solar--add-circle-linear] h-3.5 w-3.5" />
								{labels.newProfile}
							</Button>
						</div>

						{snapshot.profiles.map((profile) => (
							<ProfileRow
								key={profile.id}
								profile={profile}
								isActive={snapshot.activeProfileId === profile.id}
								claudeLabel={accountDisplayForProfile(
									profile.claudeAccountId,
									snapshot.claude.accounts,
									labels,
								)}
								codexLabel={accountDisplayForProfile(
									profile.codexAccountId,
									snapshot.codex.accounts,
									labels,
								)}
								busy={model.busy}
								labels={labels}
								onSelect={() => void actions.selectProfile(profile.id)}
								onEdit={() => actions.openEditProfile(profile)}
								onDelete={() => void actions.deleteProfile(profile.id)}
							/>
						))}

						{/* Workspace & Space Routing Bindings */}
						<div className={cn("relative px-4 py-3", settingRowDividerClass)}>
							<div className="text-[12px] font-medium text-foreground">{labels.bindingsTitle}</div>
							<p className="mt-0.5 text-[11px] text-muted-foreground">{labels.bindingsHint}</p>

							{model.spaceBindings.length > 0 && (
								<div className="mt-3 space-y-2">
									<div className="text-[11px] font-medium text-muted-foreground">{labels.bindingsSpaces}</div>
									{model.spaceBindings.map((space) => (
										<div
											key={space.id}
											className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-card/40 px-3 py-2"
										>
											<span className="truncate text-[12px] text-foreground">{space.name}</span>
											<select
												aria-label={space.name}
												className={selectClassName}
												disabled={model.busy}
												value={space.boundProfileId}
												onChange={(event) =>
													void actions.setSpaceBinding(
														space.id,
														event.target.value || null,
													)
												}
											>
												<option value="">{labels.bindingsFollowActive}</option>
												{snapshot.profiles.map((profile) => (
													<option key={profile.id} value={profile.id}>
														{profile.id === DEFAULT_WORKSPACE_PROFILE_ID &&
														profile.name === "Default"
															? labels.defaultProfileName
															: profile.name}
													</option>
												))}
											</select>
										</div>
									))}
								</div>
							)}

							<div className="mt-3 space-y-2">
								<div className="text-[11px] font-medium text-muted-foreground">{labels.bindingsProjects}</div>
								{model.projectBindings.length === 0 ? (
									<p className="text-[11px] text-muted-foreground/80">{labels.bindingsEmptyProjects}</p>
								) : (
									model.projectBindings.map((project) => (
										<div
											key={project.path}
											className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-card/40 px-3 py-2"
										>
											<div className="min-w-0 flex-1">
												<div className="truncate text-[12px] font-medium text-foreground">
													{project.name}
												</div>
												<div
													className="truncate font-mono text-[11px] text-muted-foreground/80"
													title={project.path}
												>
													{project.path}
												</div>
											</div>
											<select
												aria-label={project.name}
												className={selectClassName}
												disabled={model.busy}
												value={project.boundProfileId}
												onChange={(event) =>
													void actions.setWorkspaceBinding(
														project.path,
														event.target.value || null,
													)
												}
											>
												<option value="">{labels.bindingsFollowActive}</option>
												{snapshot.profiles.map((profile) => (
													<option key={profile.id} value={profile.id}>
														{profile.id === DEFAULT_WORKSPACE_PROFILE_ID &&
														profile.name === "Default"
															? labels.defaultProfileName
															: profile.name}
													</option>
												))}
											</select>
										</div>
									))
								)}

								{model.customBindings.map((item) => {
									const boundProfile = snapshot.profiles.find((p) => p.id === item.profileId);
									return (
										<div
											key={item.path}
											className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-card/40 px-3 py-2"
										>
											<div className="min-w-0 flex-1">
												<code className="block truncate font-mono text-[11px] text-foreground">
													{item.path}
												</code>
												<span className="text-[11px] text-muted-foreground">
													{boundProfile?.name ?? item.profileId}
												</span>
											</div>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												disabled={model.busy}
												onClick={() => void actions.setWorkspaceBinding(item.path, null)}
											>
												{labels.bindingsRemove}
											</Button>
										</div>
									);
								})}

								<div className="flex flex-wrap items-center gap-2 pt-1">
									<Input
										className="min-w-[220px] flex-1 font-mono text-[12px]"
										value={model.customBindPath}
										placeholder={labels.bindingsCustomPathPlaceholder}
										onChange={(event) => actions.setCustomBindPath(event.target.value)}
									/>
									<select
										aria-label={labels.bindingsAddPath}
										className={selectClassName}
										disabled={model.busy}
										value={model.customBindProfileId}
										onChange={(event) => actions.setCustomBindProfileId(event.target.value)}
									>
										{snapshot.profiles.map((profile) => (
											<option key={profile.id} value={profile.id}>
												{profile.id === DEFAULT_WORKSPACE_PROFILE_ID &&
												profile.name === "Default"
													? labels.defaultProfileName
													: profile.name}
											</option>
										))}
									</select>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={model.busy || model.customBindPath.trim().length === 0}
										onClick={() => void actions.addCustomWorkspaceBinding()}
									>
										{labels.bindingsAddPath}
									</Button>
								</div>
							</div>
						</div>
					</SettingSection>

					{/* 2. Claude Code Accounts */}
					<SettingSection section={SETTINGS_SECTION["agent-accounts-claude"]}>
						<div className={cn("relative flex flex-wrap items-center justify-between gap-2 px-4 py-2.5", settingRowDividerClass)}>
							<p className="min-w-0 flex-1 text-[12px] text-muted-foreground">{labels.claudeDescription}</p>
							<div className="flex shrink-0 items-center gap-1.5">
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={model.busy || !snapshot.claude.systemDefault.signedIn}
									onClick={() => void actions.importSystemAccount("claude")}
								>
									<span aria-hidden="true" className="icon-[solar--import-linear] h-3.5 w-3.5" />
									{labels.claudeImportSystem}
								</Button>
								<Button
									type="button"
									variant="primary"
									size="sm"
									disabled={model.busy}
									onClick={() => void actions.startClaudeSignIn()}
								>
									<span aria-hidden="true" className="icon-[solar--add-circle-linear] h-3.5 w-3.5" />
									{labels.claudeSignIn}
								</Button>
							</div>
						</div>

						{/* Claude System Default Row */}
						<div
							className={cn(
								"relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors",
								snapshot.claude.activeAccountId === SYSTEM_AGENT_ACCOUNT_ID && "bg-primary/5",
								settingRowDividerClass,
							)}
						>
							<div className="min-w-0 flex-1">
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-[13px] font-medium text-foreground">{labels.systemDefault}</span>
									{snapshot.claude.activeAccountId === SYSTEM_AGENT_ACCOUNT_ID && (
										<span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
											{labels.active}
										</span>
									)}
									<span
										className={cn(
											"rounded-md px-1.5 py-0.5 text-[11px]",
											snapshot.claude.systemDefault.signedIn
												? "bg-emerald-500/15 text-emerald-500"
												: "bg-amber-500/15 text-amber-500",
										)}
									>
										{snapshot.claude.systemDefault.signedIn ? labels.signedIn : labels.signedOut}
									</span>
									{snapshot.claude.systemDefault.authMode !== "none" && (
										<span className="rounded-md bg-accent/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
											{snapshot.claude.systemDefault.authMode === "api-key"
												? labels.apiKeyMode
												: labels.oauthMode}
										</span>
									)}
									{snapshot.claude.systemDefault.organizationName && (
										<span className="rounded-md bg-accent/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
											{snapshot.claude.systemDefault.organizationName}
										</span>
									)}
								</div>
								<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
									{snapshot.claude.systemDefault.email && (
										<span>{snapshot.claude.systemDefault.email}</span>
									)}
									<code className="truncate font-mono text-[11px] text-muted-foreground/80">
										{snapshot.claude.systemDefault.configDir}
									</code>
								</div>
							</div>

							{snapshot.claude.activeAccountId !== SYSTEM_AGENT_ACCOUNT_ID && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={model.busy}
									onClick={() => void actions.selectAccount("claude", SYSTEM_AGENT_ACCOUNT_ID)}
								>
									{labels.use}
								</Button>
							)}
						</div>

						{snapshot.claude.accounts.length === 0 ? (
							<div className="px-4 py-4 text-[12px] text-muted-foreground">{labels.claudeEmpty}</div>
						) : (
							snapshot.claude.accounts.map((account) => (
								<ClaudeAccountRow
									key={account.id}
									account={account}
									isActive={snapshot.claude.activeAccountId === account.id}
									busy={model.busy}
									labels={labels}
									onSelect={() => void actions.selectAccount("claude", account.id)}
									onReauth={() => void actions.startClaudeSignIn(account.id)}
									onRename={() => actions.openRenameAccount("claude", account.id, account.label)}
									onRemove={() => void actions.removeAccount("claude", account.id)}
								/>
							))
						)}
					</SettingSection>

					{/* 3. Codex CLI Accounts */}
					<SettingSection section={SETTINGS_SECTION["agent-accounts-codex"]}>
						<div className={cn("relative flex flex-wrap items-center justify-between gap-2 px-4 py-2.5", settingRowDividerClass)}>
							<p className="min-w-0 flex-1 text-[12px] text-muted-foreground">{labels.codexDescription}</p>
							<div className="flex shrink-0 flex-wrap items-center gap-1.5">
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={model.busy || !snapshot.codex.systemDefault.signedIn}
									onClick={() => void actions.importSystemAccount("codex")}
								>
									<span aria-hidden="true" className="icon-[solar--import-linear] h-3.5 w-3.5" />
									{labels.codexImportSystem}
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={model.busy}
									onClick={() => void actions.startCodexSignIn({ deviceAuth: true })}
								>
									{labels.codexDeviceSignIn}
								</Button>
								<Button
									type="button"
									variant="primary"
									size="sm"
									disabled={model.busy}
									onClick={() => void actions.startCodexSignIn()}
								>
									<span aria-hidden="true" className="icon-[solar--add-circle-linear] h-3.5 w-3.5" />
									{labels.codexSignIn}
								</Button>
							</div>
						</div>

						{/* Codex System Default Row */}
						<div
							className={cn(
								"relative flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition-colors",
								snapshot.codex.activeAccountId === SYSTEM_AGENT_ACCOUNT_ID && "bg-primary/5",
								settingRowDividerClass,
							)}
						>
							<div className="min-w-0 flex-1">
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-[13px] font-medium text-foreground">{labels.systemDefault}</span>
									{snapshot.codex.activeAccountId === SYSTEM_AGENT_ACCOUNT_ID && (
										<span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
											{labels.active}
										</span>
									)}
									<span
										className={cn(
											"rounded-md px-1.5 py-0.5 text-[11px]",
											snapshot.codex.systemDefault.signedIn
												? "bg-emerald-500/15 text-emerald-500"
												: "bg-amber-500/15 text-amber-500",
										)}
									>
										{snapshot.codex.systemDefault.signedIn ? labels.signedIn : labels.signedOut}
									</span>
									{snapshot.codex.systemDefault.planLabel && (
										<span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
											{snapshot.codex.systemDefault.planLabel}
										</span>
									)}
									{snapshot.codex.systemDefault.workspaceLabel &&
										snapshot.codex.systemDefault.workspaceLabel !==
											snapshot.codex.systemDefault.planLabel && (
											<span className="rounded-md bg-accent/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
												{snapshot.codex.systemDefault.workspaceLabel}
											</span>
										)}
								</div>
								<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
									{snapshot.codex.systemDefault.email && (
										<span>{snapshot.codex.systemDefault.email}</span>
									)}
									<code className="truncate font-mono text-[11px] text-muted-foreground/80">
										{snapshot.codex.systemDefault.codexHome}
									</code>
								</div>
							</div>

							{snapshot.codex.activeAccountId !== SYSTEM_AGENT_ACCOUNT_ID && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={model.busy}
									onClick={() => void actions.selectAccount("codex", SYSTEM_AGENT_ACCOUNT_ID)}
								>
									{labels.use}
								</Button>
							)}
						</div>

						{snapshot.codex.accounts.length === 0 ? (
							<div className="px-4 py-4 text-[12px] text-muted-foreground">{labels.codexEmpty}</div>
						) : (
							snapshot.codex.accounts.map((account) => (
								<CodexAccountRow
									key={account.id}
									account={account}
									isActive={snapshot.codex.activeAccountId === account.id}
									busy={model.busy}
									labels={labels}
									onSelect={() => void actions.selectAccount("codex", account.id)}
									onReauth={() => void actions.startCodexSignIn({ accountId: account.id })}
									onRename={() => actions.openRenameAccount("codex", account.id, account.label)}
									onRemove={() => void actions.removeAccount("codex", account.id)}
								/>
							))
						)}
					</SettingSection>

					{/* Create / Edit Workspace Profile Dialog */}
					<Dialog
						open={model.profileEditor !== null}
						onOpenChange={(open) => {
							if (!open && !model.busy) actions.closeProfileEditor();
						}}
					>
						<DialogContent>
							<DialogHeader>
								<DialogTitle>
									{model.profileEditor?.mode === "edit"
										? labels.profileDialogEditTitle
										: labels.profileDialogCreateTitle}
								</DialogTitle>
								<DialogDescription>{labels.profileDialogDescription}</DialogDescription>
							</DialogHeader>
							{model.profileEditor && (
								<form
									className="grid gap-3"
									onSubmit={(event) => {
										event.preventDefault();
										void actions.saveProfile();
									}}
								>
									<label className="grid gap-1 text-[12px] text-foreground">
										<span>{labels.profileFieldName}</span>
										<Input
											value={model.profileEditor.name}
											placeholder={labels.profileFieldNamePlaceholder}
											onChange={(event) =>
												actions.updateProfileEditor({ name: event.target.value })
											}
										/>
									</label>

									<label className="grid gap-1 text-[12px] text-foreground">
										<span>{labels.profileFieldDesc}</span>
										<Input
											value={model.profileEditor.description}
											placeholder={labels.profileFieldDescPlaceholder}
											onChange={(event) =>
												actions.updateProfileEditor({ description: event.target.value })
											}
										/>
									</label>

									<div className="grid gap-1 text-[12px] text-foreground">
										<span>{labels.profileFieldColor}</span>
										<div className="flex flex-wrap gap-2">
											{PROFILE_COLOR_OPTIONS.map((color) => (
												<Button
													key={color}
													type="button"
													size="sm"
													variant={model.profileEditor?.color === color ? "primary" : "outline"}
													onClick={() => actions.updateProfileEditor({ color })}
												>
													{labels.colors[color]}
												</Button>
											))}
										</div>
									</div>

									<label className="grid gap-1 text-[12px] text-foreground">
										<span>{labels.profileFieldClaude}</span>
										<select
											className={selectClassName}
											value={model.profileEditor.claudeAccountId}
											onChange={(event) =>
												actions.updateProfileEditor({ claudeAccountId: event.target.value })
											}
										>
											<option value="">{labels.followGlobal}</option>
											<option value={SYSTEM_AGENT_ACCOUNT_ID}>{labels.systemDefault}</option>
											{snapshot.claude.accounts.map((account) => (
												<option key={account.id} value={account.id}>
													{account.label}
													{account.email ? ` (${account.email})` : ""}
												</option>
											))}
										</select>
									</label>

									<label className="grid gap-1 text-[12px] text-foreground">
										<span>{labels.profileFieldCodex}</span>
										<select
											className={selectClassName}
											value={model.profileEditor.codexAccountId}
											onChange={(event) =>
												actions.updateProfileEditor({ codexAccountId: event.target.value })
											}
										>
											<option value="">{labels.followGlobal}</option>
											<option value={SYSTEM_AGENT_ACCOUNT_ID}>{labels.systemDefault}</option>
											{snapshot.codex.accounts.map((account) => (
												<option key={account.id} value={account.id}>
													{account.label}
													{account.email ? ` (${account.email})` : ""}
												</option>
											))}
										</select>
									</label>

									<label className="grid gap-1 text-[12px] text-foreground">
										<span>{labels.profileFieldEnv}</span>
										<Textarea
											rows={3}
											className="font-mono text-[12px]"
											value={model.profileEditor.envText}
											placeholder={labels.profileFieldEnvPlaceholder}
											onChange={(event) =>
												actions.updateProfileEditor({ envText: event.target.value })
											}
										/>
									</label>

									<DialogFooter>
										<Button
											type="button"
											variant="outline"
											disabled={model.busy}
											onClick={actions.closeProfileEditor}
										>
											{labels.cancel}
										</Button>
										<Button
											type="submit"
											variant="primary"
											disabled={model.busy || model.profileEditor.name.trim().length === 0}
										>
											{labels.profileSave}
										</Button>
									</DialogFooter>
								</form>
							)}
						</DialogContent>
					</Dialog>

					{/* Rename Account Dialog */}
					<Dialog
						open={model.renameEditor !== null}
						onOpenChange={(open) => {
							if (!open && !model.busy) actions.closeRenameAccount();
						}}
					>
						<DialogContent>
							<DialogHeader>
								<DialogTitle>{labels.renameDialogTitle}</DialogTitle>
							</DialogHeader>
							{model.renameEditor && (
								<form
									className="grid gap-3"
									onSubmit={(event) => {
										event.preventDefault();
										void actions.saveRenameAccount();
									}}
								>
									<label className="grid gap-1 text-[12px] text-foreground">
										<span>{labels.renameFieldLabel}</span>
										<Input
											value={model.renameEditor.label}
											onChange={(event) => actions.updateRenameLabel(event.target.value)}
										/>
									</label>
									<DialogFooter>
										<Button
											type="button"
											variant="outline"
											disabled={model.busy}
											onClick={actions.closeRenameAccount}
										>
											{labels.cancel}
										</Button>
										<Button
											type="submit"
											variant="primary"
											disabled={model.busy || model.renameEditor.label.trim().length === 0}
										>
											{labels.renameSave}
										</Button>
									</DialogFooter>
								</form>
							)}
						</DialogContent>
					</Dialog>
				</>
			)}
		</SettingsPageShellView>
	);
}
