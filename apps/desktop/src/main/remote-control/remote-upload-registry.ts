import { randomUUID } from "node:crypto";
import { REMOTE_MAX_UPLOAD_BYTES } from "@vetta/remote-control";
import type { PromptAttachmentRef } from "@vetta/runtime-core";
import type { RemoteUploadWriter } from "./desktop-remote-mirror-types.js";
import { RemoteOperationError } from "./remote-error-mapping.js";

/** An upload the phone never referenced in a prompt is forgotten after this long. */
const UPLOAD_TTL_MS = 30 * 60 * 1000;
const MAX_PENDING_UPLOADS = 32;

interface PendingUpload {
	readonly sessionKey: string;
	readonly ref: PromptAttachmentRef;
	readonly at: number;
}

/** 管理手机端暂存附件的 base64 校验、单次消费归属检查与超时淘汰。 */
export class RemoteUploadRegistry {
	private readonly uploads = new Map<string, PendingUpload>();

	constructor(
		private readonly saveUpload: RemoteUploadWriter,
		private readonly now: () => number,
	) {}

	async store(sessionKey: string, payload: Record<string, unknown>): Promise<string> {
		const kind = payload.kind === "image" || payload.kind === "file" ? payload.kind : undefined;
		const name = typeof payload.name === "string" ? payload.name : "";
		const mimeType = typeof payload.mimeType === "string" ? payload.mimeType : "application/octet-stream";
		const data = typeof payload.data === "string" ? payload.data : "";
		if (!kind || !data) throw new RemoteOperationError("invalid_frame", "upload kind and data are required");
		const bytes = Buffer.from(data, "base64");
		if (bytes.byteLength === 0 || bytes.byteLength > REMOTE_MAX_UPLOAD_BYTES) {
			throw new RemoteOperationError("invalid_frame", "upload is empty or too large");
		}
		const path = await this.saveUpload(sessionKey, { kind, name, mimeType, bytes });
		this.dropStale();
		const uploadId = randomUUID();
		this.uploads.set(uploadId, { sessionKey, ref: { kind, path }, at: this.now() });
		return uploadId;
	}

	/** Resolves a prompt's upload ids; each id is used once and only for the session it was uploaded to. */
	take(sessionKey: string, value: unknown): PromptAttachmentRef[] {
		if (value === undefined) return [];
		if (!Array.isArray(value)) throw new RemoteOperationError("invalid_frame", "attachments must be upload ids");
		const refs: PromptAttachmentRef[] = [];
		for (const id of value) {
			const upload = typeof id === "string" ? this.uploads.get(id) : undefined;
			if (!upload || upload.sessionKey !== sessionKey) {
				throw new RemoteOperationError("not_found", "Attachment upload is unknown or expired");
			}
			refs.push(upload.ref);
		}
		for (const id of value) this.uploads.delete(id as string);
		return refs;
	}

	forgetSession(sessionKey: string): void {
		for (const [id, upload] of this.uploads) {
			if (upload.sessionKey === sessionKey) this.uploads.delete(id);
		}
	}

	private dropStale(): void {
		const cutoff = this.now() - UPLOAD_TTL_MS;
		for (const [id, upload] of this.uploads) {
			if (upload.at < cutoff || this.uploads.size >= MAX_PENDING_UPLOADS) this.uploads.delete(id);
		}
	}
}
