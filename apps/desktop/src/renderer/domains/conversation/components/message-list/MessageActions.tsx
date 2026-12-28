import {
	CopyButton as ThemeCopyButton,
	RelativeTimeLabel as ThemeRelativeTimeLabel,
	formatDuration,
	formatTime,
} from "@vetta-org/theme-ui/chat/MessageActions";
import { useTranslation } from "react-i18next";

export { formatDuration, formatTime };

/** 回复结束多久了。写法跟随界面语言（theme-ui 不依赖 i18n，语言由这里传入）。 */
export function RelativeTimeLabel({ endedAt }: { endedAt: number }): JSX.Element | null {
	const { i18n } = useTranslation("chat");
	return <ThemeRelativeTimeLabel endedAt={endedAt} locale={i18n.language} />;
}

export function GenerateMemoryButton({
	label,
	onGenerate,
}: {
	readonly label: string;
	readonly onGenerate: () => void;
}): JSX.Element {
	return (
		<button
			type="button"
			onClick={onGenerate}
			title={label}
			aria-label={label}
			className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground/45 transition-colors hover:bg-muted/60 hover:text-foreground"
		>
			<span className="icon-[solar--notebook-linear] h-3.5 w-3.5" />
		</button>
	);
}

export function CopyButton({
	getText,
	onCopy,
}: {
	getText: () => string;
	onCopy?: () => void | Promise<void>;
}): JSX.Element {
	const { t } = useTranslation("chat");
	return (
		<ThemeCopyButton
			getText={getText}
			onCopy={onCopy}
			labels={{
				copy: t("messageList.copyButton.copy"),
				copied: t("messageList.copyButton.copied"),
			}}
		/>
	);
}
