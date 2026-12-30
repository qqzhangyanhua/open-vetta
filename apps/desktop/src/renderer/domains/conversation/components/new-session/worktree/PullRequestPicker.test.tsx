// @vitest-environment jsdom

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestListing } from "@/shared/worktrees-ipc";
import type { PickedPullRequest } from "./PullRequestPicker";
import { PullRequestPicker } from "./PullRequestPicker";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(" ")}` : key),
	}),
}));

type ListPullRequests = (projectCwd: string) => Promise<PullRequestListing | null>;

const PULLS: PullRequestListing = {
	status: "ok",
	repo: "acme/widgets",
	pulls: [{ number: 7, title: "Add X", author: "dev", headRef: "feature-x", crossRepository: false, draft: false }],
};

function mockListPullRequests(listPullRequests: ListPullRequests): void {
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: { worktrees: { listPullRequests } },
	});
}

beforeEach(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		},
	);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("PullRequestPicker", () => {
	it("fetches the list again on retry after it was unavailable, then lets the user pick from it", async () => {
		mockListPullRequests(
			vi
				.fn<ListPullRequests>()
				.mockResolvedValueOnce({ status: "unavailable", repo: "acme/widgets" })
				.mockResolvedValueOnce(PULLS),
		);
		const picked: PickedPullRequest[] = [];
		render(<PullRequestPicker projectCwd="/repo" onBack={vi.fn()} onPick={(pr) => picked.push(pr)} />);

		expect(await screen.findByText("newSession.worktree.prUnavailable acme/widgets")).toBeDefined();
		await userEvent.click(screen.getByRole("button", { name: "newSession.worktree.prRetry" }));

		await userEvent.click(await screen.findByText("#7 Add X"));
		expect(picked).toEqual([{ number: 7, title: "Add X", branch: "feature-x" }]);
		expect(screen.queryByText("newSession.worktree.prUnavailable acme/widgets")).toBeNull();
	});

	it("says the list could not be read when listing throws, keeping manual entry and retry", async () => {
		const warnings: unknown[][] = [];
		vi.spyOn(console, "warn").mockImplementation((...args) => {
			warnings.push(args);
		});
		const failure = new Error("IPC handler crashed");
		mockListPullRequests(vi.fn<ListPullRequests>().mockRejectedValueOnce(failure).mockResolvedValueOnce(PULLS));
		const picked: PickedPullRequest[] = [];
		render(<PullRequestPicker projectCwd="/repo" onBack={vi.fn()} onPick={(pr) => picked.push(pr)} />);

		expect(await screen.findByText("newSession.worktree.prLoadFailed")).toBeDefined();
		expect(screen.queryByText("newSession.worktree.prNoGitHub")).toBeNull();
		expect(warnings).toEqual([[expect.any(String), failure]]);

		await userEvent.type(screen.getByRole("textbox", { name: "newSession.worktree.prNumberPlaceholder" }), "#12");
		await userEvent.click(screen.getByRole("button", { name: "newSession.worktree.prOpenNumber" }));
		expect(picked).toEqual([{ number: 12, title: null, branch: null }]);

		await userEvent.click(screen.getByRole("button", { name: "newSession.worktree.prRetry" }));
		await userEvent.click(await screen.findByText("#7 Add X"));
		expect(picked.at(-1)).toEqual({ number: 7, title: "Add X", branch: "feature-x" });
		expect(screen.queryByText("newSession.worktree.prLoadFailed")).toBeNull();
	});

	it("ignores a retry that answers after the project changed", async () => {
		const lateRetry = deferred<PullRequestListing | null>();
		mockListPullRequests(
			vi
				.fn<ListPullRequests>()
				.mockResolvedValueOnce({ status: "unavailable", repo: "acme/old" })
				.mockReturnValueOnce(lateRetry.promise)
				.mockResolvedValueOnce(PULLS),
		);
		const { rerender } = render(<PullRequestPicker projectCwd="/old" onBack={vi.fn()} onPick={vi.fn()} />);
		await userEvent.click(await screen.findByRole("button", { name: "newSession.worktree.prRetry" }));

		rerender(<PullRequestPicker projectCwd="/repo" onBack={vi.fn()} onPick={vi.fn()} />);
		expect(await screen.findByText("#7 Add X")).toBeDefined();

		await act(async () => lateRetry.resolve({ status: "no-github" }));
		expect(screen.getByText("#7 Add X")).toBeDefined();
		expect(screen.queryByText("newSession.worktree.prNoGitHub")).toBeNull();
	});
});

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
