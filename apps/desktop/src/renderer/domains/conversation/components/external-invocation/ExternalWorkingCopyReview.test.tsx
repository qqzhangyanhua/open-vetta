// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
	ExternalWorkingCopyLandResult,
	ExternalWorkingCopyReview as Review,
} from "../../../../../shared/external-working-copy";
import { ExternalWorkingCopyReview } from "./ExternalWorkingCopyReview";
import type { ExternalWorkingCopyClient } from "./working-copy-review";

beforeEach(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => cleanup());

const CHANGED: Review = {
	state: "open",
	files: [
		{ path: "src/a.ts", change: "modified", diff: " 1 one\n-2 two\n+2 three", omitted: null },
		{ path: "logo.png", change: "added", diff: null, omitted: "binary" },
	],
};

function fakeCopies(
	reviews: Review[],
	options: {
		land?: ExternalWorkingCopyLandResult;
		restoreError?: Error;
	} = {},
) {
	const land = options.land ?? { status: "landed", files: [] };
	const calls: string[] = [];
	const client: ExternalWorkingCopyClient = {
		reviewWorkingCopy: async (invocationId) => {
			calls.push(`review ${invocationId}`);
			return reviews.length > 1 ? (reviews.shift() as Review) : (reviews[0] as Review);
		},
		landWorkingCopy: async (invocationId) => {
			calls.push(`land ${invocationId}`);
			return land;
		},
		discardWorkingCopy: async (invocationId) => {
			calls.push(`discard ${invocationId}`);
		},
		restoreWorkingCopy: async (invocationId) => {
			calls.push(`restore ${invocationId}`);
			if (options.restoreError) throw options.restoreError;
		},
	};
	return { client, calls };
}

function renderReview(client: ExternalWorkingCopyClient, working = false) {
	return render(
		<ExternalWorkingCopyReview
			client={client}
			invocationId="inv-1"
			agentLabel="Claude Code"
			working={working}
			refreshKey="completed:"
		/>,
	);
}

describe("the working copy review on an external call's card", () => {
	it("lists what changed in the copy and opens a file's diff", async () => {
		const user = userEvent.setup();
		renderReview(fakeCopies([CHANGED]).client);

		expect(await screen.findByText("副本里改了 2 个文件")).toBeTruthy();
		expect(screen.getByText("二进制文件，不显示内容")).toBeTruthy();
		expect(screen.queryByText("2 three")).toBeNull();
		await user.click(screen.getByRole("button", { name: /src\/a\.ts/ }));
		expect(screen.getByText("2 three")).toBeTruthy();
	});

	it("merges into the project only while the agent is not working, and names the files that conflict", async () => {
		const user = userEvent.setup();
		const { client, calls } = fakeCopies([CHANGED], { land: { status: "conflicted", files: ["src/a.ts"] } });
		const view = renderReview(client, true);
		const land = await screen.findByRole("button", { name: "合入项目" });
		expect(land).toHaveProperty("disabled", true);

		view.rerender(
			<ExternalWorkingCopyReview
				client={client}
				invocationId="inv-1"
				agentLabel="Claude Code"
				working={false}
				refreshKey="running:idle"
			/>,
		);
		await user.click(screen.getByRole("button", { name: "合入项目" }));

		expect(await screen.findByText("与项目里的改动冲突，什么也没写：src/a.ts")).toBeTruthy();
		expect(calls.filter((call) => call.startsWith("land"))).toEqual(["land inv-1"]);
	});

	it("reports a merge and shows the copy has nothing left to merge", async () => {
		const user = userEvent.setup();
		const { client } = fakeCopies([CHANGED, { state: "open", files: [] }], {
			land: { status: "landed", files: ["src/a.ts", "logo.png"] },
		});
		renderReview(client);

		await user.click(await screen.findByRole("button", { name: "合入项目" }));

		expect(await screen.findByText("已合入 2 个文件，未提交")).toBeTruthy();
		await waitFor(() => expect(screen.getByText("副本里没有未合入的改动")).toBeTruthy());
		expect(screen.queryByRole("button", { name: "合入项目" })).toBeNull();
	});

	it("discards the copy only after a second confirmation", async () => {
		const user = userEvent.setup();
		const { client, calls } = fakeCopies([CHANGED, { state: "discarded" }]);
		renderReview(client);

		await user.click(await screen.findByRole("button", { name: "丢弃" }));
		expect(screen.getByText("会停掉它的终端，副本里的改动全部删除")).toBeTruthy();
		expect(calls).not.toContain("discard inv-1");
		await user.click(screen.getByRole("button", { name: "确认丢弃" }));

		expect(await screen.findByText("副本已丢弃")).toBeTruthy();
		expect(calls).toContain("discard inv-1");
		expect(screen.queryByRole("button", { name: "丢弃" })).toBeNull();
		expect(screen.getByRole("button", { name: "恢复副本" })).toBeTruthy();
	});

	it("restores a discarded copy and reloads its changed files for merging", async () => {
		const user = userEvent.setup();
		const { client, calls } = fakeCopies([CHANGED, { state: "discarded" }, CHANGED]);
		renderReview(client);

		await user.click(await screen.findByRole("button", { name: "丢弃" }));
		await user.click(screen.getByRole("button", { name: "确认丢弃" }));
		const restoreButton = await screen.findByRole("button", { name: "恢复副本" });

		await user.click(restoreButton);

		expect(await screen.findByText("副本里改了 2 个文件")).toBeTruthy();
		expect(screen.getByRole("button", { name: "合入项目" })).toBeTruthy();
		expect(calls).toContain("restore inv-1");
	});

	it("reports an error when restoring a discarded copy fails", async () => {
		const user = userEvent.setup();
		const { client } = fakeCopies([{ state: "discarded" }], {
			restoreError: new Error("snapshot ref missing"),
		});
		renderReview(client);

		await user.click(await screen.findByRole("button", { name: "恢复副本" }));

		expect(await screen.findByRole("status")).toHaveProperty("textContent", "操作失败：snapshot ref missing");
	});

	it("offers nothing to do once the copy is gone", async () => {
		renderReview(fakeCopies([{ state: "gone" }]).client);

		expect(await screen.findByText("副本已不存在")).toBeTruthy();
		expect(screen.queryByRole("button")).toBeNull();
	});
});
