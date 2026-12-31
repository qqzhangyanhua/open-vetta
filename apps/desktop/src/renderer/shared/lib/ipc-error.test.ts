import { describe, expect, it } from "vitest";
import { ipcErrorReason } from "./ipc-error";

describe("ipcErrorReason", () => {
	it("去掉 Electron 的 IPC 前缀和后面的 Error:，只留原因", () => {
		const error = new Error("Error invoking remote method 'vetta:kb:rename-entry': Error: 已存在同名: b.md");
		expect(ipcErrorReason(error)).toBe("已存在同名: b.md");
	});

	it.each([
		["vetta:scheduler:run-now", "SchedulerServiceError", "定时任务已在运行。"],
		["vetta:plugins:reload", "AbortError", "This operation was aborted"],
	])("%s 抛出的 %s 类名一并去掉", (channel, errorClass, reason) => {
		const error = new Error(`Error invoking remote method '${channel}': ${errorClass}: ${reason}`);
		expect(ipcErrorReason(error)).toBe(reason);
	});

	it("主进程抛的不是 Error 时没有类名，只去掉 IPC 前缀", () => {
		const error = new Error("Error invoking remote method 'memory:save': memory:store-rejected");
		expect(ipcErrorReason(error)).toBe("memory:store-rejected");
	});

	it("没有 IPC 前缀的错误原样返回", () => {
		const message = "EACCES: permission denied, rename '/kb/a.md'";
		expect(ipcErrorReason(new Error(message))).toBe(message);
	});

	it("非 Error 值转成字符串", () => {
		expect(ipcErrorReason("disk full")).toBe("disk full");
		expect(ipcErrorReason(42)).toBe("42");
		expect(ipcErrorReason(undefined)).toBe("undefined");
	});
});
