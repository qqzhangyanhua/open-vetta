// @vitest-environment jsdom

import type { DesktopApi } from "@preload/api";
import { confirmDialogAtom, openSessionFnRef, selectedModelAtom } from "@shared/store/atoms";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionViewerContinueFrom } from "./useSessionViewerContinueFrom.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: { path?: string; name?: string }) =>
			options?.name ? `${key}:${options.name}` : options?.path ? `${key}:${options.path}` : key,
	}),
}));

const SESSION_PATH = "/tmp/grok/sessions/demo/a/summary.json";
const EXISTING_IMPORT = {
	sessionId: "already-1",
	sessionPath: "/tmp/vetta/already.conversation.jsonl",
	cwd: "/workspace",
	importedAt: 1,
};

type SessionApi = DesktopApi["session"];
type ContinueRequest = Parameters<SessionApi["continueFromExternal"]>[0];
type ExistingImport = NonNullable<Awaited<ReturnType<SessionApi["findExternalImports"]>>>;

interface HostOptions {
	readonly existingImport?: ExistingImport;
	/** The directory recorded in the external session no longer exists on disk. */
	readonly missingCwd?: string;
	/** Folders the user picks, in order; an exhausted list behaves like a dismissed picker. */
	readonly folderChoices?: readonly string[];
	readonly failure?: Error;
	readonly briefing?: Promise<void>;
}

afterEach(() => {
	openSessionFnRef.current = null;
});

describe("useSessionViewerContinueFrom", () => {
	it("asks for a quota confirmation before calling the model and creating a session", async () => {
		const { store, result, host } = renderContinueFrom();

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.quotaTitle"));

		const confirmation = store.get(confirmDialogAtom);
		expect(host.requests).toEqual([]);
		expect(confirmation).toMatchObject({
			title: "sessionViewer.continueFrom.quotaTitle",
			message: "sessionViewer.continueFrom.quotaMessage",
			confirmLabel: "sessionViewer.continueFrom.quotaConfirm",
		});

		expect(result.current.continuing).toBe(false);
		act(() => confirmation?.onConfirm(false));
		await waitFor(() =>
			expect(host.opened).toEqual([{ cwd: "/workspace", sessionPath: "/tmp/vetta/continued-1.conversation.jsonl" }]),
		);
		expect(host.requests).toEqual([{ sessionPath: SESSION_PATH, modelKey: "grok/grok-4.6" }]);
	});

	it("keeps continuing true while the briefing is generated", async () => {
		let finishBriefing: () => void = () => undefined;
		const briefing = new Promise<void>((resolve) => {
			finishBriefing = resolve;
		});
		const { store, result, host } = renderContinueFrom({ briefing });

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.quotaTitle"));
		act(() => store.get(confirmDialogAtom)?.onConfirm(false));
		await waitFor(() => expect(result.current.continuing).toBe(true));
		await waitFor(() => expect(host.requests).toEqual([{ sessionPath: SESSION_PATH, modelKey: "grok/grok-4.6" }]));
		expect(result.current.continuing).toBe(true);
		expect(host.opened).toEqual([]);

		await act(async () => finishBriefing());
		await waitFor(() => expect(result.current.continuing).toBe(false));
		expect(host.opened).toEqual([{ cwd: "/workspace", sessionPath: "/tmp/vetta/continued-1.conversation.jsonl" }]);
	});

	it("omits modelKey when the viewer has no selected model", async () => {
		const { store, result, host } = renderContinueFrom({}, null);

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.quotaTitle"));
		act(() => store.get(confirmDialogAtom)?.onConfirm(false));
		await waitFor(() =>
			expect(host.opened).toEqual([{ cwd: "/workspace", sessionPath: "/tmp/vetta/continued-1.conversation.jsonl" }]),
		);
		expect(host.requests).toStrictEqual([{ sessionPath: SESSION_PATH }]);
	});

	it("does not start continue-from when the quota warning is cancelled", async () => {
		const { store, result, host } = renderContinueFrom();

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.quotaTitle"));
		await act(async () => store.get(confirmDialogAtom)?.onCancel?.());

		expect(host.requests).toEqual([]);
		expect(host.opened).toEqual([]);
	});

	it("asks the user to pick a folder when the trusted cwd is missing, then retries", async () => {
		const { store, result, host } = renderContinueFrom({
			missingCwd: "/missing/trusted",
			folderChoices: ["/reselected"],
		});

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.quotaTitle"));
		act(() => store.get(confirmDialogAtom)?.onConfirm(false));
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.cwdMissingTitle"));
		expect(store.get(confirmDialogAtom)?.message).toBe("sessionViewer.continueFrom.cwdMissingMessage:/missing/trusted");
		expect(host.requests).toEqual([{ sessionPath: SESSION_PATH, modelKey: "grok/grok-4.6" }]);
		expect(host.folderChoices).toEqual(["/reselected"]);

		act(() => store.get(confirmDialogAtom)?.onConfirm(false));
		await waitFor(() =>
			expect(host.opened).toEqual([{ cwd: "/reselected", sessionPath: "/tmp/vetta/continued-1.conversation.jsonl" }]),
		);
		expect(host.requests).toEqual([
			{ sessionPath: SESSION_PATH, modelKey: "grok/grok-4.6" },
			{ sessionPath: SESSION_PATH, cwdOverride: "/reselected", modelKey: "grok/grok-4.6" },
		]);
		expect(host.folderChoices).toEqual([]);
	});

	it("surfaces a missing default model instead of opening a session", async () => {
		const { store, result, host } = renderContinueFrom({
			failure: new Error("EXTERNAL_SESSION_CONTINUE_NO_DEFAULT_MODEL"),
		});

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.quotaTitle"));
		act(() => store.get(confirmDialogAtom)?.onConfirm(false));

		await waitFor(() => expect(result.current.error).toBe("sessionViewer.continueFrom.error.noDefaultModel"));
		expect(host.opened).toEqual([]);
	});

	it("asks whether to open the existing import or create another session", async () => {
		const { store, result, host } = renderContinueFrom({
			existingImport: { ...EXISTING_IMPORT, name: "Fix the login bug" },
		});

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.duplicateTitle"));
		expect(host.requests).toEqual([]);

		const confirmation = store.get(confirmDialogAtom);
		expect(confirmation).toMatchObject({
			message: "sessionViewer.continueFrom.duplicateMessageNamed:Fix the login bug",
			confirmLabel: "sessionViewer.continueFrom.duplicateOpenExisting",
			secondaryLabel: "sessionViewer.continueFrom.duplicateCreateNew",
			cancelLabel: "sessionViewer.continueFrom.duplicateCancel",
		});

		act(() => confirmation?.onConfirm(false));
		await waitFor(() =>
			expect(host.opened).toEqual([{ cwd: "/workspace", sessionPath: "/tmp/vetta/already.conversation.jsonl" }]),
		);
		expect(host.requests).toEqual([]);
	});

	it("creates another session after the user chooses to continue anyway", async () => {
		const { store, result, host } = renderContinueFrom({ existingImport: EXISTING_IMPORT });

		act(() => result.current.onContinue());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.onSecondary).toBeTypeOf("function"));
		act(() => store.get(confirmDialogAtom)?.onSecondary?.());
		await waitFor(() => expect(store.get(confirmDialogAtom)?.title).toBe("sessionViewer.continueFrom.quotaTitle"));
		act(() => store.get(confirmDialogAtom)?.onConfirm(false));

		await waitFor(() =>
			expect(host.opened).toEqual([{ cwd: "/workspace", sessionPath: "/tmp/vetta/continued-1.conversation.jsonl" }]),
		);
		expect(host.requests).toEqual([{ sessionPath: SESSION_PATH, forceCreate: true, modelKey: "grok/grok-4.6" }]);
	});
});

function installHost(options: HostOptions) {
	const requests: ContinueRequest[] = [];
	const opened: Array<{ cwd: string; sessionPath: string | undefined }> = [];
	const folderChoices = [...(options.folderChoices ?? [])];
	let createdCount = 0;
	const findExternalImports: SessionApi["findExternalImports"] = async ({ sessionPath }) =>
		sessionPath === SESSION_PATH ? options.existingImport : undefined;
	const continueFromExternal: SessionApi["continueFromExternal"] = async (request) => {
		requests.push(request);
		await options.briefing;
		if (options.failure) throw options.failure;
		if (options.existingImport && !request.forceCreate) {
			return { kind: "already_imported", existing: options.existingImport };
		}
		if (options.missingCwd && !request.cwdOverride) {
			return { kind: "cwd_missing", suggestedCwd: options.missingCwd };
		}
		createdCount += 1;
		return {
			kind: "created",
			sessionId: `continued-${createdCount}`,
			sessionPath: `/tmp/vetta/continued-${createdCount}.conversation.jsonl`,
			cwd: request.cwdOverride ?? "/workspace",
			usedCache: false,
			importedFrom: { tool: "grok", path: request.sessionPath, importedAt: 1 },
		};
	};
	openSessionFnRef.current = async (cwd, sessionPath) => {
		opened.push({ cwd, sessionPath });
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			session: { continueFromExternal, findExternalImports },
			dialog: { selectFolder: async () => folderChoices.shift() ?? null },
		},
	});
	return { requests, opened, folderChoices };
}

function renderContinueFrom(options: HostOptions = {}, modelKey: string | null = "grok/grok-4.6") {
	const store = createStore();
	store.set(selectedModelAtom, modelKey);
	const host = installHost(options);
	const { result } = renderHook(() => useSessionViewerContinueFrom({ sessionPath: SESSION_PATH, enabled: true }), {
		wrapper: ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>,
	});
	return { store, result, host };
}
