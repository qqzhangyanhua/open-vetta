import { toVettaFileUrl } from "@shared/lib/utils";
import { StageDialogContent } from "@vetta-org/theme-ui/shared";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BrowserCapture, CaptureComputedStyles, CaptureElement } from "../../../shared/browser-capture";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

const COPIED_RESET_MS = 1_500;

function summarizeComputedStyles(styles: CaptureComputedStyles): readonly string[] {
	const items: string[] = [];
	const layout = [styles.display, styles.flexDirection, styles.gap ? `gap ${styles.gap}` : null]
		.filter(Boolean)
		.join(" · ");
	if (layout) items.push(layout);
	if (styles.fontSize) {
		items.push(`${styles.fontSize}${styles.fontWeight ? ` / ${styles.fontWeight}` : ""}`);
	}
	if (styles.padding && styles.padding !== "0px") {
		items.push(`pad ${styles.padding}`);
	}
	if (styles.borderRadius && styles.borderRadius !== "0px") {
		items.push(`radius ${styles.borderRadius}`);
	}
	if (styles.color) items.push(styles.color);
	if (styles.backgroundColor && styles.backgroundColor !== "rgba(0, 0, 0, 0)" && styles.backgroundColor !== "transparent") {
		items.push(`bg ${styles.backgroundColor}`);
	}
	return items;
}

function CaptureElementInspector({ element }: { readonly element: CaptureElement }) {
	const { t } = useTranslation("chat");
	const [expanded, setExpanded] = useState(false);
	const [copiedTarget, setCopiedTarget] = useState<"selector" | "html" | null>(null);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current) clearTimeout(timerRef.current);
		};
	}, []);

	const copyText = (kind: "selector" | "html", value: string) => {
		void navigator.clipboard
			?.writeText(value)
			.then(() => {
				setCopiedTarget(kind);
				if (timerRef.current) clearTimeout(timerRef.current);
				timerRef.current = setTimeout(() => {
					setCopiedTarget((prev) => (prev === kind ? null : prev));
				}, COPIED_RESET_MS);
			})
			.catch(() => undefined);
	};

	const styleChips = element.computedStyles ? summarizeComputedStyles(element.computedStyles) : [];
	const hasExtraDetails = Boolean(
		element.htmlSnippet ||
			(element.ancestorPath && element.ancestorPath.length > 0) ||
			styleChips.length > 0,
	);

	return (
		<div className="mb-4 rounded-lg border border-border/70 bg-card/80 p-2.5 text-xs">
			<div className="flex flex-wrap items-center gap-1.5">
				<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
					{`<${element.tag}>`}
				</code>
				{element.accessibility?.role && (
					<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
						{element.accessibility.role}
					</span>
				)}
				{element.componentHint && (
					<span
						className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
						title={element.componentHint}
					>
						{element.componentHint}
					</span>
				)}
			</div>

			<code
				className="mt-1.5 block break-all rounded bg-muted/70 px-2 py-1 font-mono text-[11px] text-foreground"
				title={element.locator}
			>
				{element.locator}
			</code>

			<div className="mt-2 flex flex-wrap items-center gap-1.5">
				<Button
					type="button"
					variant="field"
					size="xs"
					onClick={() => copyText("selector", element.locator)}
				>
					<span aria-hidden="true" className="icon-[solar--copy-linear] size-3 text-muted-foreground" />
					{copiedTarget === "selector" ? t("browserCapture.copied") : t("browserCapture.copySelector")}
				</Button>
				{element.htmlSnippet && (
					<Button
						type="button"
						variant="field"
						size="xs"
						onClick={() => copyText("html", element.htmlSnippet ?? "")}
					>
						<span aria-hidden="true" className="icon-[solar--code-linear] size-3 text-muted-foreground" />
						{copiedTarget === "html" ? t("browserCapture.copied") : t("browserCapture.copyHtml")}
					</Button>
				)}
			</div>

			{hasExtraDetails && (
				<div className="mt-2 border-t border-border/50 pt-2">
					<button
						type="button"
						aria-expanded={expanded}
						onClick={() => setExpanded((prev) => !prev)}
						className="flex w-full items-center justify-between text-[11px] text-muted-foreground transition-colors hover:text-foreground"
					>
						<span>{t(expanded ? "browserCapture.hideDom" : "browserCapture.inspectDom")}</span>
						<span
							aria-hidden="true"
							className={`icon-[solar--alt-arrow-down-linear] size-3.5 transition-transform ${expanded ? "rotate-180" : ""}`}
						/>
					</button>

					{expanded && (
						<div className="mt-2 space-y-2">
							{element.ancestorPath && element.ancestorPath.length > 0 && (
								<div>
									<div className="text-[10px] font-medium text-muted-foreground">
										{t("browserCapture.pathLabel")}
									</div>
									<div className="mt-0.5 break-all font-mono text-[10px] text-foreground/90">
										{element.ancestorPath.join(" › ")}
									</div>
								</div>
							)}

							{styleChips.length > 0 && (
								<div>
									<div className="text-[10px] font-medium text-muted-foreground">
										{t("browserCapture.stylesLabel")}
									</div>
									<div className="mt-1 flex flex-wrap gap-1">
										{styleChips.map((chip) => (
											<span
												key={chip}
												className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/90"
											>
												{chip}
											</span>
										))}
									</div>
								</div>
							)}

							{element.htmlSnippet && (
								<pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/80 p-2 font-mono text-[10px] leading-relaxed text-foreground">
									{element.htmlSnippet}
								</pre>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);
}

export function BrowserCaptureDialog({
	capture,
	onCancel,
	onSave,
	editing,
	onCloseAutoFocus,
}: {
	capture: BrowserCapture;
	onCancel: () => void;
	/** 不传即只读：对话历史里点开已发送的截图，只看不改。 */
	onSave?: (note: string) => void;
	editing?: boolean;
	onCloseAutoFocus?: (event: Event) => void;
}) {
	const { t } = useTranslation("chat");
	const [note, setNote] = useState(capture.note);
	return (
		<Dialog.Root
			open
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
		>
			<StageDialogContent
				onCloseAutoFocus={onCloseAutoFocus}
				artwork={
					<img
						className="max-h-[75vh] w-[min(60vw,900px)] max-w-full rounded-xl object-contain"
						src={toVettaFileUrl(capture.imagePath)}
						alt={t("browserCapture.preview")}
					/>
				}
			>
				<Dialog.Title className="break-words text-xl font-semibold">
					{capture.title || t("browserCapture.preview")}
				</Dialog.Title>
				<Dialog.Description className="mt-2 break-all text-xs text-muted-foreground">{capture.url}</Dialog.Description>
				<p className="my-3 text-xs tabular-nums text-muted-foreground">
					{capture.width} × {capture.height} PNG
				</p>
				{capture.element ? <CaptureElementInspector element={capture.element} /> : null}
				{onSave ? (
					<>
						<label className="space-y-2 text-sm">
							{t("browserCapture.note")}
							<Textarea value={note} maxLength={10000} onChange={(event) => setNote(event.target.value)} />
						</label>
						<Button variant="primary" className="mt-6" onClick={() => onSave(note)}>
							{t(editing ? "browserCapture.save" : "browserCapture.add")}
						</Button>
						<Button variant="ghost" className="mt-2" onClick={onCancel}>
							{t("browserCapture.cancel")}
						</Button>
					</>
				) : (
					<>
						{capture.note ? (
							<p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{capture.note}</p>
						) : null}
						<Button variant="secondary" className="mt-6" onClick={onCancel}>
							{t("browserCapture.close")}
						</Button>
					</>
				)}
			</StageDialogContent>
		</Dialog.Root>
	);
}
