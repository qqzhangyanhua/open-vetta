import type { RemoteSpace } from "@vetta/remote-control";
import { getAppLogger } from "../logger.js";
import {
	NO_SPACES,
	type RemoteMirrorSpaces,
	type SessionHandle,
	type SpaceCatalog,
} from "./desktop-remote-mirror-types.js";
import { describe } from "./remote-transcript.js";

const log = getAppLogger("remote-mirror");
export const MAIN_SPACE = "main";

/** Never throws: a broken workspace file must not take the project list down with it. */
export async function loadRemoteSpaceCatalog(spaces: RemoteMirrorSpaces | undefined): Promise<SpaceCatalog> {
	if (!spaces) return NO_SPACES;
	try {
		const data = await spaces.read();
		const rows = data.spaces.flatMap((space): RemoteSpace[] =>
			(space.icon.kind === "solar" || space.icon.kind === "emoji") && space.id !== MAIN_SPACE
				? [{ id: space.id, name: space.name, icon: { kind: space.icon.kind, value: space.icon.value } }]
				: [],
		);
		return rows.length === 0
			? NO_SPACES
			: { spaces: rows, projects: data.projects, conversations: data.conversations };
	} catch (error) {
		log.debug("remote mirror could not read workspaces", { error: describe(error) });
		return NO_SPACES;
	}
}

/** The custom workspace a membership names, or undefined for main and for ids that no longer exist. */
export function resolveRemoteSpaceId(catalog: SpaceCatalog, membership: string | undefined): string | undefined {
	return membership !== undefined && catalog.spaces.some((space) => space.id === membership) ? membership : undefined;
}

/** A conversation's own membership, or its project's. */
export function resolveSessionSpaceId(
	catalog: SpaceCatalog,
	handle: SessionHandle,
	conversationCwd: string,
): string | undefined {
	const membership =
		handle.projectCwd === conversationCwd ? catalog.conversations[handle.path] : catalog.projects[handle.projectCwd];
	return resolveRemoteSpaceId(catalog, membership);
}

/** Files a phone-created conversation under the workspace the phone chose; unknown ids and main are ignored. */
export async function assignRemoteConversationToSpace(
	spaces: RemoteMirrorSpaces | undefined,
	sessionPath: string,
	spaceId: string | undefined,
): Promise<void> {
	if (!spaceId || spaceId === MAIN_SPACE || !spaces) return;
	const catalog = await loadRemoteSpaceCatalog(spaces);
	if (!resolveRemoteSpaceId(catalog, spaceId)) return;
	try {
		await spaces.assignConversation(sessionPath, spaceId);
	} catch (error) {
		log.warn("remote mirror could not file a new conversation under its workspace", { error: describe(error) });
	}
}
