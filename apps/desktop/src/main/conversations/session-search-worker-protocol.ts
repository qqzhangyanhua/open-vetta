import type { RuntimeConversationSessionRoot } from "@vetta/runtime-node/conversation";
import type { DesktopSessionSearchRequest } from "../../shared/session-search.js";
import type { DesktopExternalSessionRoot } from "../external-sessions/resolve-grok-sessions-list-directory.js";
import type { SessionSearchSource } from "./session-search-service.js";

export type SessionSearchWorkerRequest =
	| {
			type: "start";
			requestId: string;
			request: DesktopSessionSearchRequest;
			sources: SessionSearchSource[];
			roots: RuntimeConversationSessionRoot[];
			externalRoots?: readonly DesktopExternalSessionRoot[];
	  }
	| { type: "cancel"; requestId: string }
	| { type: "invalidate" };
