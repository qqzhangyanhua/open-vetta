import { join } from "node:path";
import { app } from "electron";
import { ensureDevCliShim, ensureDevVettaCliShim, ensureVettaCommandShim } from "../dev-cli-shim.js";
import { persistVettaCliPaths } from "../ipc/fs.js";
import type { RuntimeManager } from "../runtimes/manager.js";
import type { MainLog } from "./types.js";

/**
 * 首屏之后的托管运行时维护（vendor seed、系统探测、shim 修复）与 vetta CLI 路径安装。
 * 两段各自吞错只记日志：任一段失败都不影响另一段，也不影响窗口与会话。
 */
export async function initializeManagedRuntimeAndCli({
	runtimeManager,
	appRoot,
	devMainEntryPath,
	packagedCliAppPath,
	log,
}: {
	runtimeManager: Pick<RuntimeManager, "initialize" | "applyEnv">;
	appRoot: string;
	devMainEntryPath: string;
	packagedCliAppPath: string;
	log: MainLog;
}): Promise<void> {
	try {
		const runtimeStartedAt = Date.now();
		await runtimeManager.initialize();
		runtimeManager.applyEnv();
		log.info("runtime startup initialization complete", { durationMs: Date.now() - runtimeStartedAt });
	} catch (err) {
		log.error("runtime manager init failed", err);
	}

	try {
		let vettaAppPath: string;
		let vettaCliPath: string;
		if (app.isPackaged) {
			vettaAppPath = process.execPath;
			vettaCliPath = packagedCliAppPath;
		} else {
			vettaAppPath = await ensureDevCliShim({
				appRoot,
				electronPath: process.execPath,
				mainEntryPath: devMainEntryPath,
			});
			vettaCliPath = await ensureDevVettaCliShim({
				appRoot,
				cliAppRoot: join(appRoot, "..", "cli-host"),
			});
		}
		process.env.VETTA_DESKTOP_EXE = vettaAppPath;
		process.env.VETTA_CLI_APP_PATH = vettaCliPath;
		await ensureVettaCommandShim(vettaCliPath);
		await persistVettaCliPaths({ vettaAppPath, vettaCliAppPath: vettaCliPath });
	} catch (err) {
		log.error("failed to install vetta CLI paths", err);
	}
}
