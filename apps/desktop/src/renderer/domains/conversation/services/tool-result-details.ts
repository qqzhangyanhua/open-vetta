import type {
	AskUserQuestionResolution,
	KnowledgeToolUiDetails,
	PlanReviewResolution,
	ToolAudioPreview,
	ToolCallUiDetails,
	ToolImagePreview,
} from "@shared/store/atoms";
import { readMcpAppAttachment, selectMcpMediaCandidates } from "@vetta/runtime-mcp/browser";
import type { CardDescriptor } from "@vetta-org/plugin-sdk";
import { parseCodemodeDetails } from "../../../shared/conversation/codemode-details";
import { parseExternalWorkingCopyDetails } from "../../../shared/conversation/external-working-copy-details";
import { parseToolSearchDetails } from "../../../shared/conversation/tool-search-details";

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asFiniteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function base64SizeBytes(data: string): number {
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

export function extractToolImagePreview(result: unknown, details: unknown): ToolImagePreview | undefined {
	return extractToolImagePreviews(result, details)[0];
}

export function extractToolImagePreviews(result: unknown, details: unknown): ToolImagePreview[] {
	const resultRecord = asRecord(result);
	const content = Array.isArray(resultRecord?.content) ? resultRecord.content : Array.isArray(result) ? result : [];
	const images = selectMcpMediaCandidates(
		content.filter(
			(part): part is { type: "image"; data: string; mimeType: string; url?: string; sizeBytes?: number } => {
				const record = asRecord(part);
				return record?.type === "image" && typeof record.data === "string" && typeof record.mimeType === "string";
			},
		),
	);

	const detailsRecord = asRecord(details) ?? asRecord(resultRecord?.details);
	const imageDetails = asRecord(detailsRecord?.image);
	return images.map((image) => ({
		data: image.data,
		mimeType: image.mimeType,
		url: typeof image.url === "string" ? image.url : undefined,
		originalPath: typeof imageDetails?.originalPath === "string" ? imageDetails.originalPath : undefined,
		originalMimeType: typeof imageDetails?.originalMimeType === "string" ? imageDetails.originalMimeType : undefined,
		originalSizeBytes: asFiniteNumber(imageDetails?.originalSizeBytes),
		originalWidth: asFiniteNumber(imageDetails?.originalWidth),
		originalHeight: asFiniteNumber(imageDetails?.originalHeight),
		processedSizeBytes:
			asFiniteNumber(imageDetails?.processedSizeBytes) ??
			asFiniteNumber(image.sizeBytes) ??
			base64SizeBytes(image.data),
		processedWidth: asFiniteNumber(imageDetails?.processedWidth),
		processedHeight: asFiniteNumber(imageDetails?.processedHeight),
		wasResized: typeof imageDetails?.wasResized === "boolean" ? imageDetails.wasResized : undefined,
	}));
}

export function extractToolAudioPreviews(result: unknown, details: unknown): ToolAudioPreview[] {
	const resultRecord = asRecord(result);
	const detailsRecord = asRecord(details) ?? asRecord(resultRecord?.details);
	const sources = [
		Array.isArray(resultRecord?.content) ? resultRecord.content : [],
		Array.isArray(detailsRecord?.content) ? detailsRecord.content : [],
		Array.isArray(detailsRecord?.media) ? detailsRecord.media : [],
	].flat();
	const candidates = sources.flatMap((part) => {
		const record = asRecord(part);
		return record?.type === "audio" && typeof record.data === "string" && typeof record.mimeType === "string"
			? [{ data: record.data, mimeType: record.mimeType }]
			: [];
	});
	return selectMcpMediaCandidates(candidates.map((candidate) => ({ ...candidate, type: "audio" as const }))).map(
		({ data, mimeType }) => ({ data, mimeType }),
	);
}

export function extractToolMcpApp(result: unknown, details: unknown) {
	const resultRecord = asRecord(result);
	return readMcpAppAttachment(details ?? resultRecord?.details);
}

export function extractToolUiDetails(result: unknown, details: unknown): ToolCallUiDetails | undefined {
	const resultRecord = asRecord(result);
	const detailsRecord = asRecord(details) ?? asRecord(resultRecord?.details);
	if (!detailsRecord) return undefined;

	const diff = typeof detailsRecord.diff === "string" ? detailsRecord.diff : undefined;
	const firstChangedLine = asFiniteNumber(detailsRecord.firstChangedLine);
	const askUserQuestion = extractAskUserQuestion(detailsRecord);
	const knowledge = extractKnowledge(detailsRecord);
	const planReview = extractPlanReview(detailsRecord);
	const toolSearch = parseToolSearchDetails(detailsRecord);
	const codemode = parseCodemodeDetails(detailsRecord);
	const externalWorkingCopy = parseExternalWorkingCopyDetails(detailsRecord);
	if (
		diff === undefined &&
		firstChangedLine === undefined &&
		askUserQuestion === undefined &&
		knowledge === undefined &&
		planReview === undefined &&
		toolSearch === undefined &&
		codemode === undefined &&
		externalWorkingCopy === undefined
	)
		return undefined;

	return {
		...(diff !== undefined ? { diff } : {}),
		...(firstChangedLine !== undefined ? { firstChangedLine } : {}),
		...(askUserQuestion !== undefined ? { askUserQuestion } : {}),
		...(planReview !== undefined ? { planReview } : {}),
		...(knowledge !== undefined ? { knowledge } : {}),
		...(toolSearch !== undefined ? { toolSearch } : {}),
		...(codemode !== undefined ? { codemode } : {}),
		...(externalWorkingCopy !== undefined ? { externalWorkingCopy } : {}),
	};
}

/** 从知识库工具的 details 里识别结构（按字段形状判别工具种类）。 */
function extractKnowledge(details: Record<string, unknown>): KnowledgeToolUiDetails | undefined {
	if (Array.isArray(details.pages)) {
		const pages = details.pages
			.map((p) => asRecord(p))
			.filter((p): p is Record<string, unknown> => p !== undefined)
			.map((p) => ({
				id: typeof p.id === "string" ? p.id : "",
				absolutePath: typeof p.absolutePath === "string" ? p.absolutePath : "",
				title: typeof p.title === "string" ? p.title : "",
				summary: typeof p.summary === "string" ? p.summary : "",
				tags: Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === "string") : [],
			}));
		const count = asFiniteNumber(details.count) ?? pages.length;
		return { kind: "filter", count, pages };
	}
	if (Array.isArray(details.tags)) {
		const tags = details.tags
			.map((t) => asRecord(t))
			.filter((t): t is Record<string, unknown> => t !== undefined)
			.map((t) => ({
				tag: typeof t.tag === "string" ? t.tag : "",
				count: asFiniteNumber(t.count) ?? 0,
			}));
		return { kind: "tags", tags };
	}
	if (typeof details.action === "string" && typeof details.id === "string") {
		return {
			kind: "write",
			action: details.action,
			id: details.id,
			absolutePath: typeof details.absolutePath === "string" ? details.absolutePath : "",
			...(typeof details.movedFrom === "string" ? { movedFrom: details.movedFrom } : {}),
		};
	}
	return undefined;
}

/**
 * Parse card descriptors a tool emitted on its out-of-band `details.cards`.
 * Each is `{ type, key?, payload?, title?, icon? }`; `type` selects a plugin
 * card renderer host-side. Model-invisible — `details` never reaches the LLM.
 */
export function extractToolCards(result: unknown, details: unknown): CardDescriptor[] | undefined {
	const resultRecord = asRecord(result);
	const detailsRecord = asRecord(details) ?? asRecord(resultRecord?.details);
	const raw = detailsRecord?.cards;
	if (!Array.isArray(raw)) return undefined;
	const cards: CardDescriptor[] = [];
	for (const entry of raw) {
		const record = asRecord(entry);
		if (!record || typeof record.type !== "string" || record.type.length === 0) continue;
		cards.push({
			type: record.type,
			...(typeof record.key === "string" ? { key: record.key } : {}),
			...("payload" in record ? { payload: record.payload } : {}),
			...(typeof record.title === "string" ? { title: record.title } : {}),
			...(typeof record.icon === "string" ? { icon: record.icon } : {}),
		});
	}
	return cards.length > 0 ? cards : undefined;
}

/** exit_plan_mode 的 details（{decision, plan?}）→ 计划卡片上的审批结论。 */
function extractPlanReview(detailsRecord: Record<string, unknown>): PlanReviewResolution | undefined {
	const { decision, plan } = detailsRecord;
	if (decision !== "approve" && decision !== "revise" && decision !== "cancelled") return undefined;
	return { decision, ...(typeof plan === "string" ? { plan } : {}) };
}

/** ask_user_question 的 details（{cancelled, answers}）→ transcript 富视图用的 resolution。 */
function extractAskUserQuestion(detailsRecord: Record<string, unknown>): AskUserQuestionResolution | undefined {
	if (typeof detailsRecord.cancelled !== "boolean" || !Array.isArray(detailsRecord.answers)) return undefined;
	const answers = (detailsRecord.answers as Array<Record<string, unknown>>)
		.filter((a) => a && typeof a.question === "string" && Array.isArray(a.answers))
		.map((a) => ({
			question: a.question as string,
			answers: (a.answers as unknown[]).filter((x): x is string => typeof x === "string"),
		}));
	return { cancelled: detailsRecord.cancelled, answers };
}
