import { describe, expect, it } from "vitest";
import {
	createProgramStatusOscScanner,
	normalizeProgramStatusFacet,
	PROGRAM_STATUS_MAX_BODY_BYTES,
	PROGRAM_STATUS_MAX_RECORDS,
	PROGRAM_STATUS_OSC_PREFIX,
	PROGRAM_STATUS_QUERY_REPLY,
	ProgramStatusRecordSet,
	parseProgramStatusBody,
	programStatusDisplayText,
	programStatusFacetFromRecord,
	programStatusFacetsEqual,
	selectEffectiveProgramStatusRecord,
	selectHigherPriorityProgramStatusFacet,
} from "./index.js";

function b64(text: string): string {
	return Buffer.from(text, "utf8").toString("base64");
}

describe("OSC 7501 protocol parser", () => {
	it("parses query probes and full status reports with UTF-8 base64 msg and title", () => {
		expect(parseProgramStatusBody("?")).toEqual({ type: "query" });
		expect(parseProgramStatusBody("  ?  ")).toEqual({ type: "query" });
		expect(PROGRAM_STATUS_QUERY_REPLY).toBe(
			"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\",
		);

		const parsed = parseProgramStatusBody(
			`state=blocked:kind=permission:progress=042:app=claude-code:id=sub/1:title=${b64("子代理")}:msg=${b64("approve Write: src/app.ts")}`,
		);
		expect(parsed).toEqual({
			type: "report",
			report: {
				id: "sub/1",
				state: "blocked",
				kind: "permission",
				progress: 42,
				app: "claude-code",
				title: "子代理",
				msg: "approve Write: src/app.ts",
			},
		});
	});

	it.each([
		["missing state", "app=grok"],
		["unknown state", "state=paused"],
		["body exceeds max bytes", `state=working:msg=${"A".repeat(PROGRAM_STATUS_MAX_BODY_BYTES)}`],
		["invalid id with empty segment", "state=working:id=a//b"],
		["id exceeds max depth", "state=working:id=a/b/c/d/e/f/g/h/i"],
		["msg contains C0 control char", `state=working:msg=${b64("line1\nline2")}`],
		["msg contains DEL", `state=working:msg=${b64("bad\x7ftext")}`],
		["invalid base64 length", "state=working:msg=A"],
		["invalid utf-8 sequence", "state=working:msg=//8="],
		[
			"over-limit msg cannot be laundered by later duplicate",
			`state=working:msg=${"A".repeat(2733)}:msg=${b64("ok")}`,
		],
	])("rejects malformed body: %s", (_label, body) => {
		expect(parseProgramStatusBody(body)).toBeNull();
	});

	it("ignores progress on non-live states and kind on non-blocked states", () => {
		expect(parseProgramStatusBody("state=done:kind=permission:progress=80")).toEqual({
			type: "report",
			report: { id: null, state: "done" },
		});
		expect(parseProgramStatusBody("state=working:progress=101")).toEqual({
			type: "report",
			report: { id: null, state: "working" },
		});
		expect(parseProgramStatusBody("state=working:progress=100")).toEqual({
			type: "report",
			report: { id: null, state: "working", progress: 100 },
		});
	});
});

describe("OSC 7501 stream scanner", () => {
	it("parses frames split across arbitrary byte boundaries with BEL, ST, prompt-start and RIS", () => {
		const scanner = createProgramStatusOscScanner();
		const stream =
			`hello ${PROGRAM_STATUS_OSC_PREFIX}?\x07` +
			`${PROGRAM_STATUS_OSC_PREFIX}state=working:progress=50:msg=${b64("Testing")}\x1b\\` +
			`output\x1b]133;A;cl=line\x07\x1bc`;

		const events = [];
		for (let index = 0; index < stream.length; index += 3) {
			events.push(...scanner(stream.slice(index, index + 3)));
		}

		expect(events.map((event) => event.type)).toEqual(["query", "report", "prompt-start", "full-reset"]);
		expect(events[1]).toMatchObject({
			type: "report",
			report: { id: null, state: "working", progress: 50, msg: "Testing" },
		});
	});

	it("drops CAN/SUB aborted frames and oversized sequences while continuing to parse later valid frames", () => {
		const scanner = createProgramStatusOscScanner();
		const events = scanner(
			`${PROGRAM_STATUS_OSC_PREFIX}state=working\x18` +
				`${PROGRAM_STATUS_OSC_PREFIX}state=working:msg=${"A".repeat(PROGRAM_STATUS_MAX_BODY_BYTES + 10)}\x07` +
				`${PROGRAM_STATUS_OSC_PREFIX}state=done:msg=${b64("ok")}\x07`,
		);
		expect(events).toEqual([
			expect.objectContaining({
				type: "report",
				report: { id: null, state: "done", msg: "ok" },
			}),
		]);
	});
});

describe("ProgramStatusRecordSet and Facet", () => {
	it("bubbles blocked child records above working root except for opencode peer sessions", () => {
		const claude = new ProgramStatusRecordSet();
		claude.apply({ id: null, state: "working", app: "claude-code", msg: "Coordinating" });
		claude.apply({ id: "agent-1", state: "blocked", kind: "permission", msg: "approve Bash" });
		expect(selectEffectiveProgramStatusRecord(claude)).toMatchObject({
			id: "agent-1",
			state: "blocked",
			kind: "permission",
			app: "claude-code",
			msg: "approve Bash",
		});

		const opencode = new ProgramStatusRecordSet();
		opencode.apply({ id: null, state: "working", app: "opencode", msg: "Own turn" });
		opencode.apply({ id: "other-pane", state: "blocked", kind: "permission", msg: "Other pane" });
		expect(selectEffectiveProgramStatusRecord(opencode)).toMatchObject({
			id: null,
			state: "working",
			app: "opencode",
			msg: "Own turn",
		});
	});

	it("keeps done/error across prompt-start, clears subtree on clear, and evicts oldest past 256 records", () => {
		const set = new ProgramStatusRecordSet();
		set.apply({ id: null, state: "done", msg: "Finished" });
		set.apply({ id: "a", state: "working" });
		set.apply({ id: "a/b", state: "working" });
		expect(set.endProgram()).toBe(true);
		expect(set.root()).toMatchObject({ state: "done", msg: "Finished" });
		expect(set.descendants()).toEqual([]);

		set.apply({ id: "x", state: "working" });
		set.apply({ id: "x/y", state: "working" });
		expect(set.apply({ id: "x", state: "clear" })).toBe(true);
		expect(set.descendants()).toEqual([]);

		const capped = new ProgramStatusRecordSet();
		for (let i = 0; i < PROGRAM_STATUS_MAX_RECORDS + 5; i += 1) {
			capped.apply({ id: `child-${i}`, state: "working" });
		}
		expect(capped.descendants()).toHaveLength(PROGRAM_STATUS_MAX_RECORDS);
		expect(capped.descendants()[0]?.id).toBe("child-5");
	});

	it("sanitizes invisible bidi formatting, preserves surrogate pairs, normalizes IPC values, and ranks priority", () => {
		expect(programStatusDisplayText("\u202Eapprove\u200B Write\uFEFF")).toBe("approve Write");
		const emojiLong = "😀".repeat(250);
		const truncated = programStatusDisplayText(emojiLong) ?? "";
		expect(truncated.endsWith("…")).toBe(true);
		// 截断不能把代理对劈成孤立高位代理。
		const lastBeforeEllipsis = truncated.charCodeAt(truncated.length - 2);
		expect(lastBeforeEllipsis >= 0xd800 && lastBeforeEllipsis <= 0xdbff).toBe(false);

		const working = programStatusFacetFromRecord({ id: null, state: "working", progress: 40, msg: "Running" }, 10);
		const blocked = programStatusFacetFromRecord(
			{ id: null, state: "blocked", kind: "question", msg: "Choose option" },
			20,
		);
		expect(programStatusFacetsEqual(working, { ...working, observedAt: 999 })).toBe(true);
		expect(selectHigherPriorityProgramStatusFacet(working, blocked)).toBe(blocked);
		expect(selectHigherPriorityProgramStatusFacet(blocked, working)).toBe(blocked);

		expect(
			normalizeProgramStatusFacet({ state: "blocked", kind: "auth", message: " Login ", observedAt: 5 }),
		).toEqual({
			state: "blocked",
			kind: "auth",
			message: "Login",
			observedAt: 5,
		});
		expect(normalizeProgramStatusFacet({ state: "bogus", observedAt: 5 })).toBeUndefined();
	});
});
