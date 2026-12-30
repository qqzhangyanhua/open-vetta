import { Button } from "@shared/components/ui/button";
import { Switch } from "@shared/components/ui/switch";
import { showToast } from "@shared/store/atoms";
import { SettingRow, SettingSection } from "@vetta-org/theme-ui/settings";
import { type JSX, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type DetectedExternalTerminalConfig,
	type ExternalTerminalConfigKind,
	TERMINAL_APPEARANCE_DEFAULTS,
	TERMINAL_PALETTE_KEYS,
	type TerminalAppearanceSettings,
} from "@/shared/terminal-appearance";
import type { TerminalDaemonStatus } from "@/shared/terminal-ipc";
import { SETTINGS_SECTION } from "../registry";

const SWATCH_KEYS = TERMINAL_PALETTE_KEYS.filter(
	(key) => key !== "cursor" && key !== "selectionBackground",
);

export function TerminalAppearanceSettingsSection(): JSX.Element | null {
	const { t } = useTranslation("settings");
	const [settings, setSettings] = useState<TerminalAppearanceSettings>({});
	const [detected, setDetected] = useState<readonly DetectedExternalTerminalConfig[]>([]);
	const [daemonStatus, setDaemonStatus] = useState<TerminalDaemonStatus | null>(null);
	const [fontDraft, setFontDraft] = useState("");
	const [busy, setBusy] = useState(false);

	const api = window.vetta?.terminal;
	const supported = Boolean(api?.getAppearance && api?.setAppearance);

	const refresh = useCallback(async () => {
		if (!api?.getAppearance) return;
		const [loaded, configs, status] = await Promise.all([
			api.getAppearance().catch((): TerminalAppearanceSettings => ({})),
			api.detectExternalConfigs ? api.detectExternalConfigs().catch(() => []) : Promise.resolve([]),
			api.daemonStatus ? api.daemonStatus().catch(() => null) : Promise.resolve(null),
		]);
		setSettings(loaded);
		setFontDraft(loaded.fontFamily ?? "");
		setDetected(configs);
		setDaemonStatus(status);
	}, [api]);

	useEffect(() => {
		if (!supported) return;
		void refresh();
	}, [supported, refresh]);

	if (!supported) return null;

	const persist = async (next: TerminalAppearanceSettings) => {
		if (!api?.setAppearance) return;
		const saved = await api.setAppearance(next);
		setSettings(saved);
		setFontDraft(saved.fontFamily ?? "");
	};

	const handleImportDetected = async (item: DetectedExternalTerminalConfig) => {
		if (!api?.importExternalConfig || busy) return;
		setBusy(true);
		try {
			const res = await api.importExternalConfig(item.kind, item.configPath);
			if (!res.ok) {
				showToast({ variant: "error", message: res.error ?? t("terminalAppearance.importFailed") });
				return;
			}
			setSettings(res.settings);
			setFontDraft(res.settings.fontFamily ?? "");
			showToast({
				variant: "success",
				message: t("terminalAppearance.importSuccess", { source: item.label }),
			});
		} finally {
			setBusy(false);
		}
	};

	const handleChooseFile = async (kind: ExternalTerminalConfigKind) => {
		if (!api?.chooseAndImportExternalConfig || busy) return;
		setBusy(true);
		try {
			const res = await api.chooseAndImportExternalConfig(kind);
			if (!res.ok) {
				if (!res.canceled) {
					showToast({ variant: "error", message: res.error ?? t("terminalAppearance.importFailed") });
				}
				return;
			}
			setSettings(res.settings);
			setFontDraft(res.settings.fontFamily ?? "");
			showToast({
				variant: "success",
				message: t("terminalAppearance.importSuccess", {
					source: res.settings.importedFrom?.label ?? kind,
				}),
			});
		} finally {
			setBusy(false);
		}
	};

	const handleReset = async () => {
		setBusy(true);
		try {
			await persist({});
			showToast({ variant: "success", message: t("terminalAppearance.resetSuccess") });
		} finally {
			setBusy(false);
		}
	};

	const handleShutdownDaemon = async () => {
		if (!api?.shutdownDaemon || busy) return;
		setBusy(true);
		try {
			await api.shutdownDaemon();
			await refresh();
			showToast({ variant: "success", message: t("terminalAppearance.daemonStopped") });
		} finally {
			setBusy(false);
		}
	};

	const hasCustomization = Boolean(
		settings.fontFamily ||
			settings.fontSize !== undefined ||
			settings.lineHeight !== undefined ||
			settings.cursorBlink === false ||
			settings.palette ||
			settings.importedFrom,
	);

	const paletteEntries = settings.palette
		? SWATCH_KEYS.flatMap((key) => (settings.palette?.[key] ? [[key, settings.palette[key]!] as const] : []))
		: [];

	return (
		<div className="mb-10">
			<SettingSection
				title={t("section_appearance-terminal")}
				section={SETTINGS_SECTION["appearance-terminal"]}
				description={t("terminalAppearance.description")}
			>
				<SettingRow
					title={t("terminalAppearance.fontFamily")}
					description={t("terminalAppearance.fontFamilyHint")}
				>
					<div className="flex items-center gap-1.5">
						<input
							type="text"
							value={fontDraft}
							onChange={(event) => setFontDraft(event.target.value)}
							onBlur={() => {
								const trimmed = fontDraft.trim();
								if (trimmed !== (settings.fontFamily ?? "")) {
									void persist({ ...settings, fontFamily: trimmed || undefined });
								}
							}}
							placeholder={t("terminalAppearance.fontFamilyPlaceholder")}
							aria-label={t("terminalAppearance.fontFamily")}
							className="h-7 w-48 rounded-md border border-border bg-background px-2 font-mono text-[12px] text-foreground outline-none focus:border-ring"
						/>
					</div>
				</SettingRow>

				<SettingRow title={t("terminalAppearance.fontSize")} description={t("terminalAppearance.fontSizeHint")}>
					<div className="flex items-center gap-2">
						<input
							type="number"
							min={TERMINAL_APPEARANCE_DEFAULTS.minFontSize}
							max={TERMINAL_APPEARANCE_DEFAULTS.maxFontSize}
							step={1}
							value={settings.fontSize ?? TERMINAL_APPEARANCE_DEFAULTS.fontSize}
							onChange={(event) => {
								const next = Number.parseInt(event.target.value, 10);
								if (Number.isFinite(next)) void persist({ ...settings, fontSize: next });
							}}
							aria-label={t("terminalAppearance.fontSize")}
							className="h-7 w-20 rounded-md border border-border bg-background px-2 text-right font-mono text-[12px] text-foreground outline-none focus:border-ring"
						/>
						<span className="text-[12px] text-muted-foreground">px</span>
					</div>
				</SettingRow>

				<SettingRow title={t("terminalAppearance.lineHeight")}>
					<input
						type="number"
						min={TERMINAL_APPEARANCE_DEFAULTS.minLineHeight}
						max={TERMINAL_APPEARANCE_DEFAULTS.maxLineHeight}
						step={0.05}
						value={settings.lineHeight ?? TERMINAL_APPEARANCE_DEFAULTS.lineHeight}
						onChange={(event) => {
							const next = Number.parseFloat(event.target.value);
							if (Number.isFinite(next)) void persist({ ...settings, lineHeight: next });
						}}
						aria-label={t("terminalAppearance.lineHeight")}
						className="h-7 w-20 rounded-md border border-border bg-background px-2 text-right font-mono text-[12px] text-foreground outline-none focus:border-ring"
					/>
				</SettingRow>

				<SettingRow title={t("terminalAppearance.cursorBlink")}>
					<Switch
						checked={settings.cursorBlink ?? TERMINAL_APPEARANCE_DEFAULTS.cursorBlink}
						onCheckedChange={(checked) => void persist({ ...settings, cursorBlink: checked })}
					/>
				</SettingRow>

				<SettingRow
					title={t("terminalAppearance.importTitle")}
					description={
						settings.importedFrom
							? t("terminalAppearance.importedFrom", { source: settings.importedFrom.label })
							: t("terminalAppearance.importHint")
					}
					border={paletteEntries.length > 0 || hasCustomization || daemonStatus !== null}
				>
					<div className="flex flex-wrap items-center justify-end gap-1.5">
						{detected.map((item) => (
							<Button
								key={`${item.kind}:${item.configPath}`}
								type="button"
								variant="secondary"
								size="xs"
								disabled={busy}
								onClick={() => void handleImportDetected(item)}
							>
								{t("terminalAppearance.importAction", { source: item.label })}
							</Button>
						))}
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={busy}
							onClick={() => void handleChooseFile("ghostty")}
						>
							{t("terminalAppearance.chooseGhostty")}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={busy}
							onClick={() => void handleChooseFile("kitty")}
						>
							{t("terminalAppearance.chooseKitty")}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={busy}
							onClick={() => void handleChooseFile("warp")}
						>
							{t("terminalAppearance.chooseWarp")}
						</Button>
					</div>
				</SettingRow>

				{paletteEntries.length > 0 || hasCustomization ? (
					<SettingRow
						title={t("terminalAppearance.palettePreview")}
						description={
							paletteEntries.length > 0
								? t("terminalAppearance.paletteCount", { count: paletteEntries.length })
								: t("terminalAppearance.followingTheme")
						}
						border={daemonStatus !== null}
					>
						<div className="flex items-center gap-2">
							{paletteEntries.length > 0 ? (
								<div className="flex flex-wrap items-center gap-1" data-testid="terminal-palette-swatches">
									{paletteEntries.map(([key, color]) => (
										<span
											key={key}
											title={`${key}: ${color}`}
											style={{ backgroundColor: color }}
											className="h-4 w-4 rounded-xs border border-border/70"
										/>
									))}
								</div>
							) : null}
							{hasCustomization ? (
								<Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => void handleReset()}>
									{t("terminalAppearance.reset")}
								</Button>
							) : null}
						</div>
					</SettingRow>
				) : null}

				{daemonStatus ? (
					<SettingRow
						title={t("terminalAppearance.daemonTitle")}
						description={
							!daemonStatus.enabled
								? t("terminalAppearance.daemonDisabled")
								: daemonStatus.running
									? t("terminalAppearance.daemonRunning", {
											pid: daemonStatus.pid ?? 0,
											live: daemonStatus.liveSessions,
										})
									: t("terminalAppearance.daemonStandby")
						}
						border={false}
					>
						{daemonStatus.running ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								disabled={busy}
								onClick={() => void handleShutdownDaemon()}
							>
								{t("terminalAppearance.daemonStopAction")}
							</Button>
						) : null}
					</SettingRow>
				) : null}
			</SettingSection>
		</div>
	);
}
