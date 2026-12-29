// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SessionFoldTrigger } from "./SessionFoldTrigger";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
	if (root) act(() => root?.unmount());
	container?.remove();
	root = undefined;
	container = undefined;
});

function renderTrigger(open: boolean, changes: boolean[]): HTMLButtonElement {
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	act(() =>
		root?.render(
			<SessionFoldTrigger
				contentId="completed-sessions"
				count={3}
				label="Completed"
				open={open}
				onOpenChange={(next) => changes.push(next)}
			/>,
		),
	);
	const button = container.querySelector("button");
	if (!button) throw new Error("没有渲染出开关");
	return button;
}

describe("SessionFoldTrigger", () => {
	it("报出收起的条数与展开状态，点一下请求切换", () => {
		const changes: boolean[] = [];
		const collapsed = renderTrigger(false, changes);
		expect(collapsed.textContent).toBe("Completed 3");
		expect(collapsed.getAttribute("aria-expanded")).toBe("false");
		expect(collapsed.getAttribute("aria-controls")).toBe("completed-sessions");
		act(() => collapsed.click());
		act(() => root?.unmount());
		root = undefined;
		container?.remove();

		const expanded = renderTrigger(true, changes);
		expect(expanded.getAttribute("aria-expanded")).toBe("true");
		act(() => expanded.click());
		expect(changes).toEqual([true, false]);
	});
});
