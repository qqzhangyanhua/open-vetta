import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginPackageOpenService } from "../plugins/plugin-package-open-service.js";
import {
	registerOpenFileHandler,
	registerOpenUrlHandler,
	registerProtocolClient,
	registerSecondInstanceHandler,
} from "./launch-requests.js";

type Listener = (...args: unknown[]) => void;

const mocks = vi.hoisted(() => {
	const listeners = new Map<string, (...args: unknown[]) => void>();
	return {
		listeners,
		app: {
			isPackaged: true,
			on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
				listeners.set(event, listener);
			}),
			isDefaultProtocolClient: vi.fn(() => false),
			setAsDefaultProtocolClient: vi.fn(),
			focus: vi.fn(),
		},
		getMainWindow: vi.fn(),
		showMainWindow: vi.fn(),
	};
});

vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("../window-manager.js", () => ({
	getMainWindow: mocks.getMainWindow,
	showMainWindow: mocks.showMainWindow,
}));

const platform = process.platform;

function listener(event: string): Listener {
	const registered = mocks.listeners.get(event);
	if (!registered) throw new Error(`no ${event} listener`);
	return registered;
}

function fakeWindow() {
	return { isMinimized: vi.fn(() => true), restore: vi.fn(), focus: vi.fn() };
}

function fakeOpenService(accepts: boolean) {
	const service = { enqueue: vi.fn(() => accepts), enqueueFromArgv: vi.fn() };
	return { service, typed: service as unknown as PluginPackageOpenService };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.listeners.clear();
	mocks.app.isPackaged = true;
	mocks.app.isDefaultProtocolClient.mockReturnValue(false);
});

afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
});

describe("registerProtocolClient", () => {
	it("CLI 模式不碰系统的协议注册", () => {
		registerProtocolClient({ isCliMode: true, devMainEntryPath: "/dev/main.js" });
		expect(mocks.app.isDefaultProtocolClient).not.toHaveBeenCalled();
		expect(mocks.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
	});

	it("打包版只在尚未注册时把 vetta:// 设为默认", () => {
		registerProtocolClient({ isCliMode: false, devMainEntryPath: "/dev/main.js" });
		expect(mocks.app.setAsDefaultProtocolClient).toHaveBeenCalledWith("vetta");

		mocks.app.setAsDefaultProtocolClient.mockClear();
		mocks.app.isDefaultProtocolClient.mockReturnValue(true);
		registerProtocolClient({ isCliMode: false, devMainEntryPath: "/dev/main.js" });
		expect(mocks.app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
	});

	it("Windows 开发态注册时带上 electron 可执行文件与 main 入口", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		mocks.app.isPackaged = false;
		registerProtocolClient({ isCliMode: false, devMainEntryPath: "/dev/main.js" });
		expect(mocks.app.isDefaultProtocolClient).toHaveBeenCalledWith("vetta", process.execPath, ["/dev/main.js"]);
		expect(mocks.app.setAsDefaultProtocolClient).toHaveBeenCalledWith("vetta", process.execPath, ["/dev/main.js"]);
	});
});

describe("launch request handlers", () => {
	it("open-url 拦下系统默认处理，并把最小化的主窗口恢复到前台", () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const win = fakeWindow();
		mocks.getMainWindow.mockReturnValue(win);
		registerOpenUrlHandler();

		const event = { preventDefault: vi.fn() };
		listener("open-url")(event, "vetta://pair/abc");

		expect(event.preventDefault).toHaveBeenCalledOnce();
		expect(win.restore).toHaveBeenCalledOnce();
		expect(mocks.app.focus).toHaveBeenCalledWith({ steal: true });
		expect(win.focus).toHaveBeenCalledOnce();
	});

	it("open-file 只拦截插件包打开服务接下的文件", () => {
		const accepted = fakeOpenService(true);
		registerOpenFileHandler(accepted.typed);
		const acceptedEvent = { preventDefault: vi.fn() };
		listener("open-file")(acceptedEvent, "/tmp/a.vetta-plugin");
		expect(accepted.service.enqueue).toHaveBeenCalledWith("/tmp/a.vetta-plugin");
		expect(acceptedEvent.preventDefault).toHaveBeenCalledOnce();

		registerOpenFileHandler(fakeOpenService(false).typed);
		const rejectedEvent = { preventDefault: vi.fn() };
		listener("open-file")(rejectedEvent, "/tmp/readme.md");
		expect(rejectedEvent.preventDefault).not.toHaveBeenCalled();

		registerOpenFileHandler(undefined);
		const cliEvent = { preventDefault: vi.fn() };
		listener("open-file")(cliEvent, "/tmp/a.vetta-plugin");
		expect(cliEvent.preventDefault).not.toHaveBeenCalled();
	});

	it("第二个实例转交深链与插件包参数，并显示主窗口", () => {
		const win = fakeWindow();
		mocks.getMainWindow.mockReturnValue(win);
		const { service, typed } = fakeOpenService(true);
		registerSecondInstanceHandler(typed);

		const argv = ["Vetta.exe", "vetta://pair/abc", "C:\\a.vetta-plugin"];
		listener("second-instance")({}, argv);

		expect(win.focus).toHaveBeenCalledOnce();
		expect(service.enqueueFromArgv).toHaveBeenCalledWith(argv);
		expect(mocks.showMainWindow).toHaveBeenCalledOnce();
	});
});
