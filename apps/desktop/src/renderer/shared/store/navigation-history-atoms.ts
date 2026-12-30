import { atom } from "jotai";

export type NavigationHistoryEntry =
	| { readonly kind: "session"; readonly sessionPath: string; readonly cwd: string }
	| { readonly kind: "route"; readonly href: string };

export interface NavigationHistoryState {
	readonly entries: readonly NavigationHistoryEntry[];
	readonly index: number;
}

export const MAX_NAVIGATION_HISTORY_ENTRIES = 50;

export const INITIAL_NAVIGATION_HISTORY: NavigationHistoryState = {
	entries: [],
	index: -1,
};

export function isSameNavigationEntry(
	left: NavigationHistoryEntry | null | undefined,
	right: NavigationHistoryEntry | null | undefined,
): boolean {
	if (!left || !right || left.kind !== right.kind) return false;
	if (left.kind === "session" && right.kind === "session") {
		return left.sessionPath === right.sessionPath;
	}
	if (left.kind === "route" && right.kind === "route") {
		return left.href === right.href;
	}
	return false;
}

/**
 * 推入一条新的会话或页面访问记录：
 * - 与当前指针条目相同时不重复写入；
 * - 指针不在末尾时截断其后的前进栈；
 * - 超出上限时丢弃最早的历史记录。
 */
export function pushNavigationHistory(
	state: NavigationHistoryState,
	entry: NavigationHistoryEntry,
): NavigationHistoryState {
	const current = state.index >= 0 ? state.entries[state.index] : undefined;
	if (isSameNavigationEntry(current, entry)) return state;

	const prefix = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
	const combined = [...prefix, entry];
	const trimmed =
		combined.length > MAX_NAVIGATION_HISTORY_ENTRIES
			? combined.slice(combined.length - MAX_NAVIGATION_HISTORY_ENTRIES)
			: combined;

	return {
		entries: trimmed,
		index: trimmed.length - 1,
	};
}

export function canStepNavigationHistory(state: NavigationHistoryState, delta: -1 | 1): boolean {
	const nextIndex = state.index + delta;
	return nextIndex >= 0 && nextIndex < state.entries.length;
}

export function stepNavigationHistory(
	state: NavigationHistoryState,
	delta: -1 | 1,
): { readonly state: NavigationHistoryState; readonly target: NavigationHistoryEntry | null } {
	const nextIndex = state.index + delta;
	if (nextIndex < 0 || nextIndex >= state.entries.length) {
		return { state, target: null };
	}
	const target = state.entries[nextIndex] ?? null;
	if (!target) return { state, target: null };
	return {
		state: { entries: state.entries, index: nextIndex },
		target,
	};
}

export const navigationHistoryAtom = atom<NavigationHistoryState>(INITIAL_NAVIGATION_HISTORY);

export const canGoBackNavigationAtom = atom((get) => canStepNavigationHistory(get(navigationHistoryAtom), -1));

export const canGoForwardNavigationAtom = atom((get) => canStepNavigationHistory(get(navigationHistoryAtom), 1));

/** 正在通过后退/前进按钮回放的目标：到达时消化本次访问，避免又把它当成新跳转压栈。 */
const suppressedNavigationReplayAtom = atom<NavigationHistoryEntry | null>(null);

export const recordNavigationHistoryVisitAtom = atom(null, (get, set, entry: NavigationHistoryEntry) => {
	const suppressed = get(suppressedNavigationReplayAtom);
	if (suppressed && isSameNavigationEntry(suppressed, entry)) {
		set(suppressedNavigationReplayAtom, null);
		return;
	}
	if (suppressed) {
		set(suppressedNavigationReplayAtom, null);
	}
	const current = get(navigationHistoryAtom);
	const next = pushNavigationHistory(current, entry);
	if (next !== current) set(navigationHistoryAtom, next);
});

export const stepNavigationHistoryAtom = atom(null, (get, set, delta: -1 | 1): NavigationHistoryEntry | null => {
	const current = get(navigationHistoryAtom);
	const { state, target } = stepNavigationHistory(current, delta);
	if (!target) return null;
	set(navigationHistoryAtom, state);
	set(suppressedNavigationReplayAtom, target);
	return target;
});
