import {
	EXTERNAL_INVOCATION_COMPONENT_ID,
	emptyBottomPanelState,
	reduceBottomPanel,
} from "@shared/store/bottom-panel-layout";
import { describe, expect, it } from "vitest";
import { activeExternalAgentIdOfPanel, resolveRecipientPanelTransition } from "./recipient-surface";

function withExternalTab(options: {
	readonly tabId: string;
	readonly agentId: string;
	readonly status: "running" | "finished";
	readonly filled?: boolean;
}) {
	let state = reduceBottomPanel(emptyBottomPanelState(), {
		type: "open-external-invocation",
		tabId: options.tabId,
		newLeafId: `leaf-${options.tabId}`,
		payload: {
			invocationId: options.tabId,
			status: options.status,
			agentId: options.agentId,
			agentLabel: options.agentId,
		},
	});
	if (options.filled !== undefined) {
		state = reduceBottomPanel(state, { type: "set-filled", filled: options.filled });
	}
	return state;
}

describe("resolveRecipientPanelTransition", () => {
	it("stays in conversation view when selecting an agent that has no running terminal (does not show unrelated codex tab)", () => {
		const panelWithFinishedCodex = withExternalTab({
			tabId: "inv-codex",
			agentId: "codex",
			status: "finished",
			filled: false,
		});

		expect(
			resolveRecipientPanelTransition({
				recipient: "agy",
				panel: panelWithFinishedCodex,
				hasHistoryResume: false,
				currentlyFilled: false,
			}),
		).toEqual({ filled: false });
	});

	it("exits full-screen when switching from full-screen codex to agy if agy has no tab yet", () => {
		const filledCodex = withExternalTab({
			tabId: "inv-codex",
			agentId: "codex",
			status: "finished",
			filled: true,
		});

		expect(
			resolveRecipientPanelTransition({
				recipient: "agy",
				panel: filledCodex,
				hasHistoryResume: false,
				currentlyFilled: true,
			}),
		).toEqual({ filled: false });
	});

	it("stays in conversation view when panel is empty instead of showing a dead-end empty full-screen", () => {
		expect(
			resolveRecipientPanelTransition({
				recipient: "agy",
				panel: emptyBottomPanelState(),
				hasHistoryResume: false,
				currentlyFilled: false,
			}),
		).toEqual({ filled: false });
	});

	it("activates and fills the matching running tab when switching to an agent already running in this session", () => {
		let panel = withExternalTab({
			tabId: "inv-codex",
			agentId: "codex",
			status: "finished",
			filled: false,
		});
		panel = reduceBottomPanel(panel, {
			type: "open-external-invocation",
			tabId: "inv-agy",
			newLeafId: "leaf-agy",
			payload: { invocationId: "inv-agy", status: "running", agentId: "agy", agentLabel: "agy" },
		});
		panel = reduceBottomPanel(panel, { type: "activate-tab", tabId: "inv-codex" });

		expect(
			resolveRecipientPanelTransition({
				recipient: "agy",
				panel,
				hasHistoryResume: false,
				currentlyFilled: false,
			}),
		).toEqual({ activateTabId: "inv-agy", filled: true });
	});

	it("keeps conversation view when a history resume capsule is active", () => {
		const runningAgy = withExternalTab({
			tabId: "inv-agy",
			agentId: "agy",
			status: "running",
			filled: false,
		});

		expect(
			resolveRecipientPanelTransition({
				recipient: "agy",
				panel: runningAgy,
				hasHistoryResume: true,
				currentlyFilled: false,
			}),
		).toEqual({ filled: false });
	});

	it("exits full-screen when switching back to penguin", () => {
		const runningAgy = withExternalTab({
			tabId: "inv-agy",
			agentId: "agy",
			status: "running",
			filled: true,
		});

		expect(
			resolveRecipientPanelTransition({
				recipient: "penguin",
				panel: runningAgy,
				hasHistoryResume: false,
				currentlyFilled: true,
			}),
		).toEqual({ filled: false });
	});

	it("reads the active external agent id only when the active tab is an external invocation", () => {
		const codexPanel = withExternalTab({
			tabId: "inv-codex",
			agentId: "codex",
			status: "running",
			filled: true,
		});
		expect(activeExternalAgentIdOfPanel(codexPanel)).toBe("codex");

		const shellPanel = reduceBottomPanel(codexPanel, {
			type: "open-tab",
			tabId: "tab-shell",
			componentId: "terminal",
			newLeafId: "leaf-shell",
		});
		expect(activeExternalAgentIdOfPanel(shellPanel)).toBeNull();
		expect(EXTERNAL_INVOCATION_COMPONENT_ID).toBe("external-invocation");
	});
});
