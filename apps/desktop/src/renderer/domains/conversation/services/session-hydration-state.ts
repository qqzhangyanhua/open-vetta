import {
	contextUsageAtom,
	lastTurnUsageAtom,
	modelSupportsImagesAtom,
	selectedModelAtom,
	sessionExecutionModeAtom,
} from "@shared/store/chat-atoms";
import { activeToolNamesAtom, currentScenarioAtom } from "@shared/store/plugin-atoms";
import type { CachedSessionHydrationState } from "@shared/store/session-switch-cache";
import { atom, getDefaultStore } from "jotai";

export type SessionHydrationState = CachedSessionHydrationState;

type JotaiStore = ReturnType<typeof getDefaultStore>;

/** Commit one Runtime snapshot as one Jotai transaction. */
export const applySessionHydrationStateAtom = atom(null, (_get, set, state: SessionHydrationState) => {
	set(contextUsageAtom, state.contextUsage);
	set(modelSupportsImagesAtom, state.modelSupportsImages);
	set(sessionExecutionModeAtom, state.executionMode);
	set(activeToolNamesAtom, new Set(state.activeToolNames));
	set(currentScenarioAtom, state.scenario);
	set(lastTurnUsageAtom, state.lastTurnUsage);
	if (state.selectedModel !== undefined) set(selectedModelAtom, state.selectedModel);
});

/** Capture the active session's hydrated UI state so switching back can render without toolbar flicker. */
export function captureSessionHydrationState(store: JotaiStore = getDefaultStore()): SessionHydrationState | undefined {
	const scenario = store.get(currentScenarioAtom);
	const activeToolNames = store.get(activeToolNamesAtom);
	const contextUsage = store.get(contextUsageAtom);
	if (scenario === null || activeToolNames === null || contextUsage === null) return undefined;
	const selectedModel = store.get(selectedModelAtom);
	return {
		activeToolNames: [...activeToolNames],
		contextUsage,
		executionMode: store.get(sessionExecutionModeAtom),
		lastTurnUsage: store.get(lastTurnUsageAtom),
		modelSupportsImages: store.get(modelSupportsImagesAtom),
		scenario,
		...(selectedModel ? { selectedModel } : {}),
	};
}
