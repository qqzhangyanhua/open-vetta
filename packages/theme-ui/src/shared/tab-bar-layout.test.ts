import { describe, expect, it } from "vitest";
import { computeTabBarLayout, type TabBarLayoutItem } from "./tab-bar-layout";

const FOUR_TABS: readonly TabBarLayoutItem<string>[] = [
	{ key: "file", hasIcon: true, fullWidth: 76, compactWidth: 32 },
	{ key: "browser", hasIcon: true, fullWidth: 88, compactWidth: 32 },
	{ key: "ports", hasIcon: true, fullWidth: 76, compactWidth: 32 },
	{ key: "git", hasIcon: true, fullWidth: 72, compactWidth: 32 },
];

describe("computeTabBarLayout", () => {
	it("stays in full-label mode when all tabs fit", () => {
		expect(computeTabBarLayout(FOUR_TABS, "file", 320, true)).toEqual({
			compact: false,
			overflowKeys: [],
		});
	});

	it("switches to compact icon mode for inactive tabs to avoid premature overflow at narrow widths", () => {
		// 满文字总宽 312 > 180（原本溢出 ports + git），紧凑模式总宽 76 + 32*3 = 172 <= 180，全部直接可见。
		expect(computeTabBarLayout(FOUR_TABS, "file", 180, true)).toEqual({
			compact: true,
			overflowKeys: [],
		});
	});

	it("overflows only remaining tail tabs when even compact mode exceeds available width", () => {
		// 紧凑模式：file(76) + browser(32) + ports(32) = 140 <= 150，git(32) 溢出；完整模式会溢出 3 个。
		expect(computeTabBarLayout(FOUR_TABS, "file", 150, true)).toEqual({
			compact: true,
			overflowKeys: ["git"],
		});
	});

	it("stays in full mode when compacting brings no extra visible tab or when disabled", () => {
		// 极窄 90px：两种模式都只放得下激活页签 file(76)，不无故折叠。
		expect(computeTabBarLayout(FOUR_TABS, "file", 90, true)).toEqual({
			compact: false,
			overflowKeys: ["browser", "ports", "git"],
		});
		// 显式关闭紧凑模式时直接溢出。
		expect(computeTabBarLayout(FOUR_TABS, "file", 180, false)).toEqual({
			compact: false,
			overflowKeys: ["ports", "git"],
		});
	});

	it("keeps text-only tabs at full width even when other icon tabs enter compact mode", () => {
		const mixed: readonly TabBarLayoutItem<string>[] = [
			{ key: "file", hasIcon: true, fullWidth: 76, compactWidth: 32 },
			{ key: "notes", hasIcon: false, fullWidth: 80, compactWidth: 80 },
			{ key: "git", hasIcon: true, fullWidth: 76, compactWidth: 32 },
		];
		// 满文字总宽 232 > 190；紧凑模式：file(76) + notes(80) + git(32) = 188 <= 190。
		expect(computeTabBarLayout(mixed, "file", 190, true)).toEqual({
			compact: true,
			overflowKeys: [],
		});
	});
});
