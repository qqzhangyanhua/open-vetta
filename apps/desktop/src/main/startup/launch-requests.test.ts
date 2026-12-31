import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginPackageOpenService } from "../plugins/plugin-package-open-service.js";
import {
	registerOpenFileHandler,
	registerOpenUrlHandler,
	registerProtocolClient,
	registerSecondInstanceHandler,
} from "./launch-requests.js";

type Listener = (...args: unknown[]) => void;

const fake = vi.hoisted(() => {
	const events: unknown[][] = [];
	const listeners = new Map<string, (...args: unknown[]) => void>();
	const state = { isDefaultProtocolClient: false, mainWindow: null as unknown };
	return {
		events,
		listeners,
		state,
		app: {
			isPackaged: true,
			on: (event: string, listener: (...args: unknown[]) => void) => {
				listeners.set(event, listener);
			},
			isDefaultProtocolClient: (...args: unknown[]) => {
				events.push(["isDefaultProtocolClient", ...args]);
				return state.isDefaultProtocolClient;
			},
			setAsDefaultProtocolClient: (...args: unknown[]) => {
				events.push(["setAsDefaultProtocolClient", ...args]);
				return true;
			},
			focus: (options: unknown) => {
				events.push(["app.focus", options]);
			},
		},
	};
});

vi.mock("electron", () => ({ app: fake.app }));
vi.mock("../window-manager.js", () => ({
	getMainWindow: () => fake.state.mainWindow,
	showMainWindow: () => fake.events.push(["showMainWindow"]),
}));

const platform = process.platform;

function listener(event: string): Listener {
	const registered = fake.listeners.get(event);
	if (!registered) throw new Error(`no ${event} listener`);
	return registered;
}

function fakeWindow() {
	return {
		isMinimized: () => true,
		restore: () => fake.events.push(["win.restore"]),
		focus: () => fake.events.push(["win.focus"]),
	};
}

function launchEvent() {
	return { preventDefault: () => fake.events.push(["preventDefault"]) };
}

function fakeOpenService(accepts: boolean): PluginPackageOpenService {
	return {
		enqueue: (filePath: string) => {
			fake.events.push(["enqueue", filePath]);
			return accepts;
		},
		enqueueFromArgv: (argv: readonly string[]) => {
			fake.events.push(["enqueueFromArgv", argv]);
		},
	} as unknown as PluginPackageOpenService;
}

/** 取出并清空目前记下的事件。 */
function drain(): unknown[][] {
	return fake.events.splice(0);
}

beforeEach(() => {
	fake.events.length = 0;
	fake.listeners.clear();
	fake.app.isPackaged = true;
	fake.state.isDefaultProtocolClient = false;
	fake.state.mainWindow = null;
});

afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
});

describe("registerProtocolClient", () => {
	it("CLI 模式不碰系统的协议注册", () => {
		registerProtocolClient({ isCliMode: true, devMainEntryPath: "/dev/main.js" });

		expect(drain()).toEqual([]);
	});

	it("打包版只在尚未注册时把 vetta:// 设为默认", () => {
		registerProtocolClient({ isCliMode: false, devMainEntryPath: "/dev/main.js" });
		expect(drain()).toEqual([
			["isDefaultProtocolClient", "vetta"],
			["setAsDefaultProtocolClient", "vetta"],
		]);

		fake.state.isDefaultProtocolClient = true;
		registerProtocolClient({ isCliMode: false, devMainEntryPath: "/dev/main.js" });
		expect(drain()).toEqual([["isDefaultProtocolClient", "vetta"]]);
	});

	it("Windows 开发态注册时带上 electron 可执行文件与 main 入口", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		fake.app.isPackaged = false;

		registerProtocolClient({ isCliMode: false, devMainEntryPath: "/dev/main.js" });

		expect(drain()).toEqual([
			["isDefaultProtocolClient", "vetta", process.execPath, ["/dev/main.js"]],
			["setAsDefaultProtocolClient", "vetta", process.execPath, ["/dev/main.js"]],
		]);
	});
});

describe("launch request handlers", () => {
	it("open-url 拦下系统默认处理，并把最小化的主窗口恢复到前台", () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		fake.state.mainWindow = fakeWindow();
		registerOpenUrlHandler();

		listener("open-url")(launchEvent(), "vetta://pair/abc");

		expect(drain()).toEqual([["preventDefault"], ["win.restore"], ["app.focus", { steal: true }], ["win.focus"]]);
	});

	it("open-file 只拦截插件包打开服务接下的文件", () => {
		registerOpenFileHandler(fakeOpenService(true));
		listener("open-file")(launchEvent(), "/tmp/a.vetta-plugin");
		expect(drain()).toEqual([["enqueue", "/tmp/a.vetta-plugin"], ["preventDefault"]]);

		registerOpenFileHandler(fakeOpenService(false));
		listener("open-file")(launchEvent(), "/tmp/readme.md");
		expect(drain()).toEqual([["enqueue", "/tmp/readme.md"]]);

		registerOpenFileHandler(undefined);
		listener("open-file")(launchEvent(), "/tmp/a.vetta-plugin");
		expect(drain()).toEqual([]);
	});

	it("第二个实例转交深链与插件包参数，并显示主窗口", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		fake.state.mainWindow = fakeWindow();
		registerSecondInstanceHandler(fakeOpenService(true));
		const argv = ["Vetta.exe", "vetta://pair/abc", "C:\\a.vetta-plugin"];

		listener("second-instance")({}, argv);

		expect(drain()).toEqual([["win.restore"], ["win.focus"], ["enqueueFromArgv", argv], ["showMainWindow"]]);
	});
});
