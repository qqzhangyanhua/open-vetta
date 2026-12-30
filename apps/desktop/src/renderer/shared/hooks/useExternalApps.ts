import type { DetectedExternalApp, ExternalAppId, ExternalAppKind } from "@preload/api-types/external-apps";
import { showToast } from "@shared/store/toast-atoms";
import { useCallback, useEffect, useState } from "react";

const CLIENT_CACHE_TTL_MS = 60_000;

let cachedSnapshot: {
	readonly apps: readonly DetectedExternalApp[];
	readonly expiresAt: number;
} | null = null;
let inFlightList: Promise<readonly DetectedExternalApp[]> | null = null;

function getExternalAppsApi() {
	const vetta = window.vetta as Partial<typeof window.vetta> | undefined;
	return vetta?.externalApps;
}

export function externalAppIconClass(kind: ExternalAppKind): string {
	return kind === "terminal" ? "icon-[solar--programming-linear]" : "icon-[solar--code-square-linear]";
}

export function resetExternalAppsClientCacheForTests(): void {
	cachedSnapshot = null;
	inFlightList = null;
}

async function loadExternalApps(): Promise<readonly DetectedExternalApp[]> {
	const api = getExternalAppsApi();
	if (!api) return [];
	const now = Date.now();
	if (cachedSnapshot && now < cachedSnapshot.expiresAt) {
		return cachedSnapshot.apps;
	}
	if (inFlightList) return inFlightList;
	const pending = api
		.list()
		.then((apps) => {
			cachedSnapshot = { apps, expiresAt: Date.now() + CLIENT_CACHE_TTL_MS };
			return apps;
		})
		.catch(() => [] as readonly DetectedExternalApp[])
		.finally(() => {
			if (inFlightList === pending) inFlightList = null;
		});
	inFlightList = pending;
	return pending;
}

export function useExternalApps(): {
	readonly apps: readonly DetectedExternalApp[];
	readonly openInApp: (appId: ExternalAppId, targetPath: string, errorTitle: string) => Promise<void>;
} {
	const [apps, setApps] = useState<readonly DetectedExternalApp[]>(() => cachedSnapshot?.apps ?? []);

	useEffect(() => {
		let cancelled = false;
		void loadExternalApps().then((list) => {
			if (!cancelled) setApps(list);
		});
		return () => {
			cancelled = true;
		};
	}, []);

	const openInApp = useCallback(async (appId: ExternalAppId, targetPath: string, errorTitle: string) => {
		const api = getExternalAppsApi();
		if (!api) return;
		try {
			const result = await api.open({ appId, targetPath });
			if (!result.ok) {
				showToast({
					variant: "error",
					title: errorTitle,
					message: result.error ?? errorTitle,
				});
			}
		} catch (err) {
			showToast({
				variant: "error",
				title: errorTitle,
				message: err instanceof Error ? err.message : String(err),
			});
		}
	}, []);

	return { apps, openInApp };
}
