// @vitest-environment jsdom
import {
	externalInvocationProgramStatusesAtom,
	externalInvocationRunningSessionIdsAtom,
} from "@shared/store/atoms";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { JSX, PropsWithChildren } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SidebarConversationInfo } from "../services/sidebar-conversation-projection";
import { useProjectGroupModel } from "./useProjectGroupModel";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, params?: Record<string, unknown>) =>
			params ? `${key}:${JSON.stringify(params)}` : key,
		i18n: { language: "zh" },
	}),
}));

const PROJECT = "/work/widgets";
const noop = (): void => {};

function session(id: string, modifiedAt: number): SidebarConversationInfo {
	return { kind: "conversation", id, path: `/s/${id}.jsonl`, cwd: PROJECT, firstMessage: id, modifiedAt };
}

describe("external invocation OSC 7501 status in project sidebar group", () => {
	it("lights up project and row waiting state with live tooltip details when an external agent is blocked", () => {
		const store = createStore();
		store.set(externalInvocationRunningSessionIdsAtom, new Set(["ext-1"]));
		const wrapper = ({ children }: PropsWithChildren): JSX.Element => <Provider store={store}>{children}</Provider>;

		const { result } = renderHook(
			() =>
				useProjectGroupModel({
					activeSessionPath: "",
					isExpanded: true,
					onCollapse: noop,
					onExpand: noop,
					onNavigateProject: noop,
					onNewSession: noop,
					onRenameSession: noop,
					onSelectSession: noop,
					project: { cwd: PROJECT, name: "Widgets", sessionCount: 2, type: "normal" },
					sessions: [session("ext-1", 2), session("idle-1", 1)],
				}),
			{ wrapper },
		);

		expect(result.current.hasRunning).toBe(true);
		expect(result.current.hasWaiting).toBe(false);
		expect(result.current.sessionViews[0]).toMatchObject({
			label: "ext-1",
			running: true,
			waiting: false,
		});

		act(() => {
			store.set(
				externalInvocationProgramStatusesAtom,
				new Map([
					[
						"ext-1",
						{
							state: "blocked",
							kind: "permission",
							message: "approve Write: src/app.ts",
							observedAt: 100,
						},
					],
				]),
			);
		});

		expect(result.current.hasWaiting).toBe(true);
		expect(result.current.sessionViews[0]).toMatchObject({
			label: "ext-1",
			running: true,
			waiting: true,
			titleExtra: expect.stringContaining("approve Write: src/app.ts"),
		});
	});
});
