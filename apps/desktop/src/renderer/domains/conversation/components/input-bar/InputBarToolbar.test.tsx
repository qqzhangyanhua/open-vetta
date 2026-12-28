// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	SessionExternalInvocationView,
	type SessionExternalInvocationModel,
} from "../external-invocation/SessionExternalInvocationView";
import {
	InputBarAttachmentActions,
	InputBarSendAction,
	InputBarSpeechAction,
} from "./InputBarToolbar";
import { InputBarLeadingActions, InputBarToolbar, InputBarTrailingActions } from "./InputBarToolbarActions";
import { useInputBarHasActiveChips } from "./toolbar-chips-context";
import type { InputBarModel } from "./types";

vi.mock("./InputBarToolbarButton", () => ({
	InputBarToolbarButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
		<button type="button" onClick={onClick}>
			{title}
		</button>
	),
}));
vi.mock("../SendButton", () => ({
	SendButton: ({ onSend, canSend }: { onSend: () => void; canSend: boolean }) => (
		<button type="button" disabled={!canSend} onClick={onSend}>
			Send
		</button>
	),
}));
vi.mock("../ExecutionModeSelector", () => ({
	ExecutionModeSelector: () => <div data-testid="execution-mode" />,
}));
vi.mock("./ActiveActionCapsules", () => ({
	ActiveActionCapsules: ({ items }: { items: readonly { id: string }[] }) => (
		<div data-testid="active-capsules">{items.map((item) => item.id).join(",")}</div>
	),
}));

afterEach(cleanup);

function toolbarModel(overrides: Partial<Record<keyof InputBarModel, unknown>> = {}): InputBarModel {
	return {
		commands: undefined,
		sendingExternally: false,
		hasSession: true,
		labels: {
			toolbar: { skills: "Skills", addImage: "Add image", attachFile: "Attach file", queue: "Queue" },
			capsule: { removeDefault: "Remove", activeGroup: (count: number) => `${count}` },
		},
		leadingTools: [],
		activeActions: [],
		trailingTools: [],
		speechInput: null,
		canSend: true,
		sendBehavior: "queueable",
		isEmpty: true,
		isStreaming: false,
		actions: {
			handleAbort: () => undefined,
			handleSend: () => undefined,
			handleSelectFiles: () => undefined,
			handleSelectImages: () => undefined,
		},
		...overrides,
	} as unknown as InputBarModel;
}

function invocationModel(recipientId: "penguin" | "grok"): SessionExternalInvocationModel {
	const label = recipientId === "penguin" ? "penguin" : "Grok";
	return {
		agents: [
			{ id: "penguin", label: "penguin" },
			{ id: "grok", label: "Grok" },
		],
		recipientId,
		onRecipientChange: () => undefined,
		placeholder: "",
		permissionNote: "由 Grok 自己的权限设置决定",
		sendLabel: `发给 ${label}`,
		prompt: "hi",
		onPromptChange: () => undefined,
		showPrompt: false,
		switcherOnly: false,
		hideComposer: false,
		onSend: () => undefined,
		cards: [],
		images: [],
		onRemoveImage: () => undefined,
		imageRejectedLabel: "",
		remoteNote: null,
		sendBlocked: false,
		newSession: false,
		canStartNewSession: false,
		onNewSession: () => undefined,
		onCancel: () => undefined,
		historyResume: null,
		onDismissResume: () => undefined,
	};
}

function part(name: "toolbar-leading" | "toolbar-trailing"): HTMLElement {
	const element = document.querySelector(`[data-message-input-part="${name}"]`);
	if (!(element instanceof HTMLElement)) throw new Error(`missing ${name}`);
	return element;
}

describe("InputBar toolbar abilities", () => {
	it("keeps image and file attachment actions independently callable", () => {
		const onSelectImages = vi.fn();
		const onSelectFiles = vi.fn();
		render(
			<InputBarAttachmentActions
				disabled={false}
				visible
				addImageTitle="Add image"
				attachFileTitle="Attach file"
				onSelectImages={onSelectImages}
				onSelectFiles={onSelectFiles}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Add image" }));
		fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
		expect(onSelectImages).toHaveBeenCalledOnce();
		expect(onSelectFiles).toHaveBeenCalledOnce();
	});

	it("renders speech input only when that ability is available", () => {
		const onToggle = vi.fn();
		const input = {
			visible: false,
			active: false,
			disabled: false,
			title: "Dictate",
			statusText: null,
			onToggle,
		};
		const view = render(<InputBarSpeechAction input={input} />);
		expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();

		view.rerender(<InputBarSpeechAction input={{ ...input, visible: true }} />);
		fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
		expect(onToggle).toHaveBeenCalledOnce();
	});

	it("preserves queue and normal send actions as separate states", () => {
		const onSend = vi.fn();
		const view = render(
			<InputBarSendAction
				canSend
				isEmpty={false}
				isStreaming
				queueTitle="Queue"
				onAbort={vi.fn()}
				onSend={onSend}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Queue" }));
		expect(onSend).toHaveBeenCalledOnce();

		view.rerender(
			<InputBarSendAction
				canSend
				isEmpty
				isStreaming={false}
				queueTitle="Queue"
				onAbort={vi.fn()}
				onSend={onSend}
			/>,
		);
		expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
	});

	it("keeps the send slot out of an inline line box so swapping to queue does not change the toolbar height", () => {
		const view = render(
			<InputBarSendAction canSend isEmpty isStreaming queueTitle="Queue" onAbort={vi.fn()} onSend={vi.fn()} />,
		);
		// 块级外壳会给 inline-flex 的 SendButton 留出行盒下沿空隙，比 32px 的队列按钮高几像素。
		expect((view.container.firstElementChild as HTMLElement).classList.contains("flex")).toBe(true);
	});
});

describe("input bar recipient placement", () => {
	beforeEach(async () => {
		initI18n();
		await i18n.changeLanguage("zh");
	});

	it("puts 发给 beside the permission controls and keeps an external send button on the right", () => {
		const view = render(
			<InputBarToolbar model={toolbarModel()}>
				<SessionExternalInvocationView model={invocationModel("penguin")} penguinTools={null} />
				<span>Grok 4.6</span>
			</InputBarToolbar>,
		);

		const switcher = screen.getByRole("button", { name: "发给" });
		expect(part("toolbar-leading").contains(switcher)).toBe(true);
		expect(part("toolbar-trailing").contains(switcher)).toBe(false);
		expect(part("toolbar-trailing").contains(screen.getByText("Grok 4.6"))).toBe(true);

		view.rerender(
			<InputBarToolbar model={toolbarModel()}>
				<SessionExternalInvocationView model={invocationModel("grok")} penguinTools={null} />
				<span>Grok 4.6</span>
			</InputBarToolbar>,
		);

		expect(part("toolbar-leading").contains(screen.getByRole("button", { name: "发给" }))).toBe(true);
		expect(screen.queryByRole("button", { name: "发给 Grok" })).toBeNull();
		expect(part("toolbar-trailing").contains(screen.getByRole("button", { name: "Send" }))).toBe(true);
	});

	it("sends to an external recipient with the same round button, and hides it while the terminal continues the chat", () => {
		const onEditorSend = vi.fn();
		const onHandleSend = vi.fn();
		const ready = toolbarModel({
			sendingExternally: true,
			canSendExternally: true,
			externalInvocation: { hideComposer: false, onEditorSend },
			actions: {
				handleAbort: () => undefined,
				handleSend: onHandleSend,
				handleSelectFiles: () => undefined,
				handleSelectImages: () => undefined,
			},
		});
		const view = render(<InputBarTrailingActions model={ready} />);
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(onEditorSend).toHaveBeenCalledOnce();
		expect(onHandleSend).not.toHaveBeenCalled();

		view.rerender(
			<InputBarTrailingActions
				model={toolbarModel({
					sendingExternally: true,
					canSendExternally: false,
					externalInvocation: { hideComposer: false, onEditorSend },
				})}
			/>,
		);
		expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);

		view.rerender(
			<InputBarTrailingActions
				model={toolbarModel({
					sendingExternally: true,
					canSendExternally: true,
					externalInvocation: { hideComposer: true, onEditorSend },
				})}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
	});
});

describe("InputBar leading toolbar divider", () => {
	const EXECUTION_MODE_TOOL = [{ kind: "execution-mode", model: {} }] as unknown as InputBarModel["leadingTools"];

	/** 只填 InputBarLeadingActions 真正读到的字段，其余由类型断言补齐。 */
	function leadingModel({
		slashOpen = false,
		executionModeInModelMenu,
		leadingTools = [],
		activeActions = [],
	}: {
		readonly slashOpen?: boolean;
		readonly executionModeInModelMenu?: boolean;
		readonly leadingTools?: InputBarModel["leadingTools"];
		readonly activeActions?: InputBarModel["activeActions"];
	} = {}): InputBarModel {
		return {
			hasSession: true,
			commands: { slashOpen, onOpen: vi.fn() },
			activeActions,
			leadingTools,
			executionModeInModelMenu,
			labels: {
				toolbar: { skills: "Skills", addImage: "Add image", attachFile: "Attach file", queue: "Queue" },
				capsule: { removeDefault: "Remove", activeGroup: (count: number) => `${count} active` },
			},
			actions: { handleSelectFiles: vi.fn(), handleSelectImages: vi.fn() },
		} as unknown as InputBarModel;
	}

	it("draws no divider when the command panel is closed and the sandbox picker moved into the model menu", () => {
		const { container } = render(
			<InputBarLeadingActions model={leadingModel({ executionModeInModelMenu: true, leadingTools: EXECUTION_MODE_TOOL })} />,
		);

		expect(screen.getByRole("button", { name: "Skills" })).toBeTruthy();
		expect(container.querySelector("[data-input-bar-divider]")).toBeNull();
	});

	it("keeps the divider when an active capsule is the only thing on the right", () => {
		const { container } = render(
			<InputBarLeadingActions
				model={leadingModel({
					executionModeInModelMenu: true,
					leadingTools: EXECUTION_MODE_TOOL,
					activeActions: [{ id: "plan-mode", label: "Plan mode", onToggle: vi.fn() }],
				})}
			/>,
		);

		expect(screen.getByTestId("active-capsules").textContent).toBe("plan-mode");
		expect(container.querySelector("[data-input-bar-divider]")).not.toBeNull();
	});

	it("keeps the divider while the command panel shows the attachment actions", () => {
		const { container } = render(
			<InputBarLeadingActions
				model={leadingModel({
					executionModeInModelMenu: true,
					slashOpen: true,
				})}
			/>,
		);

		expect(screen.getByRole("button", { name: "Attach file" })).toBeTruthy();
		expect(container.querySelector("[data-input-bar-divider]")).not.toBeNull();
	});

	it("keeps the divider for the team composer that still hosts the sandbox picker", () => {
		const { container } = render(
			<InputBarLeadingActions model={leadingModel({ leadingTools: EXECUTION_MODE_TOOL })} />,
		);

		expect(screen.getByTestId("execution-mode")).toBeTruthy();
		expect(container.querySelector("[data-input-bar-divider]")).not.toBeNull();
	});

	it("renders host leading actions in the toolbar, before other right-side content, and hides them while the command panel is open", () => {
		const leading = <span data-testid="host-leading">Branch</span>;
		const { container, rerender } = render(
			<InputBarLeadingActions
				model={leadingModel({
					executionModeInModelMenu: true,
					leadingTools: EXECUTION_MODE_TOOL,
					activeActions: [{ id: "plan-mode", label: "Plan mode", onToggle: vi.fn() }],
				})}
				leading={leading}
			/>,
		);

		const slot = container.querySelector("[data-input-bar-leading-slot]");
		const divider = container.querySelector("[data-input-bar-divider]");
		expect(screen.getByTestId("host-leading").textContent).toBe("Branch");
		if (!slot || !divider) throw new Error("leading slot or divider missing");
		expect(Boolean(slot.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

		rerender(
			<InputBarLeadingActions
				model={leadingModel({ slashOpen: true, executionModeInModelMenu: true, leadingTools: EXECUTION_MODE_TOOL })}
				leading={leading}
			/>,
		);
		expect(screen.queryByTestId("host-leading")).toBeNull();
	});

	it("tells host leading controls whether active action chips are attached", () => {
		function ChipsProbe(): JSX.Element {
			return <span data-testid="chips-probe">{useInputBarHasActiveChips() ? "attached" : "bare"}</span>;
		}
		const view = render(
			<InputBarLeadingActions
				model={leadingModel({ executionModeInModelMenu: true, leadingTools: EXECUTION_MODE_TOOL })}
				leading={<ChipsProbe />}
			/>,
		);
		expect(screen.getByTestId("chips-probe").textContent).toBe("bare");

		view.rerender(
			<InputBarLeadingActions
				model={leadingModel({
					executionModeInModelMenu: true,
					leadingTools: EXECUTION_MODE_TOOL,
					activeActions: [{ id: "plan-mode", label: "Plan mode", onToggle: vi.fn() }],
				})}
				leading={<ChipsProbe />}
			/>,
		);
		expect(screen.getByTestId("chips-probe").textContent).toBe("attached");
	});

	it("draws no divider for a host slot whose component rendered nothing", () => {
		function EmptyHostAction(): null {
			return null;
		}
		const { container } = render(
			<InputBarLeadingActions
				model={leadingModel({ executionModeInModelMenu: true, leadingTools: EXECUTION_MODE_TOOL })}
				leading={<EmptyHostAction />}
			/>,
		);

		expect(container.querySelector("[data-input-bar-leading-slot]")?.childNodes.length).toBe(0);
		expect(container.querySelector("[data-input-bar-divider]")).toBeNull();
	});
});
