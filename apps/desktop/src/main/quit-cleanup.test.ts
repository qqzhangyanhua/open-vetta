import { beforeEach, describe, expect, it, vi } from "vitest";

import {
	createQuitStepRunner,
	executeBeforeQuit,
	isAppQuitting,
	isQuitCleanupStarted,
	markAppQuitting,
	resetQuitCleanupForTest,
	runQuitCleanup,
	setQuitCleanup,
} from "./quit-cleanup";

describe("quit cleanup", () => {
	beforeEach(() => {
		resetQuitCleanupForTest();
	});

	it("runs the registered cleanup once even under concurrent callers", async () => {
		const cleanup = vi.fn(async () => {});
		setQuitCleanup(cleanup);

		await Promise.all([runQuitCleanup(), runQuitCleanup()]);
		await runQuitCleanup();

		expect(cleanup).toHaveBeenCalledOnce();
	});

	// before-quit 靠这个标记决定是否直通：更新安装路径已经自行清理过，
	// 此时 before-quit 再 preventDefault + app.exit(0) 会抢在 Squirrel.Mac
	// 拉起 ShipIt 之前打死进程，表现为「退出了但版本没变」。
	it("reports started as soon as cleanup begins, not only after it finishes", async () => {
		let release = () => {};
		setQuitCleanup(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		expect(isQuitCleanupStarted()).toBe(false);

		const pending = runQuitCleanup();
		expect(isQuitCleanupStarted()).toBe(true);

		release();
		await pending;
		expect(isQuitCleanupStarted()).toBe(true);
	});

	it("is a no-op when nothing registered a cleanup", async () => {
		await expect(runQuitCleanup()).resolves.toBeUndefined();
		expect(isQuitCleanupStarted()).toBe(true);
	});

	it("在异步清理开始前立即隐藏所有窗口，避免托盘消失后窗口滞留屏幕上（#158）", async () => {
		const events: string[] = [];
		let finishCleanup = () => {};
		setQuitCleanup(
			() =>
				new Promise<void>((resolve) => {
					events.push("cleanup-started");
					finishCleanup = () => {
						events.push("cleanup-finished");
						resolve();
					};
				}),
		);

		const exitCodes: number[] = [];
		let prevented = false;
		const pending = executeBeforeQuit({
			preventDefault: () => {
				prevented = true;
				events.push("prevent-default");
			},
			hideWindows: () => events.push("hide-windows"),
			exit: (code) => {
				exitCodes.push(code);
				events.push(`exit:${code}`);
			},
		});

		expect(prevented).toBe(true);
		// 窗口必须在异步清理结束前就已隐藏。
		expect(events).toEqual(["prevent-default", "hide-windows", "cleanup-started"]);
		expect(exitCodes).toEqual([]);

		finishCleanup();
		await pending;
		expect(events).toEqual(["prevent-default", "hide-windows", "cleanup-started", "cleanup-finished", "exit:0"]);
	});

	// 主窗口 close 守卫只认这个标记：没在拦截退出之前置位，窗口会被「关闭改隐藏」拦下。
	it("接管退出时先标记应用正在退出，再拦截并隐藏窗口", async () => {
		setQuitCleanup(async () => {});
		const quittingSeenBy: string[] = [];

		await executeBeforeQuit({
			preventDefault: () => {
				if (isAppQuitting()) quittingSeenBy.push("prevent-default");
			},
			hideWindows: () => {
				if (isAppQuitting()) quittingSeenBy.push("hide-windows");
			},
			exit: () => {},
		});

		expect(quittingSeenBy).toEqual(["prevent-default", "hide-windows"]);
	});

	it("正在退出标记由测试重置一并清掉，不串到下一个用例", () => {
		markAppQuitting();
		expect(isAppQuitting()).toBe(true);

		resetQuitCleanupForTest();
		expect(isAppQuitting()).toBe(false);
	});

	it("退出清理卡死时在超时上限后强制退出，不会无限停留（#158）", async () => {
		vi.useFakeTimers();
		try {
			setQuitCleanup(() => new Promise<void>(() => {}));
			let timedOut = false;
			const exitCodes: number[] = [];

			const pending = executeBeforeQuit({
				preventDefault: () => {},
				hideWindows: () => {},
				exit: (code) => exitCodes.push(code),
				timeoutMs: 2_000,
				onTimeout: () => {
					timedOut = true;
				},
			});

			await vi.advanceTimersByTimeAsync(1_999);
			expect(timedOut).toBe(false);
			expect(exitCodes).toEqual([]);

			await vi.advanceTimersByTimeAsync(1);
			await pending;
			expect(timedOut).toBe(true);
			expect(exitCodes).toEqual([0]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("清理已由更新安装路径启动时直通，不拦截也不硬退出", async () => {
		setQuitCleanup(async () => {});
		await runQuitCleanup();

		let prevented = false;
		let hidden = false;
		let exited = false;
		await executeBeforeQuit({
			preventDefault: () => {
				prevented = true;
			},
			hideWindows: () => {
				hidden = true;
			},
			exit: () => {
				exited = true;
			},
		});

		expect(prevented).toBe(false);
		expect(hidden).toBe(false);
		expect(exited).toBe(false);
	});

	// 结构对照 quit-cleanup-steps.ts 的清理表：先同步收掉进程（其间先发起的异步关闭稍后再等），
	// 再并发等一组 shutdown，之后依次关 IM host、本地 RPC、共享 runtime。
	it("用户退出时早期步骤抛错，后面的终端、并发 shutdown 与 IM/RPC/runtime 照常清理并退出", async () => {
		const events: string[] = [];
		const failedSteps: string[] = [];
		setQuitCleanup(async () => {
			const step = createQuitStepRunner({ error: (message) => failedSteps.push(message) });
			step.run("ssh runtime", () => {
				throw new Error("boom");
			});
			const knowledgeShutdown = step.runAsync("knowledge poller", async () => {
				events.push("knowledge poller");
			});
			step.run("terminals", () => events.push("terminals"));
			await Promise.all([
				step.runAsync("scheduler", () => Promise.reject(new Error("boom"))),
				step.runAsync("browser automation", async () => {
					events.push("browser automation");
				}),
				knowledgeShutdown,
			]);
			await step.runAsync("im-host", () => Promise.reject(new Error("boom")));
			await step.runAsync("local rpc server", async () => {
				events.push("local rpc server");
			});
			await step.runAsync("shared runtime", async () => {
				events.push("shared runtime");
			});
		});
		const exitCodes: number[] = [];

		await executeBeforeQuit({
			preventDefault: () => {},
			hideWindows: () => {},
			exit: (code) => exitCodes.push(code),
		});

		// knowledge poller 排在 terminals 之前：异步步骤在调用时就已开始，不等到被 await。
		expect(events).toEqual([
			"knowledge poller",
			"terminals",
			"browser automation",
			"local rpc server",
			"shared runtime",
		]);
		expect(failedSteps).toEqual([
			expect.stringContaining("ssh runtime"),
			expect.stringContaining("scheduler"),
			expect.stringContaining("im-host"),
		]);
		expect(exitCodes).toEqual([0]);
	});

	// 更新安装路径（updater.ts 的 prepareQuit）直接 await runQuitCleanup()：
	// 它 resolve，安装器交棒和最后的 app.exit(0) 才会执行。
	it("某一步抛错或 reject 只记一条带步骤名的日志，runQuitCleanup 照常 resolve", async () => {
		const logged: Array<[string, unknown]> = [];
		const ran: string[] = [];
		const syncFailure = new Error("sync step failed");
		const asyncFailure = new Error("async step failed");
		const thrownBeforePromise = new Error("threw before returning a promise");
		setQuitCleanup(async () => {
			const step = createQuitStepRunner({ error: (message, error) => logged.push([message, error]) });
			step.run("ssh runtime", () => {
				throw syncFailure;
			});
			await step.runAsync("remote access", () => Promise.reject(asyncFailure));
			// shutdownKnowledgePoller 这类返回 Promise 的普通函数，可能在拿到 Promise 之前就同步抛错。
			await step.runAsync("knowledge poller", () => {
				throw thrownBeforePromise;
			});
			step.run("terminals", () => ran.push("terminals"));
		});

		await expect(runQuitCleanup()).resolves.toBeUndefined();

		expect(ran).toEqual(["terminals"]);
		expect(logged).toEqual([
			[expect.stringContaining("ssh runtime"), syncFailure],
			[expect.stringContaining("remote access"), asyncFailure],
			[expect.stringContaining("knowledge poller"), thrownBeforePromise],
		]);
	});

	// 走到这里窗口已经隐藏、before-quit 已经 preventDefault；不 exit 的话进程会一直留在后台。
	// 从托盘退出时托盘图标也已销毁，Windows/Linux 上用户就看不到它还在运行。
	it("清理整体 reject 时记下错误并照常 exit(0)", async () => {
		const failure = new Error("cleanup crashed");
		setQuitCleanup(async () => {
			throw failure;
		});
		const reported: unknown[] = [];
		const exitCodes: number[] = [];

		await executeBeforeQuit({
			preventDefault: () => {},
			hideWindows: () => {},
			exit: (code) => exitCodes.push(code),
			onCleanupError: (error) => reported.push(error),
		});

		expect(reported).toEqual([failure]);
		expect(exitCodes).toEqual([0]);
	});
});
