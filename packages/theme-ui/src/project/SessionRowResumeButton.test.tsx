// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SessionRowResumeButton } from "./SessionRowResumeButton";
import { SessionRowView } from "./SessionRowView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
	if (root) act(() => root?.unmount());
	container?.remove();
	root = undefined;
	container = undefined;
});

/** 记下行上发生的点击：点行是查看，点「恢复」是接着做，两者不能串。 */
function renderRow(renaming: boolean, events: string[]): HTMLDivElement {
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	act(() =>
		root?.render(
			<SessionRowView
				active={false}
				label="Fix login"
				onOpenContextMenu={() => undefined}
				onRename={() => undefined}
				onRenameDone={() => undefined}
				onSelect={() => events.push("select")}
				renaming={renaming}
				running={false}
				scheduled={false}
			>
				<SessionRowResumeButton
					description="Resume “Fix login” with Grok"
					label="Resume"
					onResume={() => events.push("resume")}
				/>
			</SessionRowView>,
		),
	);
	return container;
}

const resumeButton = (scope: ParentNode): HTMLButtonElement | null =>
	scope.querySelector('button[aria-label="Resume “Fix login” with Grok"]');

describe("SessionRowResumeButton", () => {
	it("放在会话行尾，点它只恢复、不触发点行", () => {
		const events: string[] = [];
		const row = renderRow(false, events);
		const button = resumeButton(row);
		expect(button?.textContent).toBe("Resume");
		expect(button?.getAttribute("title")).toBe("Resume “Fix login” with Grok");

		act(() => button?.click());
		expect(events).toEqual(["resume"]);
	});

	it("重命名时让出行尾", () => {
		const row = renderRow(true, []);
		expect(resumeButton(row)).toBeNull();
	});
});
