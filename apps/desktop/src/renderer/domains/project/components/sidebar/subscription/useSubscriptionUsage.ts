import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { activeSessionCwdAtom, selectedSpaceAtom } from "@shared/store/atoms";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { SUBSCRIPTION_PROVIDERS, type SubscriptionProvider, type SubscriptionUsage } from "@/shared/agent-accounts-ipc";

const STORAGE_KEY = "vetta.subscription-providers.v1";
const REFRESH_MS = 5 * 60_000;

type Reading = Extract<SubscriptionUsage, { status: "ok" }>;
interface Scope {
	cwd: string | null;
	spaceId: string;
	revision: number;
}
interface State {
	refreshId: number;
	scope: Scope;
	result?: SubscriptionUsage;
	history: Reading[];
	loading: boolean;
}

function savedProviders(): SubscriptionProvider[] {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
		return Array.isArray(value) ? SUBSCRIPTION_PROVIDERS.filter((id) => value.includes(id)) : [];
	} catch {
		return [];
	}
}

function nextHistory(history: Reading[], result: SubscriptionUsage): Reading[] {
	if (result.status === "failed" || result.status === "limited") return history;
	if (result.status !== "ok") return [];
	const previous = history[0];
	if (!previous || previous.account !== result.account || previous.plan !== result.plan) return [result];
	return [result, ...history].slice(0, 12);
}

function useProviderUsage(provider: SubscriptionProvider, scope: Scope | null, refreshId: number) {
	const [state, setState] = useState<State>();
	useEffect(() => {
		if (!scope) {
			setState(undefined);
			return;
		}
		let disposed = false;
		let timer: number | undefined;
		const { cwd, spaceId } = scope;
		const load = async () => {
			setState((prev) =>
				prev?.scope === scope
					? { ...prev, refreshId, loading: true }
					: { scope, refreshId, history: [], loading: true },
			);
			await waitForCommittedPaint();
			if (disposed) return;
			let result: SubscriptionUsage;
			try {
				result = await window.vetta.agentAccounts.getSubscriptionUsage(provider, cwd, spaceId);
			} catch {
				result = { status: "failed" };
			}
			if (disposed) return;
			setState((prev) => ({
				scope,
				refreshId,
				result,
				loading: false,
				history: nextHistory(prev?.history ?? [], result),
			}));
			if (result.status === "ok" || result.status === "limited" || result.status === "failed") {
				timer = window.setTimeout(reloadVisible, REFRESH_MS);
			}
		};
		function reloadVisible() {
			if (document.hidden) {
				document.addEventListener("visibilitychange", reloadVisible, { once: true });
				return;
			}
			void load();
		}
		reloadVisible();
		return () => {
			disposed = true;
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", reloadVisible);
		};
	}, [provider, scope, refreshId]);
	if (!scope) return null;
	const current = state?.scope === scope ? state : undefined;
	return {
		provider,
		result: current?.result,
		history: current?.history ?? [],
		loading: current?.refreshId !== refreshId || current.loading,
	};
}

export function useSubscriptionUsage() {
	const cwd = useAtomValue(activeSessionCwdAtom);
	const spaceId = useAtomValue(selectedSpaceAtom);
	const [enabled, setEnabled] = useState(savedProviders);
	const [storageError, setStorageError] = useState(false);
	const [revision, setRevision] = useState(0);
	const [refreshId, setRefreshId] = useState(0);
	const routed = enabled.includes("claude") || enabled.includes("codex");
	useEffect(() => {
		if (routed) return window.vetta.agentAccounts.onChanged(() => setRevision((value) => value + 1));
	}, [routed]);

	function toggle(provider: SubscriptionProvider, checked: boolean) {
		const next = SUBSCRIPTION_PROVIDERS.filter((id) => (id === provider ? checked : enabled.includes(id)));
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
			setStorageError(false);
			setEnabled(next);
		} catch {
			setStorageError(true);
		}
	}

	const project = useMemo(() => ({ cwd, spaceId, revision }), [cwd, spaceId, revision]);
	const local = useMemo(() => ({ cwd: null, spaceId, revision: 0 }), [spaceId]);
	const rows = [
		useProviderUsage("grok", enabled.includes("grok") ? local : null, refreshId),
		useProviderUsage("cursor", enabled.includes("cursor") ? local : null, refreshId),
		useProviderUsage("agy", enabled.includes("agy") ? local : null, refreshId),
		useProviderUsage("codex", enabled.includes("codex") ? project : null, refreshId),
		useProviderUsage("claude", enabled.includes("claude") ? project : null, refreshId),
	].filter((row) => row !== null);

	return { rows, enabled, toggle, refresh: () => setRefreshId((id) => id + 1), storageError, cwd };
}
