import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorktreeGroupView } from "./WorktreeGroupView";

describe("WorktreeGroupView", () => {
	it("shows running pulse indicator on header only when collapsed and hides children when collapsed", () => {
		const expandedMarkup = renderToStaticMarkup(
			<WorktreeGroupView
				cwd="/work/repo/.vetta/worktrees/feat"
				label="feat/multi-agent"
				count={2}
				isMain={false}
				expanded
				hasRunning
				onToggle={() => undefined}
			>
				<div>child-session</div>
			</WorktreeGroupView>,
		);
		expect(expandedMarkup).toContain("feat/multi-agent");
		expect(expandedMarkup).toContain("child-session");
		expect(expandedMarkup).not.toContain('data-worktree-status="running"');

		const collapsedMarkup = renderToStaticMarkup(
			<WorktreeGroupView
				cwd="/work/repo/.vetta/worktrees/feat"
				label="feat/multi-agent"
				count={2}
				isMain={false}
				expanded={false}
				hasRunning
				onToggle={() => undefined}
			>
				<div>child-session</div>
			</WorktreeGroupView>,
		);
		expect(collapsedMarkup).toContain('data-worktree-status="running"');
		expect(collapsedMarkup).not.toContain("child-session");
	});
});
