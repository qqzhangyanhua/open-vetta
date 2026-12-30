import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	listRecentHangReportFiles,
	readActiveSessionMarker,
	readRecentHangReports,
	readRecentHangSummary,
} from "./hang-store.js";
import { HangWatchdog, type WatchableWindow } from "./hang-watchdog.js";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await rm(dir, { recursive: true, force: true });
	}
});

class FakeWindow extends EventEmitter {
	readonly webContents = Object.assign(new EventEmitter(), {
		getURL: () => "app://vetta/project/demo?secret=top-secret#tab=chat?token=abc",
	});
}

describe("HangWatchdog", () => {
	it("records main event-loop stalls, suppresses post-sleep jitter, captures renderer hangs, and recovers unrecovered previous crashes", async () => {
		const dir = await mkdtemp(join(tmpdir(), "vetta-hang-watchdog-"));
		tempDirs.push(dir);
		let clock = 1_700_000_000_000;
		const watchdog = new HangWatchdog({
			reportsDir: dir,
			appVersion: "0.6.71",
			pid: 4242,
			now: () => clock,
			uptimeSec: () => 120,
			heartbeatIntervalMs: 1_000,
			stallThresholdMs: 2_500,
			severeStallThresholdMs: 8_000,
			resumeGraceMs: 15_000,
			maxReports: 5,
			enableEventLoopHistogram: false,
		});

		expect(watchdog.start({ scheduleTimer: false })).toBeNull();
		expect(readActiveSessionMarker(dir)?.pid).toBe(4242);

		// Normal 1s tick does not trigger a hang incident
		clock += 1_000;
		expect(watchdog.tick()).toBeNull();

		// 4.5s elapsed (3.5s lag >= 2.5s threshold) triggers a warn main-event-loop-stall
		clock += 4_500;
		const stall = watchdog.tick();
		expect(stall).toMatchObject({
			kind: "main-event-loop-stall",
			severity: "warn",
			durationMs: 3_500,
		});

		// System sleep + resume does NOT report a false-positive stall even after a 2-hour gap
		watchdog.onPowerSuspend();
		clock += 2 * 60 * 60 * 1_000;
		watchdog.onPowerResume();
		clock += 5_000;
		expect(watchdog.tick()).toBeNull();

		// After the 15s resume grace window expires, renderer unresponsive/responsive is captured with sanitized URL
		clock += 20_000;
		const win = new FakeWindow();
		watchdog.attachWindow(win as unknown as WatchableWindow);
		win.emit("unresponsive");
		clock += 9_200;
		win.emit("responsive");

		// Renderer crash is captured with reason & exit code
		clock += 1_000;
		win.webContents.emit("render-process-gone", {}, { reason: "oom", exitCode: 137 });

		const reports = readRecentHangReports(dir, { now: clock });
		expect(reports).toHaveLength(3);
		expect(reports.map((item) => item.kind)).toEqual([
			"renderer-gone",
			"renderer-unresponsive",
			"main-event-loop-stall",
		]);
		expect(reports[1]).toMatchObject({
			kind: "renderer-unresponsive",
			severity: "severe",
			durationMs: 9_200,
			url: "app://vetta/project/demo#tab=chat",
		});
		expect(reports[0]).toMatchObject({
			kind: "renderer-gone",
			reason: "oom",
			exitCode: 137,
		});

		// Simulate ungraceful crash: do NOT call watchdog.stop(); start a new watchdog instance
		clock += 30_000;
		const restarted = new HangWatchdog({
			reportsDir: dir,
			appVersion: "0.6.71",
			pid: 5151,
			now: () => clock,
			enableEventLoopHistogram: false,
			maxReports: 3,
		});
		const recovered = restarted.start({ scheduleTimer: false });
		expect(recovered).toMatchObject({
			kind: "unrecovered-main-stall",
			severity: "severe",
		});
		// Bounded pruning keeps only the newest maxReports=3 files on disk
		expect(listRecentHangReportFiles(dir, 10)).toHaveLength(3);

		const summary = readRecentHangSummary(dir, { now: clock });
		expect(summary.count).toBe(3);
		expect(summary.worstDurationMs).toBeGreaterThanOrEqual(9_200);

		// Graceful stop clears the active marker so the following startup does not report a false crash
		restarted.stop();
		expect(readActiveSessionMarker(dir)).toBeNull();
	});
});
