// @vitest-environment jsdom
import {
	type AutomationDraft,
	automationDraftToInput,
	emptyAutomationDraft,
} from "@domains/scheduler/automation-draft";
import type { AutomationInboundWebhookStatus } from "@preload/api-types/scheduler";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { type ReactNode, useState } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import automationZh from "../../../../shared/i18n/locales/zh/automation.json";
import { SchedulerTaskFields } from "./SchedulerTaskFields";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => undefined }));
vi.mock("@shared/components/ModelSelect", () => ({ ModelSelect: () => null }));
vi.mock("./AutomationPromptField", () => ({ AutomationPromptField: () => null }));
vi.mock("./schedule-picker/ScheduleEditorView", () => ({
	ScheduleEditorView: () => <div data-testid="schedule-editor-view" />,
}));
vi.mock("@vetta-org/theme-ui/settings", () => ({
	MotionSelect: ({
		value,
		onValueChange,
		options,
		disabled,
		"aria-label": ariaLabel,
	}: {
		value: string;
		onValueChange: (value: string) => void;
		options: readonly {
			readonly value: string;
			readonly label: ReactNode;
			readonly disabled?: boolean;
		}[];
		disabled?: boolean;
		"aria-label"?: string;
	}) => (
		<select
			aria-label={ariaLabel}
			value={value}
			disabled={disabled}
			onChange={(event) => onValueChange(event.currentTarget.value)}
		>
			{options.map((option) => (
				<option key={option.value} value={option.value} disabled={option.disabled}>
					{option.label}
				</option>
			))}
		</select>
	),
}));

const i18n = createInstance();
await i18n.init({
	lng: "zh",
	resources: { zh: { automation: automationZh } },
	interpolation: { escapeValue: false },
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function draftWith(patch: Partial<AutomationDraft> = {}): AutomationDraft {
	return {
		...emptyAutomationDraft({ conversationCwd: "/workspace", template: "t", now: 0 }),
		name: "CI Triage",
		prompt: "Inspect failed checks",
		projectCwd: "/workspace",
		...patch,
	};
}

describe("SchedulerTaskFields · 事件驱动自动化（入站 HTTP Webhook）", () => {
	it("switches between scheduled and webhook-only trigger modes during creation", async () => {
		const user = userEvent.setup();
		let latestDraft = draftWith();

		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				webhook: { list: async () => [] },
				session: { listSessions: async () => [] },
			},
		});

		function Harness() {
			const [draft, setDraft] = useState(latestDraft);
			return (
				<I18nextProvider i18n={i18n}>
					<SchedulerTaskFields
						value={draft}
						onChange={(next) => {
							latestDraft = next;
							setDraft(next);
						}}
					/>
				</I18nextProvider>
			);
		}

		render(<Harness />);
		expect(screen.getByTestId("schedule-editor-view")).toBeTruthy();

		await user.selectOptions(screen.getByLabelText("触发方式"), "webhook");
		expect(screen.queryByTestId("schedule-editor-view")).toBeNull();
		expect(
			screen.getByText("保存并创建任务后，将自动生成专属本机 Webhook 地址与访问密钥。"),
		).toBeTruthy();
		expect(automationDraftToInput(latestDraft).triggerMode).toBe("webhook");
	});

	it("enables local HTTP webhook on an existing task, copies URL and curl example, and rotates the secret", async () => {
		const user = userEvent.setup();
		const copiedTexts: string[] = [];
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (text: string) => {
					copiedTexts.push(text);
				},
			},
		});

		let currentSecret = "whsec_initial_1234567890abcdef";
		let hookStatus: AutomationInboundWebhookStatus = {
			taskId: "task-42",
			enabled: false,
			url: null,
			port: null,
			hasSecret: false,
			secretPreview: null,
			lastTriggeredAt: null,
			triggerCount: 0,
		};

		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				webhook: { list: async () => [] },
				session: { listSessions: async () => [] },
				scheduler: {
					getInboundWebhook: async () => hookStatus,
					setInboundWebhookEnabled: async (_taskId: string, enabled: boolean) => {
						hookStatus = {
							...hookStatus,
							enabled,
							url: enabled ? "http://127.0.0.1:49210/webhooks/task-42" : null,
							port: enabled ? 49210 : null,
							hasSecret: true,
							secretPreview: "whsec_in…cdef",
							triggerCount: 2,
						};
						return hookStatus;
					},
					revealInboundWebhookSecret: async () => ({
						status: hookStatus,
						secret: currentSecret,
					}),
					rotateInboundWebhookSecret: async () => {
						currentSecret = "whsec_rotated_9999888877776666";
						hookStatus = {
							...hookStatus,
							secretPreview: "whsec_ro…6666",
						};
						return {
							status: hookStatus,
							secret: currentSecret,
						};
					},
				},
			},
		});

		function EditHarness() {
			const [draft, setDraft] = useState(draftWith());
			return (
				<I18nextProvider i18n={i18n}>
					<SchedulerTaskFields taskId="task-42" value={draft} onChange={setDraft} />
				</I18nextProvider>
			);
		}

		render(<EditHarness />);

		const enableSwitch = screen.getByRole("switch", {
			name: "允许本机 HTTP Webhook 唤醒",
		});
		await user.click(enableSwitch);

		expect(
			await screen.findByText("http://127.0.0.1:49210/webhooks/task-42"),
		).toBeTruthy();
		expect(screen.getByText("whsec_in…cdef")).toBeTruthy();
		expect(screen.getByText("累计已触发 2 次")).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "复制地址" }));
		await user.click(screen.getByRole("button", { name: "复制 curl 示例" }));
		await user.click(screen.getByRole("button", { name: "轮换密钥" }));

		await waitFor(() => {
			expect(screen.getByText("whsec_ro…6666")).toBeTruthy();
		});
		expect(copiedTexts).toEqual([
			"http://127.0.0.1:49210/webhooks/task-42",
			'curl -X POST "http://127.0.0.1:49210/webhooks/task-42" -H "Authorization: Bearer whsec_initial_1234567890abcdef" -H "Content-Type: application/json" -d \'{"event":"manual_ping"}\'',
			"whsec_rotated_9999888877776666",
		]);
	});
});
