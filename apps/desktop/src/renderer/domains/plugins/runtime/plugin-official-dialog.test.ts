import { afterEach, describe, expect, it } from "vitest";
import { createOfficialDialogApi } from "./plugin-official-dialog.js";

afterEach(() => {
	Reflect.deleteProperty(globalThis, "window");
});

function installFolderPicker(steps: string[]): void {
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: {
			vetta: {
				dialog: {
					selectFolder: async () => {
						steps.push("folder picker");
						return "/picked";
					},
				},
			},
		},
	});
}

describe("createOfficialDialogApi", () => {
	it("opens a directory through the host folder picker after the official gate", async () => {
		const steps: string[] = [];
		installFolderPicker(steps);
		const api = createOfficialDialogApi(() => {
			steps.push("official check");
		});

		await expect(api.openDirectory()).resolves.toBe("/picked");
		expect(steps).toEqual(["official check", "folder picker"]);
	});

	it("does not open the folder picker when the official gate rejects", async () => {
		const steps: string[] = [];
		installFolderPicker(steps);
		const api = createOfficialDialogApi(() => {
			throw new Error("not official");
		});

		await expect(api.openDirectory()).rejects.toThrow("not official");
		expect(steps).toEqual([]);
	});
});
