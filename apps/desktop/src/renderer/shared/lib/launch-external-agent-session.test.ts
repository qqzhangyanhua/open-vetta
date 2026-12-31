// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	activeSessionAtom,
	bottomPanelStateAtomFamily,
	collectBottomPanelTabs,
	defaultConversationCwdAtom,
	openSessionFnRef,
	sessionExternalAgentsAtom,
	sessionsMapAtom,
	toastsAtom,
} from "@shared/store/atoms";
import { clearExternalRecipients, externalRecipientFor } from "@shared/store/external-recipient";
import { spacesAtom } from "@shared/store/spaces";
import { createStore, getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ExternalAgentSessionStarter, launchExternalAgentInNewSession } from "./launch-external-agent-session";

beforeEach(async () => {
	clearExternalRecipients();
	openSessionFnRef.current = null;
	getDefaultStore().set(toastsAtom, []);
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => {
	openSessionFnRef.current = null;
	clearExternalRecipients();
	getDefaultStore().set(toastsAtom, []);
});

describe("launchExternalAgentInNewSession", () => {
	it("creates an independent session in the normalized conversation bucket, preserves space, records agent icon, and opens fullscreen terminal", async () => {
		const store = createStore();
		store.set(defaultConversationCwdAtom, "/conversations");
		store.set(spacesAtom, {
			selected: "work",
			spaces: [
				{ id: "main", name: "Main", icon: { kind: "solar", value: "home" } },
				{ id: "work", name: "Work", icon: { kind: "solar", value: "folder" } },
			],
			projects: {},
			conversations: {},
			locations: {},
		});

		const openCalls: Array<{ cwd: string; space?: string; navigateBeforeCreate?: boolean }> = [];
		openSessionFnRef.current = async (cwd, _path, _mode, options) => {
			openCalls.push({
				cwd,
				space: options?.newConversationSpace,
				navigateBeforeCreate: options?.navigateBeforeCreate,
			});
			store.set(activeSessionAtom, {
				runtimeId: "rt-codex",
				cwd: "/conversations/uuid-codex",
				sessionPath: "/conversations/sessions/codex.jsonl",
			});
			await options?.onPromptReady?.("rt-codex");
		};
		const startedRequests: Array<Parameters<ExternalAgentSessionStarter["start"]>[0]> = [];
		const start: ExternalAgentSessionStarter["start"] = async (request) => {
			startedRequests.push(request);
			return { invocationId: "inv-codex-1" };
		};

		const ok = await launchExternalAgentInNewSession({
			sourceCwd: "/conversations/uuid-agy",
			agentId: "codex",
			agentLabel: "codex",
			prompt: "who are you",
			client: { start },
			store,
		});

		expect(ok).toBe(true);
		expect(openCalls).toEqual([{ cwd: "/conversations", space: "work", navigateBeforeCreate: true }]);
		expect(startedRequests).toEqual([
			expect.objectContaining({
				sessionId: "rt-codex",
				cwd: "/conversations/uuid-codex",
				prompt: "who are you",
				agentId: "codex",
				newSession: true,
				externalSessionId: null,
			}),
		]);
		expect(externalRecipientFor("/conversations/sessions/codex.jsonl")).toBe("codex");
		expect(store.get(sessionExternalAgentsAtom)?.get("rt-codex")).toEqual({
			agentId: "codex",
			externalSessionId: null,
		});
		const created = store
			.get(sessionsMapAtom)
			.get("/conversations")
			?.find((item) => item.id === "rt-codex");
		expect(created?.firstMessage).toBe("who are you");
		const panel = store.get(bottomPanelStateAtomFamily("/conversations/sessions/codex.jsonl"));
		expect(panel.filled).toBe(true);
		expect(collectBottomPanelTabs(panel.root)).toEqual([
			expect.objectContaining({
				tabId: "inv-codex-1",
				payload: expect.objectContaining({ agentId: "codex", sessionId: "rt-codex", status: "running" }),
			}),
		]);
	});

	it("restores the user prompt, shows an error toast, and allows retry when starting the external CLI fails", async () => {
		const store = createStore();
		const restored: string[] = [];
		openSessionFnRef.current = async (cwd, _path, _mode, options) => {
			store.set(activeSessionAtom, {
				runtimeId: "rt-retry",
				cwd,
				sessionPath: "/repo/sessions/retry.jsonl",
			});
			await options?.onPromptReady?.("rt-retry");
		};
		let attempts = 0;
		const start: ExternalAgentSessionStarter["start"] = async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("spawn failed");
			return { invocationId: "inv-ok" };
		};

		const first = await launchExternalAgentInNewSession({
			sourceCwd: "/repo",
			agentId: "codex",
			agentLabel: "codex",
			prompt: "fix tests",
			onRestorePrompt: (value) => restored.push(value),
			client: { start },
			store,
		});

		expect(first).toBe(false);
		expect(restored).toEqual(["fix tests"]);
		expect(getDefaultStore().get(toastsAtom)).toContainEqual(expect.objectContaining({ variant: "error" }));

		const second = await launchExternalAgentInNewSession({
			sourceCwd: "/repo",
			agentId: "codex",
			agentLabel: "codex",
			prompt: "fix tests",
			onRestorePrompt: (value) => restored.push(value),
			client: { start },
			store,
		});
		expect(second).toBe(true);
	});

	it("refuses remote SSH directories without creating a session and restores the prompt", async () => {
		const store = createStore();
		const openedCwds: string[] = [];
		const startedRequests: Array<Parameters<ExternalAgentSessionStarter["start"]>[0]> = [];
		const restored: string[] = [];
		openSessionFnRef.current = async (cwd) => {
			openedCwds.push(cwd);
		};

		const ok = await launchExternalAgentInNewSession({
			sourceCwd: "ssh://host-1/home/dev/app",
			agentId: "codex",
			agentLabel: "codex",
			prompt: "check logs",
			onRestorePrompt: (value) => restored.push(value),
			client: {
				start: async (request) => {
					startedRequests.push(request);
					return { invocationId: "inv-unused" };
				},
			},
			store,
		});

		expect(ok).toBe(false);
		expect(openedCwds).toEqual([]);
		expect(startedRequests).toEqual([]);
		expect(restored).toEqual(["check logs"]);
	});

	it("forwards isolated mode and explains when a working copy cannot be created", async () => {
		const store = createStore();
		const startedRequests: Array<Parameters<ExternalAgentSessionStarter["start"]>[0]> = [];
		const restored: string[] = [];
		openSessionFnRef.current = async (cwd, _path, _mode, options) => {
			store.set(activeSessionAtom, {
				runtimeId: "rt-iso",
				cwd,
				sessionPath: "/repo/sessions/iso.jsonl",
			});
			await options?.onPromptReady?.("rt-iso");
		};

		const ok = await launchExternalAgentInNewSession({
			sourceCwd: "/repo",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			prompt: "try refactor",
			isolated: true,
			onRestorePrompt: (value) => restored.push(value),
			client: {
				start: async (request) => {
					startedRequests.push(request);
					throw new Error(
						"Error invoking remote method 'external-invocation:start': Error: external-working-copy-unavailable:unborn-repository",
					);
				},
			},
			store,
		});

		expect(ok).toBe(false);
		expect(startedRequests[0]).toMatchObject({ isolated: true, agentId: "claude-code" });
		expect(restored).toEqual(["try refactor"]);
		expect(
			getDefaultStore()
				.get(toastsAtom)
				.map((toast) => [toast.variant, toast.message]),
		).toEqual([["error", "仓库还没有任何提交，开不了独立工作副本"]]);
	});
});
