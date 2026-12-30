import type {
	Disposable,
	PluginContext,
	PluginFileExplorerChange,
	PluginFileExplorerDecorationProvider,
	PluginFileExplorerEntry,
} from "@vetta-org/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import {
	createGitDecorationIndex,
	parseStatusWithIgnored,
	registerGitFileExplorerDecorations,
} from "../src/git/fileExplorerDecorations";

function porcelain(...records: string[]): string {
	return records.join("\0");
}

function ordinary(xy: string, path: string): string {
	return `1 ${xy} N... 100644 100644 100644 aaaaaaa bbbbbbb ${path}`;
}

function makeEntry(path: string, isDirectory = false): PluginFileExplorerEntry {
	const name = path.split(/[/\\]/).pop() ?? path;
	return { name, path, isDirectory, size: 0, modifiedAt: 0 };
}

describe("parseStatusWithIgnored + createGitDecorationIndex", () => {
	it("maps file statuses, bubbles highest-severity status to ancestor directories, and dims ignored trees", () => {
		const raw = porcelain(
			ordinary(".M", "apps/desktop/src/App.tsx"),
			"? apps/mobile/new-screen.kt",
			"2 R. N... 100644 100644 100644 aaaaaaa bbbbbbb R100 packages/core/new.ts",
			"packages/core/old.ts",
			ordinary("A.", "docs/guide.md"),
			ordinary(".D", "legacy/removed.ts"),
			"u UU N... 100644 100644 100644 100644 aaaaaaa bbbbbbb ccccccc conflict/file.ts",
			"! .cache/",
			"! .turbo/",
			"! .DS_Store",
		);

		const index = createGitDecorationIndex("/work/open-vetta", parseStatusWithIgnored(raw));

		// File-level statuses
		expect(index.lookup("/work/open-vetta/apps/desktop/src/App.tsx", false)).toEqual({
			badge: "M",
			color: "warning",
			tooltip: "%decoration.modified%",
		});
		expect(index.lookup("/work/open-vetta/apps/mobile/new-screen.kt", false)).toEqual({
			badge: "U",
			color: "success",
			tooltip: "%decoration.untracked%",
		});
		expect(index.lookup("/work/open-vetta/packages/core/new.ts", false)).toEqual({
			badge: "R",
			color: "accent",
			tooltip: "%decoration.renamed%",
		});
		expect(index.lookup("/work/open-vetta/docs/guide.md", false)).toEqual({
			badge: "A",
			color: "success",
			tooltip: "%decoration.added%",
		});
		expect(index.lookup("/work/open-vetta/legacy/removed.ts", false)).toEqual({
			badge: "D",
			color: "error",
			strikethrough: true,
			tooltip: "%decoration.deleted%",
		});
		expect(index.lookup("/work/open-vetta/conflict/file.ts", false)).toEqual({
			badge: "C",
			color: "error",
			tooltip: "%decoration.conflict%",
		});

		// Directory bubble-up with severity precedence (M outranks U on shared `apps` parent)
		expect(index.lookup("/work/open-vetta/apps/desktop", true)).toMatchObject({ badge: "M", color: "warning" });
		expect(index.lookup("/work/open-vetta/apps/mobile", true)).toMatchObject({ badge: "U", color: "success" });
		expect(index.lookup("/work/open-vetta/apps", true)).toMatchObject({ badge: "M", color: "warning" });
		expect(index.lookup("/work/open-vetta/conflict", true)).toMatchObject({ badge: "C", color: "error" });

		// Ignored files, ignored directories, and children inside ignored directories
		expect(index.lookup("/work/open-vetta/.cache", true)).toEqual({
			color: "muted",
			faded: true,
			tooltip: "%decoration.ignored%",
		});
		expect(index.lookup("/work/open-vetta/.cache/nested/item.json", false)).toEqual({
			color: "muted",
			faded: true,
			tooltip: "%decoration.ignored%",
		});
		expect(index.lookup("/work/open-vetta/.DS_Store", false)).toEqual({
			color: "muted",
			faded: true,
			tooltip: "%decoration.ignored%",
		});

		// Clean files and paths outside repo return null
		expect(index.lookup("/work/open-vetta/README.md", false)).toBeNull();
		expect(index.lookup("/other-repo/apps/desktop/src/App.tsx", false)).toBeNull();
	});

	it("supports Windows paths and remote SSH workspace URIs", () => {
		const winIndex = createGitDecorationIndex(
			"C:\\work\\Repo",
			parseStatusWithIgnored(porcelain(ordinary(".M", "src/main.ts"))),
		);
		expect(winIndex.lookup("c:\\work\\Repo\\src\\main.ts", false)).toMatchObject({ badge: "M", color: "warning" });

		const sshIndex = createGitDecorationIndex(
			"ssh://dev-box/srv/open-vetta",
			parseStatusWithIgnored(porcelain("? notes.md", "! .cache/")),
		);
		expect(sshIndex.lookup("ssh://dev-box/srv/open-vetta/notes.md", false)).toMatchObject({
			badge: "U",
			color: "success",
		});
		expect(sshIndex.lookup("ssh://dev-box/srv/open-vetta/.cache", true)).toMatchObject({
			color: "muted",
			faded: true,
		});
	});
});

describe("registerGitFileExplorerDecorations", () => {
	it("loads git status lazily, notifies on change, refreshes on file changes & refresh signal, and cleans up on dispose", async () => {
		let registeredProvider: PluginFileExplorerDecorationProvider | null = null;
		let fileChangeListener: ((changes: readonly PluginFileExplorerChange[]) => void) | null = null;
		let refreshSignalListener: (() => void) | null = null;
		let decorationNotifyCount = 0;

		let currentStatus = porcelain(ordinary(".M", "src/app.ts"), "! .cache/");
		let statusReadCount = 0;
		const resolveRepoRoot = async (cwd: string) => cwd;
		const statusPorcelainWithIgnored = async () => {
			statusReadCount += 1;
			return currentStatus;
		};

		const ctx = {
			fileExplorer: {
				getWorkspaceRoots: () => [{ name: "open-vetta", path: "/work/open-vetta" }],
				getSelection: () => [],
				reveal: async () => undefined,
				refresh: async () => undefined,
				onDidChangeSelection: (): Disposable => ({ dispose: () => undefined }),
				onDidChangeFiles: (listener: (changes: readonly PluginFileExplorerChange[]) => void): Disposable => {
					fileChangeListener = listener;
					return {
						dispose: () => {
							fileChangeListener = null;
						},
					};
				},
				registerContextMenuAction: (): Disposable => ({ dispose: () => undefined }),
				registerToolbarAction: (): Disposable => ({ dispose: () => undefined }),
				registerIconTheme: (): Disposable => ({ dispose: () => undefined }),
				registerDecorationProvider: (provider: PluginFileExplorerDecorationProvider): Disposable => {
					registeredProvider = provider;
					const sub = provider.onDidChangeDecorations?.(() => {
						decorationNotifyCount += 1;
					});
					return {
						dispose: () => {
							sub?.dispose();
							registeredProvider = null;
						},
					};
				},
			},
		} satisfies Pick<PluginContext, "fileExplorer">;

		const handle = registerGitFileExplorerDecorations(ctx, {
			resolveRepoRoot,
			statusPorcelainWithIgnored,
			onRefreshSignal: (listener) => {
				refreshSignalListener = listener;
				return () => {
					refreshSignalListener = null;
				};
			},
			debounceMs: 5,
		});

		expect(registeredProvider).not.toBeNull();
		// First lookup triggers lazy async status fetch without blocking.
		expect(registeredProvider!.provideDecoration(makeEntry("/work/open-vetta/src/app.ts"))).toBeNull();

		await vi.waitFor(() => {
			expect(decorationNotifyCount).toBe(1);
		});
		expect(registeredProvider!.provideDecoration(makeEntry("/work/open-vetta/src/app.ts"))).toMatchObject({
			badge: "M",
			color: "warning",
		});
		expect(registeredProvider!.provideDecoration(makeEntry("/work/open-vetta/src", true))).toMatchObject({
			badge: "M",
			color: "warning",
		});
		expect(registeredProvider!.provideDecoration(makeEntry("/work/open-vetta/.cache", true))).toMatchObject({
			color: "muted",
			faded: true,
		});

		// File explorer change event triggers debounced reload; updated status notifies host.
		currentStatus = porcelain("? src/new.ts", "! .cache/");
		fileChangeListener?.([{ type: "created", path: "/work/open-vetta/src/new.ts" }]);
		await vi.waitFor(() => {
			expect(decorationNotifyCount).toBe(2);
		});
		expect(registeredProvider!.provideDecoration(makeEntry("/work/open-vetta/src/app.ts"))).toBeNull();
		expect(registeredProvider!.provideDecoration(makeEntry("/work/open-vetta/src/new.ts"))).toMatchObject({
			badge: "U",
			color: "success",
		});

		// Refresh signal with unchanged status does not emit redundant host re-renders.
		refreshSignalListener?.();
		await vi.waitFor(() => {
			expect(statusReadCount).toBe(3);
		});
		expect(decorationNotifyCount).toBe(2);

		// Dispose tears down provider and all subscriptions.
		handle.dispose();
		expect(registeredProvider).toBeNull();
		expect(fileChangeListener).toBeNull();
		expect(refreshSignalListener).toBeNull();
	});
});
