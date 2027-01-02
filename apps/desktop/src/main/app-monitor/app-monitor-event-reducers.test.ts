import { describe, expect, it } from "vitest";
import type { AppMonitorInputActionKind } from "../../preload/api-types/app-monitor.js";
import { createDefaultAppMonitorData } from "./app-monitor-data.js";
import { applyAppMonitorEvent } from "./app-monitor-event-reducers.js";
import { markActiveDay, recordToolEnd, recordToolStart } from "./app-monitor-session-reducers.js";

describe("app-monitor pure reducers", () => {
	it("aggregates attachment additions, context usage, image extrema, and prompt refs", () => {
		const data = createDefaultAppMonitorData();

		applyAppMonitorEvent(
			data,
			{
				type: "input.attachments.added",
				source: "paste",
				files: [{ extension: ".TS", isDirectory: false, sizeBytes: 120 }],
				images: [
					{ format: "PNG", sizeBytes: 500, width: 200, height: 100 },
					{ format: "png", sizeBytes: 100, width: 50, height: 40 },
				],
			},
			1000,
		);

		expect(data.inputAttachments.events).toBe(1);
		expect(data.inputAttachments.bySource.paste).toBe(1);
		expect(data.inputAttachments.files.byExtension[".ts"]).toBe(1);
		expect(data.inputAttachments.images.added).toBe(2);
		expect(data.inputAttachments.images.byFormat.png).toEqual({ count: 2, totalSizeBytes: 600 });
		expect(data.inputAttachments.images.largest?.sizeBytes).toBe(500);
		expect(data.inputAttachments.images.smallest?.sizeBytes).toBe(100);
		expect(data.inputAttachments.images.maxWidth).toBe(200);
		expect(data.inputAttachments.images.minWidth).toBe(50);

		applyAppMonitorEvent(
			data,
			{
				type: "input.context.used",
				images: [{ format: "webp", sizeBytes: 250, width: 80, height: 80 }],
				promptRef: { kind: "skill", name: "review" },
			},
			2000,
		);

		expect(data.inputAttachments.used.events).toBe(1);
		expect(data.inputAttachments.used.images.used).toBe(1);
		expect(data.inputAttachments.used.images.largest?.format).toBe("webp");
		expect(data.inputPromptRefs.skills).toBe(1);
		expect(data.inputPromptRefs.mostUsedSkill).toMatchObject({ kind: "skill", name: "review", used: 1 });
	});

	it("aggregates actions, resource lifecycle, settings changes, and rejects prototype-pollution keys", () => {
		const data = createDefaultAppMonitorData();

		applyAppMonitorEvent(
			data,
			{ type: "input.action.toggled", actionId: "thinking", actionKind: "builtin", active: true },
			100,
		);
		applyAppMonitorEvent(
			data,
			{ type: "input.action.used", actions: [{ actionId: "thinking", actionKind: "builtin" }] },
			200,
		);
		applyAppMonitorEvent(
			data,
			{
				type: "resource.lifecycle",
				resourceKind: "plugin",
				resourceId: "demo-plugin",
				operation: "permissions-granted",
				source: "market",
				permissionCount: 2,
			},
			300,
		);
		applyAppMonitorEvent(
			data,
			{ type: "settings.changed", tab: "general", action: "changed", target: "language", value: "en" },
			400,
		);

		// Prototype-pollution keys are ignored / normalized safely.
		applyAppMonitorEvent(
			data,
			{
				type: "input.action.toggled",
				actionId: "__proto__",
				actionKind: "constructor" as unknown as AppMonitorInputActionKind,
				active: true,
			},
			500,
		);
		recordToolStart(data, "constructor");
		recordToolStart(data, "read");
		recordToolEnd(data, "read", false, 45);
		markActiveDay(data, Date.UTC(2026, 0, 10, 12, 0, 0), "UTC");
		markActiveDay(data, Date.UTC(2026, 0, 11, 12, 0, 0), "UTC");

		expect(data.inputActions.activated).toBe(1);
		expect(data.inputActions.used.byAction.thinking).toEqual({ used: 1 });
		expect(Object.hasOwn(data.inputActions.byAction, "__proto__")).toBe(false);
		expect(Object.hasOwn(data.inputActions.byKind, "constructor")).toBe(false);
		expect(data.resources.byKind.plugin?.permissionsChanged).toBe(2);
		expect(data.settings.mostUsed).toMatchObject({ tab: "general", target: "language", value: "en", used: 1 });
		expect(data.tools.byName.read).toEqual({ started: 1, completed: 1, failed: 0, totalDurationMs: 45 });
		expect(Object.hasOwn(data.tools.byName, "constructor")).toBe(false);
		expect(data.engagement.activeDayStreak).toBe(2);
	});
});
