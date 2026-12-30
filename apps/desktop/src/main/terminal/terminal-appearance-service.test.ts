import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseGhosttyConfig, parseKittyConfig, parseWarpThemeYaml } from "../../shared/terminal-appearance.js";
import { TerminalAppearanceService } from "./terminal-appearance-service.js";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await rm(dir, { recursive: true, force: true });
	}
});

describe("external terminal config parsers", () => {
	it("parses Ghostty font, cursor blink, and ANSI palette colors", () => {
		const parsed = parseGhosttyConfig(`
			# Ghostty sample
			font-family = "JetBrains Mono"
			font-size = 14
			cursor-style-blink = false
			background = #1a1b26
			foreground = c0caf5
			cursor-color = #7aa2f7
			palette = 0=#15161e
			palette = 1=#f7768e
			palette = 9=#ff9e64
		`);

		expect(parsed.patch).toEqual({
			fontFamily: "JetBrains Mono",
			fontSize: 14,
			cursorBlink: false,
			palette: {
				background: "#1a1b26",
				foreground: "#c0caf5",
				cursor: "#7aa2f7",
				black: "#15161e",
				red: "#f7768e",
				brightRed: "#ff9e64",
			},
		});
		expect(parsed.appliedFields).toEqual(
			expect.arrayContaining(["fontFamily", "fontSize", "cursorBlink", "palette"]),
		);
	});

	it("parses Kitty config and Warp YAML themes", () => {
		const kitty = parseKittyConfig(`
			font_family Fira Code
			font_size 13.5
			cursor_blink_interval 0
			background #282a36
			color2 #50fa7b
			color10 #69ff94
		`);
		expect(kitty.patch).toEqual({
			fontFamily: "Fira Code",
			fontSize: 14,
			cursorBlink: false,
			palette: {
				background: "#282a36",
				green: "#50fa7b",
				brightGreen: "#69ff94",
			},
		});

		const warp = parseWarpThemeYaml(`
			name: Dracula Pro
			accent: "#bd93f9"
			background: "#282a36"
			foreground: "#f8f8f2"
			terminal_colors:
			  normal:
			    black: "#21222c"
			    red: "#ff5555"
			  bright:
			    blue: "#d6acff"
		`);
		expect(warp.themeName).toBe("Dracula Pro");
		expect(warp.patch.palette).toEqual({
			background: "#282a36",
			foreground: "#f8f8f2",
			cursor: "#bd93f9",
			black: "#21222c",
			red: "#ff5555",
			brightBlue: "#d6acff",
		});
	});
});

describe("TerminalAppearanceService", () => {
	it("auto-detects Ghostty/Kitty/Warp configs, imports and persists them, and notifies listeners", async () => {
		const dir = await mkdtemp(join(tmpdir(), "vetta-term-appearance-"));
		tempDirs.push(dir);
		const home = join(dir, "home");
		const storagePath = join(dir, "terminal-appearance.json");

		await mkdir(join(home, ".config", "ghostty"), { recursive: true });
		await mkdir(join(home, ".config", "kitty"), { recursive: true });
		await mkdir(join(home, ".warp", "themes"), { recursive: true });

		const ghosttyPath = join(home, ".config", "ghostty", "config");
		await writeFile(ghosttyPath, "font-family = Maple Mono\nfont-size = 15\nbackground = #111218\n");
		await writeFile(join(home, ".config", "kitty", "kitty.conf"), "font_size 13\n");
		await writeFile(join(home, ".warp", "themes", "nord.yaml"), "name: Nord\nbackground: '#2e3440'\n");

		const broadcasts: Array<{ fontFamily?: string; fontSize?: number }> = [];
		const service = new TerminalAppearanceService({
			storagePath,
			homedir: () => home,
			platform: "darwin",
			now: () => 1_700_000_000_000,
			onChanged: (settings) => broadcasts.push({ fontFamily: settings.fontFamily, fontSize: settings.fontSize }),
		});

		const detected = await service.detectExternalConfigs();
		expect(detected.map((item) => item.kind)).toEqual(["ghostty", "kitty", "warp"]);

		const imported = await service.importFromFile("ghostty", ghosttyPath);
		expect(imported.ok).toBe(true);
		if (!imported.ok) return;
		expect(imported.settings).toMatchObject({
			fontFamily: "Maple Mono",
			fontSize: 15,
			palette: { background: "#111218" },
			importedFrom: { kind: "ghostty", label: "Ghostty", configPath: ghosttyPath },
		});
		expect(broadcasts).toEqual([{ fontFamily: "Maple Mono", fontSize: 15 }]);

		// Reload from disk in a fresh service instance
		const reloaded = new TerminalAppearanceService({ storagePath, homedir: () => home });
		expect(await reloaded.get()).toEqual(imported.settings);
	});
});
