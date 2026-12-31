import { describe, expect, it } from "vitest";
import type { CliMode } from "./cli-mode.js";
import { cliUserDataDirName, parseCliMode } from "./cli-mode.js";

function modeFor(argv: string[]): CliMode {
	const mode = parseCliMode(argv);
	if (mode === null) throw new Error(`expected a CLI mode for: ${argv.join(" ")}`);
	return mode;
}

describe("parseCliMode", () => {
	it("普通 GUI 启动（含深链参数）不进入 CLI 模式", () => {
		expect(parseCliMode(["electron", "dist/main/index.js"])).toBeNull();
		expect(parseCliMode(["/Applications/Vetta.app/Contents/MacOS/Vetta", "vetta://pair/abc"])).toBeNull();
	});

	it("ocr 优先于 help 与 agent-rpc：ocr -h 渲染 OCR 自己的帮助", () => {
		expect(parseCliMode(["electron", "main.js", "ocr", "--help", "--agent-rpc"])).toEqual({
			kind: "ocr",
			command: { type: "help" },
		});
	});

	it("action 优先于 pdf、help 与 agent-rpc", () => {
		expect(parseCliMode(["electron", "main.js", "action", "-h", "pdf", "--agent-rpc"])).toEqual({
			kind: "action",
			command: { type: "help" },
		});
	});

	it("pdf 优先于 help 与 agent-rpc", () => {
		expect(parseCliMode(["electron", "main.js", "pdf", "--help", "--agent-rpc"])).toEqual({
			kind: "pdf",
			command: { type: "help" },
		});
	});

	it("顶层 help 优先于 agent-rpc", () => {
		expect(parseCliMode(["electron", "main.js", "--help", "--agent-rpc", "--mode", "rpc"])).toEqual({
			kind: "help",
			command: { type: "help" },
		});
	});

	it("agent-rpc 只转发 --agent-rpc 之后的参数", () => {
		expect(parseCliMode(["electron", "main.js", "--agent-rpc", "--mode", "rpc"])).toEqual({
			kind: "agent-rpc",
			args: ["--mode", "rpc"],
		});
	});
});

describe("cliUserDataDirName", () => {
	it("ocr 与 pdf 共用固定目录，action、help 与 agent-rpc 按进程号隔离", () => {
		const pid = 4242;
		expect(cliUserDataDirName(modeFor(["electron", "main.js", "ocr"]), pid)).toBe("vetta-ocr-cli");
		expect(cliUserDataDirName(modeFor(["electron", "main.js", "pdf", "--help"]), pid)).toBe("vetta-pdf-cli");
		expect(cliUserDataDirName(modeFor(["electron", "main.js", "action"]), pid)).toBe("vetta-action-cli-4242");
		expect(cliUserDataDirName(modeFor(["electron", "main.js", "--help"]), pid)).toBe("vetta-help-cli-4242");
		expect(cliUserDataDirName(modeFor(["electron", "main.js", "--agent-rpc"]), pid)).toBe("vetta-agent-rpc-4242");
	});
});
