import { type WebContents, webContents } from "electron";
import { z } from "zod";
import { type BrowserCaptureApi, captureElementSchema, captureRectSchema } from "../../shared/browser-capture.js";

const pointSchema = z.object({ x: z.number().finite().nonnegative(), y: z.number().finite().nonnegative() });
const scrollSchema = z.object({
	x: z.number().finite().min(-12000).max(12000),
	y: z.number().finite().min(-12000).max(12000),
	point: pointSchema,
});
const inspectionSchema = z.object({
	url: z.string().max(8192),
	title: z.string().max(500),
	viewport: z.object({ width: z.number().positive().max(12000), height: z.number().positive().max(12000) }),
	elements: z.array(z.object({ rect: captureRectSchema, element: captureElementSchema })).max(64),
});

/**
 * Runs only in an isolated guest world (`executeJavaScriptInIsolatedWorld`);
 * MUST remain completely self-contained (zero outer closures or module references)
 * because it is serialized via `inspectPage.toString()`.
 */
export function inspectPage(x: number, y: number) {
	const SAFE_ATTRS = new Set([
		"id",
		"class",
		"role",
		"type",
		"name",
		"placeholder",
		"alt",
		"title",
		"for",
		"href",
		"src",
		"disabled",
		"data-testid",
		"data-test",
		"data-qa",
		"data-slot",
		"data-variant",
		"data-size",
		"data-state",
		"data-orientation",
		"data-component",
		"data-sentry-component",
		"data-astro-source-file",
		"data-source",
	]);
	const VOID_TAGS = new Set([
		"area",
		"base",
		"br",
		"col",
		"embed",
		"hr",
		"img",
		"input",
		"link",
		"meta",
		"param",
		"source",
		"track",
		"wbr",
	]);
	const SKIP_HTML_TAGS = new Set(["script", "style", "noscript", "template"]);
	const SECRET_KEY_RE =
		/(?:access_token|auth_token|id_token|refresh_token|api_key|apikey|client_secret|password|passwd|secret|session_id|sessionid|csrf|x-amz-|signature|^token$|^key$|^sig$|^auth$)/i;

	const escapeCssIdent = (value: string): string => {
		if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
			return CSS.escape(value);
		}
		return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
	};

	const escapeHtml = (value: string): string =>
		value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

	const parentAcrossShadow = (el: Element): Element | null => {
		if (el.parentElement) return el.parentElement;
		const root = el.getRootNode?.();
		if (root && "host" in root && (root as ShadowRoot).host instanceof Element) {
			return (root as ShadowRoot).host;
		}
		return null;
	};

	const sanitizeUrlAttr = (raw: string): string => {
		const trimmed = raw.trim();
		if (/^data:/i.test(trimmed)) return "[data-url]";
		if (/^javascript:/i.test(trimmed)) return "[script-url]";
		try {
			const parsed = new URL(trimmed, location.href);
			let redacted = false;
			for (const key of Array.from(parsed.searchParams.keys())) {
				if (SECRET_KEY_RE.test(key)) {
					parsed.searchParams.set(key, "[REDACTED]");
					redacted = true;
				}
			}
			if (parsed.username || parsed.password) {
				parsed.username = "";
				parsed.password = "";
				redacted = true;
			}
			if (parsed.hash && /(?:token|secret|key|password|session)/i.test(parsed.hash)) {
				parsed.hash = "#[REDACTED]";
				redacted = true;
			}
			if (redacted) {
				const isRelative = !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed);
				return (isRelative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString()).slice(0, 160);
			}
		} catch {
			// Fall through to plain truncation.
		}
		if (SECRET_KEY_RE.test(trimmed) && /[=:]/.test(trimmed)) return "[REDACTED]";
		return trimmed.length > 160 ? `${trimmed.slice(0, 157)}…` : trimmed;
	};

	const sanitizeAttrValue = (name: string, raw: string): string => {
		if (name === "href" || name === "src") return sanitizeUrlAttr(raw);
		const compact = raw.replace(/\s+/g, " ").trim();
		if (SECRET_KEY_RE.test(name)) return "[REDACTED]";
		if (compact.length > 160) return `${compact.slice(0, 157)}…`;
		return compact;
	};

	const cleanClassTokens = (el: Element): string[] => {
		const raw = typeof el.className === "string" ? el.className : (el.getAttribute("class") ?? "");
		return raw
			.split(/\s+/)
			.map((token) => token.trim())
			.filter(Boolean);
	};

	const selectorClassesFor = (el: Element): string[] =>
		cleanClassTokens(el)
			.filter((token) => /^[a-zA-Z_-][a-zA-Z0-9_-]{0,40}$/.test(token))
			.slice(0, 2);

	const segmentFor = (el: Element, includeNth: boolean): string => {
		const tag = el.tagName.toLowerCase();
		if (el.id) return `${tag}#${escapeCssIdent(el.id)}`;
		const testId = el.getAttribute("data-testid");
		if (testId) return `[data-testid=${JSON.stringify(testId)}]`;
		const slot = el.getAttribute("data-slot");
		if (slot && /^[a-zA-Z0-9_-]+$/.test(slot)) return `${tag}[data-slot=${JSON.stringify(slot)}]`;
		const classes = selectorClassesFor(el);
		const base = classes.length > 0 ? `${tag}.${classes.map(escapeCssIdent).join(".")}` : tag;
		if (!includeNth || !el.parentElement) return base;
		const sameTagSiblings = Array.from(el.parentElement.children).filter((child) => child.tagName === el.tagName);
		if (sameTagSiblings.length <= 1) return base;
		const idx = sameTagSiblings.indexOf(el);
		return idx >= 0 ? `${base}:nth-of-type(${idx + 1})` : base;
	};

	const buildLocator = (target: Element): string => {
		if (target.id) return `#${escapeCssIdent(target.id)}`.slice(0, 400);
		const testId = target.getAttribute("data-testid");
		if (testId) return `[data-testid=${JSON.stringify(testId)}]`.slice(0, 400);

		const parts: string[] = [];
		let node: Element | null = target;
		let depth = 0;
		while (node && depth < 4) {
			const tag = node.tagName.toLowerCase();
			if (tag === "html" || tag === "body") break;
			if (depth > 0 && node.id) {
				parts.unshift(`#${escapeCssIdent(node.id)}`);
				break;
			}
			const ancestorTestId = depth > 0 ? node.getAttribute("data-testid") : null;
			if (ancestorTestId) {
				parts.unshift(`[data-testid=${JSON.stringify(ancestorTestId)}]`);
				break;
			}
			parts.unshift(segmentFor(node, true));
			node = node.parentElement;
			depth += 1;
		}
		return (parts.join(" > ") || target.tagName.toLowerCase()).slice(0, 400);
	};

	const buildAncestorPath = (target: Element): string[] => {
		const chain: string[] = [];
		let parent = parentAcrossShadow(target);
		while (parent && chain.length < 8) {
			const tag = parent.tagName.toLowerCase();
			if (tag === "html" || tag === "body") break;
			chain.unshift(segmentFor(parent, false).slice(0, 160));
			parent = parentAcrossShadow(parent);
		}
		return chain;
	};

	const detectComponentHint = (target: Element): string | undefined => {
		const HINT_ATTRS = [
			"data-astro-source-file",
			"data-source",
			"data-sentry-component",
			"data-component",
			"data-slot",
		] as const;
		let node: Element | null = target;
		let hops = 0;
		while (node && hops < 3) {
			for (const attr of HINT_ATTRS) {
				const val = node.getAttribute(attr)?.trim();
				if (val) {
					const prefix = attr === "data-slot" ? "slot:" : "";
					return `${prefix}${val}`.slice(0, 300);
				}
			}
			node = parentAcrossShadow(node);
			hops += 1;
		}
		return undefined;
	};

	const inferImplicitRole = (el: Element): string | null => {
		const tag = el.tagName.toLowerCase();
		switch (tag) {
			case "button":
				return "button";
			case "a":
				return el.hasAttribute("href") ? "link" : null;
			case "input": {
				const type = (el.getAttribute("type") ?? "text").toLowerCase();
				if (type === "checkbox") return "checkbox";
				if (type === "radio") return "radio";
				if (type === "button" || type === "submit" || type === "reset") return "button";
				if (type === "search") return "searchbox";
				if (type === "range") return "slider";
				return "textbox";
			}
			case "textarea":
				return "textbox";
			case "select":
				return "combobox";
			case "img":
				return "img";
			case "nav":
				return "navigation";
			case "main":
				return "main";
			case "header":
				return "banner";
			case "footer":
				return "contentinfo";
			case "aside":
				return "complementary";
			case "dialog":
				return "dialog";
			case "h1":
			case "h2":
			case "h3":
			case "h4":
			case "h5":
			case "h6":
				return "heading";
			case "ul":
			case "ol":
				return "list";
			case "li":
				return "listitem";
			case "table":
				return "table";
			default:
				return null;
		}
	};

	const extractAccessibility = (el: Element, visibleText: string) => {
		const explicitRole = el.getAttribute("role")?.trim() || null;
		const role = (explicitRole ?? inferImplicitRole(el))?.slice(0, 80) ?? null;

		let labelledByText = "";
		const labelledBy = el.getAttribute("aria-labelledby")?.trim();
		if (labelledBy) {
			labelledByText = labelledBy
				.split(/\s+/)
				.map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
				.filter(Boolean)
				.join(" ");
		}
		const rawName =
			el.getAttribute("aria-label")?.trim() ||
			labelledByText ||
			el.getAttribute("alt")?.trim() ||
			el.getAttribute("placeholder")?.trim() ||
			el.getAttribute("title")?.trim() ||
			(role === "button" || role === "link" || role === "heading" ? visibleText : "");
		const name = rawName ? rawName.replace(/\s+/g, " ").trim().slice(0, 200) : null;

		const ariaDisabled = el.getAttribute("aria-disabled");
		const htmlDisabled = "disabled" in el && Boolean((el as HTMLButtonElement).disabled);
		const disabled = htmlDisabled || ariaDisabled === "true" ? true : undefined;

		const ariaExpanded = el.getAttribute("aria-expanded");
		const expanded = ariaExpanded === "true" ? true : ariaExpanded === "false" ? false : undefined;

		return {
			role,
			name,
			...(disabled !== undefined ? { disabled } : {}),
			...(expanded !== undefined ? { expanded } : {}),
		};
	};

	const extractComputedStyles = (el: Element, rectWidth: number, rectHeight: number) => {
		const cs = getComputedStyle(el);
		const display = (cs.display || "block").slice(0, 80);
		const isFlex = display.includes("flex");
		const isGrid = display.includes("grid");
		const width = !cs.width || cs.width === "auto" ? `${Math.round(rectWidth)}px` : cs.width.slice(0, 80);
		const height = !cs.height || cs.height === "auto" ? `${Math.round(rectHeight)}px` : cs.height.slice(0, 80);
		const borderWidth = cs.borderTopWidth || cs.borderWidth || "0px";
		const borderStyle = cs.borderTopStyle || cs.borderStyle || "none";
		const hasBorder = borderStyle !== "none" && !/^0(?:px)?$/.test(borderWidth.trim());
		const borderSummary = hasBorder
			? `${borderWidth} ${borderStyle} ${cs.borderTopColor || cs.borderColor || ""}`.trim().slice(0, 160)
			: undefined;
		const boxShadow = cs.boxShadow && cs.boxShadow !== "none" ? cs.boxShadow.slice(0, 200) : undefined;
		const gap =
			(isFlex || isGrid) && cs.gap && cs.gap !== "normal" && cs.gap !== "0px" ? cs.gap.slice(0, 80) : undefined;

		return {
			display,
			position: (cs.position || "static").slice(0, 80),
			...(isFlex && cs.flexDirection ? { flexDirection: cs.flexDirection.slice(0, 80) } : {}),
			...((isFlex || isGrid) && cs.justifyContent && cs.justifyContent !== "normal"
				? { justifyContent: cs.justifyContent.slice(0, 80) }
				: {}),
			...((isFlex || isGrid) && cs.alignItems && cs.alignItems !== "normal"
				? { alignItems: cs.alignItems.slice(0, 80) }
				: {}),
			...(gap ? { gap } : {}),
			...(isGrid && cs.gridTemplateColumns && cs.gridTemplateColumns !== "none"
				? { gridTemplateColumns: cs.gridTemplateColumns.slice(0, 160) }
				: {}),
			width,
			height,
			margin: (cs.margin || "0px").slice(0, 120),
			padding: (cs.padding || "0px").slice(0, 120),
			color: (cs.color || "").slice(0, 120),
			backgroundColor: (cs.backgroundColor || "").slice(0, 120),
			...(borderSummary ? { border: borderSummary } : {}),
			borderRadius: (cs.borderRadius || "0px").slice(0, 120),
			...(boxShadow ? { boxShadow } : {}),
			fontFamily: (cs.fontFamily || "").slice(0, 200),
			fontSize: (cs.fontSize || "").slice(0, 80),
			fontWeight: (cs.fontWeight || "").slice(0, 80),
			lineHeight: (cs.lineHeight || "").slice(0, 80),
		};
	};

	const serializeCleanHtml = (el: Element, depth: number): string => {
		const tag = el.tagName.toLowerCase();
		if (SKIP_HTML_TAGS.has(tag)) return "";

		const attrs: string[] = [];
		for (const attr of Array.from(el.attributes)) {
			const name = attr.name.toLowerCase();
			if (name === "value") continue;
			if (!SAFE_ATTRS.has(name) && !name.startsWith("aria-")) continue;
			if (name === "disabled") {
				attrs.push("disabled");
				continue;
			}
			const cleanVal = sanitizeAttrValue(name, attr.value);
			attrs.push(`${name}="${escapeHtml(cleanVal)}"`);
		}
		const openTag = attrs.length > 0 ? `<${tag} ${attrs.join(" ")}>` : `<${tag}>`;
		if (VOID_TAGS.has(tag)) return openTag;
		if (tag === "svg") return `${openTag}…</${tag}>`;
		if (tag === "input" || tag === "textarea" || tag === "select" || el.hasAttribute("contenteditable")) {
			return `${openTag}</${tag}>`;
		}

		if (depth >= 2) {
			const childCount = el.children.length;
			if (childCount > 0) return `${openTag}…</${tag}>`;
			const leafText = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
			return `${openTag}${escapeHtml(leafText)}</${tag}>`;
		}

		const pieces: string[] = [];
		let childElementsSeen = 0;
		for (const node of Array.from(el.childNodes)) {
			if (node.nodeType === 3) {
				const txt = (node.textContent ?? "").replace(/\s+/g, " ").trim();
				if (txt) pieces.push(escapeHtml(txt.slice(0, 120)));
			} else if (node.nodeType === 1) {
				if (childElementsSeen >= 6) {
					pieces.push("…");
					break;
				}
				const serialized = serializeCleanHtml(node as Element, depth + 1);
				if (serialized) {
					pieces.push(serialized);
					childElementsSeen += 1;
				}
			}
		}
		return `${openTag}${pieces.join("")}</${tag}>`;
	};

	let hit = document.elementFromPoint(x, y);
	while (hit?.shadowRoot) {
		const inner = hit.shadowRoot.elementFromPoint(x, y);
		if (!inner || inner === hit) break;
		hit = inner;
	}
	const interactive = hit?.closest("button,a[href],input,select,textarea,[role=button],[role=link]");
	let current: Element | null = interactive ?? hit;
	const elements = [];
	while (current && elements.length < 64) {
		const bounds = current.getBoundingClientRect();
		const left = Math.max(0, bounds.left);
		const top = Math.max(0, bounds.top);
		const width = Math.min(innerWidth, bounds.right) - left;
		const height = Math.min(innerHeight, bounds.bottom) - top;
		if (width > 0 && height > 0) {
			let text = "";
			if (!current.closest("input,textarea,select,[contenteditable]")) {
				const walker = document.createTreeWalker(current, NodeFilter.SHOW_TEXT);
				let node = walker.nextNode();
				let visited = 0;
				while (node && text.length < 500 && visited++ < 2000) {
					const parent = node.parentElement;
					if (
						parent &&
						!parent.closest("input,textarea,select,[contenteditable],script,style,[hidden],[aria-hidden=true]") &&
						parent.getClientRects().length > 0 &&
						getComputedStyle(parent).visibility !== "hidden"
					) {
						text += ` ${node.textContent ?? ""}`;
					}
					node = walker.nextNode();
				}
				text = text.replace(/\s+/g, " ").trim().slice(0, 500);
			}
			const cssClasses = cleanClassTokens(current).join(" ").slice(0, 400) || undefined;
			const ancestorPath = buildAncestorPath(current);
			const componentHint = detectComponentHint(current);
			const htmlRaw = serializeCleanHtml(current, 0);
			const htmlSnippet = htmlRaw.length > 2200 ? `${htmlRaw.slice(0, 2197)}…` : htmlRaw || undefined;

			elements.push({
				rect: { x: left, y: top, width, height },
				element: {
					tag: current.tagName.toLowerCase().slice(0, 80),
					text,
					locator: buildLocator(current),
					...(cssClasses ? { cssClasses } : {}),
					...(ancestorPath.length > 0 ? { ancestorPath } : {}),
					...(componentHint ? { componentHint } : {}),
					accessibility: extractAccessibility(current, text),
					computedStyles: extractComputedStyles(current, width, height),
					...(htmlSnippet ? { htmlSnippet } : {}),
				},
			});
		}
		current = parentAcrossShadow(current);
	}
	return {
		url: location.href.slice(0, 8192),
		title: document.title.slice(0, 500),
		viewport: { width: innerWidth, height: innerHeight },
		elements,
	};
}

export class BrowserCaptureService implements BrowserCaptureApi {
	constructor(
		private readonly owner: WebContents,
		private readonly resolve = webContents.fromId,
	) {}
	private guest(id: unknown): WebContents {
		if (typeof id !== "number" || !Number.isSafeInteger(id)) throw new Error("Invalid browser guest");
		const guest = this.resolve(id);
		if (!guest || guest.isDestroyed() || guest.hostWebContents !== this.owner || guest.getType() !== "webview")
			throw new Error("Untrusted browser guest");
		return guest;
	}
	async inspect(id: unknown, point: unknown) {
		const { x, y } = pointSchema.parse(point);
		const guest = this.guest(id);
		const result: unknown = await guest.executeJavaScriptInIsolatedWorld(999, [
			{ code: `(${inspectPage.toString()})(${x},${y})` },
		]);
		return inspectionSchema.parse(result);
	}
	async capture(id: unknown, expectedUrl: unknown) {
		const guest = this.guest(id);
		if (typeof expectedUrl !== "string" || guest.getURL() !== expectedUrl) throw new Error("Browser page changed");
		const image = await guest.capturePage();
		if (guest.isDestroyed() || guest.getURL() !== expectedUrl) throw new Error("Browser page changed");
		const size = image.getSize();
		if (image.isEmpty() || size.width > 12000 || size.height > 12000 || size.width * size.height > 64_000_000)
			throw new Error("Browser screenshot is too large or empty");
		return { data: image.toPNG().toString("base64"), ...size };
	}
	async scroll(id: unknown, delta: unknown) {
		const { x, y, point } = scrollSchema.parse(delta);
		const guest = this.guest(id);
		const zoom = guest.getZoomFactor();
		guest.sendInputEvent({
			type: "mouseWheel",
			x: Math.round(point.x * zoom),
			y: Math.round(point.y * zoom),
			deltaX: -x,
			deltaY: -y,
			canScroll: true,
		});
	}
}
