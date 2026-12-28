import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./logger.js", () => ({
	getAppLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { fixPathAsync, resetFixPathCacheForTests, resolveLoginShellPathAsync, whenPathFixed } from "./fix-path.js";

describe("fixPathAsync", () => {
	afterEach(() => {
		resetFixPathCacheForTests();
		vi.unstubAllGlobals();
	});

	it("returns immediately on win32 without spawning a shell", async () => {
		vi.stubGlobal("process", { ...process, platform: "win32" });
		await expect(fixPathAsync()).resolves.toBeUndefined();
		await expect(whenPathFixed()).resolves.toBeUndefined();
		await expect(resolveLoginShellPathAsync({ PATH: "C:\\bin" })).resolves.toBe("C:\\bin");
	});
});
