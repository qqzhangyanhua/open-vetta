import { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { IpcRenderer, WebUtils } from "electron";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type RendererListener = (event: unknown, ...args: unknown[]) => void;

const fake = await vi.hoisted(async () => {
	const { mkdirSync, mkdtempSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join: joinPath } = await import("node:path");
	const root = mkdtempSync(joinPath(tmpdir(), "vetta-fs-ipc-test-"));
	mkdirSync(joinPath(root, "alpha"));
	mkdirSync(joinPath(root, ".hidden"));
	return {
		root,
		handlers: new Map<string, MainHandler>(),
		windowBroadcasts: [] as Array<{ channel: string; args: unknown[] }>,
		clipboardText: "",
		allowedRoots: [] as string[],
		fsCalls: [] as Array<[string, ...unknown[]]>,
		remoteWatchStops: 0,
		remoteWatchCallbacks: new Map<string, () => void>(),
		configState: {
			schemaVersion: 2,
			projects: [{ path: "/work/app", name: "app" }],
			archivedProjects: [],
			workspacePath: "/work",
			notificationPreferences: { enabled: true, events: {} },
			proxy: { enabled: false, protocol: "http", host: "", port: 8080, username: "", password: "secret" },
			sshHosts: [{ id: "h1", host: "example.com" }],
		} as Record<string, unknown>,
		proxyRefreshed: 0,
		shortcutsNotified: [] as Array<Record<string, string>>,
		sandboxRechecked: 0,
		modelsChangedListeners: new Set<(providerIds: readonly string[]) => void>(),
		modelsReplaced: [] as unknown[],
		oauthLogouts: [] as string[],
		oauthCancelled: 0,
		mcpReplaced: [] as unknown[],
		mcpBrowserLogins: [] as unknown[],
		mcpDeviceLogins: [] as unknown[],
		mcpLogouts: [] as string[],
		mcpSetupCalls: [] as Array<[string, ...unknown[]]>,
	};
});

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Duplicate handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
	BrowserWindow: {
		getAllWindows: () => [
			{
				isDestroyed: () => false,
				webContents: {
					send: (channel: string, ...args: unknown[]) => {
						fake.windowBroadcasts.push({ channel, args });
					},
				},
			},
		],
		fromWebContents: () => null,
	},
	clipboard: {
		writeText: (text: string) => {
			fake.clipboardText = text;
		},
		readText: () => fake.clipboardText,
		clear: () => {
			fake.clipboardText = "";
		},
	},
}));

vi.mock("@vetta/runtime-node/sandbox", () => ({
	checkSandboxUserDirectory: async (path: string) => (path === "/bad" ? { reason: "not-found" } : null),
}));

vi.mock("../config/desktop-config-store.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../config/desktop-config-store.js")>();
	return {
		...actual,
		readDesktopConfig: async () => fake.configState,
		updateDesktopConfig: async (updater: (current: Record<string, unknown>) => Record<string, unknown>) => {
			fake.configState = updater(fake.configState);
			return fake.configState;
		},
	};
});

vi.mock("../external-sessions/detect-external-session-directories.js", () => ({
	detectExternalSessionDirectory: () => undefined,
}));
vi.mock("../external-sessions/grok-session-locator.js", () => ({
	detectGrokSessionsDirectory: () => ({ path: undefined }),
	resolveDefaultExternalSessionDirectory: (id: string) => `/default/${id}`,
}));

vi.mock("../filesystem/filesystem-service.js", () => ({
	allowProjectRoot: (root: string) => {
		fake.allowedRoots.push(root);
	},
	assertPathReadableForPreview: () => {},
	readFilesystemDirectory: async (dirPath: string) => {
		fake.fsCalls.push(["readDir", dirPath]);
		return [{ name: "a.ts", path: `${dirPath}/a.ts`, isDirectory: false, size: 12, modifiedAt: 100 }];
	},
	readFilesystemFile: async (filePath: string) => {
		fake.fsCalls.push(["readFile", filePath]);
		return { content: "hi", encoding: "utf8" as const };
	},
	readTextPreviewFile: async (filePath: string) => {
		fake.fsCalls.push(["readTextPreview", filePath]);
		return { status: "text" as const, content: "preview", size: 7 };
	},
	readEditableTextFile: async (filePath: string) => {
		fake.fsCalls.push(["readEditableText", filePath]);
		return { content: "edit", revision: "rev-1", hasBom: false, lineEnding: "lf" as const, size: 4, modifiedAt: 10 };
	},
	saveEditableTextFile: async (filePath: string, content: string, options: unknown) => {
		fake.fsCalls.push(["saveEditableText", filePath, content, options]);
		return { status: "saved" as const, revision: "rev-2", size: content.length, modifiedAt: 20 };
	},
	writeFilesystemFile: async (filePath: string, content: string, encoding: string) => {
		fake.fsCalls.push(["writeFile", filePath, content, encoding]);
	},
	statFilesystemPath: async (filePath: string) => {
		fake.fsCalls.push(["stat", filePath]);
		return { size: 5, modifiedAt: 100, createdAt: 50 };
	},
	renameFilesystemPath: async (oldPath: string, newPath: string) => {
		fake.fsCalls.push(["rename", oldPath, newPath]);
	},
	deleteFilesystemPath: async (targetPath: string) => {
		fake.fsCalls.push(["delete", targetPath]);
	},
	moveFilesystemPath: async (sourcePath: string, destDir: string) => {
		fake.fsCalls.push(["move", sourcePath, destDir]);
	},
	createFilesystemEntry: async (parentDirectory: string, name: string, kind: string) => {
		fake.fsCalls.push(["createEntry", parentDirectory, name, kind]);
		return { name, path: `${parentDirectory}/${name}`, isDirectory: kind === "directory", size: 0, modifiedAt: 1 };
	},
	createFilesystemDirectory: async (dirPath: string) => {
		fake.fsCalls.push(["createDirectory", dirPath]);
	},
	listFilesystemFilesRecursive: async (rootPath: string, options: unknown) => {
		fake.fsCalls.push(["listFilesRecursive", rootPath, options]);
		return [{ name: "a.ts", path: `${rootPath}/a.ts`, relPath: "a.ts" }];
	},
}));

vi.mock("../filesystem/preview-consent.js", () => ({
	needsPreviewConsent: (filePath: string) => filePath.startsWith("/outside"),
	requestPreviewConsent: async (filePath: string) => filePath === "/outside/ok.txt",
}));

vi.mock("../filesystem/preview-consent-dialog.js", () => ({
	confirmPreviewConsent: async () => true,
}));

vi.mock("../filesystem/remote-directory-watch.js", () => ({
	watchRemoteDirectory: (uri: string, onChange: () => void) => {
		fake.remoteWatchCallbacks.set(uri, onChange);
		return () => {
			fake.remoteWatchStops += 1;
			fake.remoteWatchCallbacks.delete(uri);
		};
	},
}));

vi.mock("../mcp/mcp-settings-service.js", () => ({
	getDesktopMcpSettingsService: () => ({
		getConfig: async () => ({
			mcpServers: {
				notion: { type: "http" as const, url: "https://mcp.notion.example" },
				github: {
					type: "http" as const,
					url: "https://mcp.github.example",
					oauthClientId: "cid-1",
					oauthDeviceFlow: true,
					oauthScopes: "repo",
				},
			},
		}),
		replaceConfig: async (config: unknown) => {
			fake.mcpReplaced.push(config);
		},
	}),
	readMcpConfig: async () => ({ mcpServers: {} }),
	writeMcpConfig: async () => {},
}));

vi.mock("../mcp/mcp-oauth-service.js", () => ({
	getDesktopMcpOAuthService: () => ({
		loginBrowser: async (opts: unknown) => {
			fake.mcpBrowserLogins.push(opts);
		},
		loginDevice: async (opts: unknown) => {
			fake.mcpDeviceLogins.push(opts);
		},
		logout: (name: string) => {
			fake.mcpLogouts.push(name);
		},
		hasAuth: (name: string) => name === "notion",
	}),
}));

vi.mock("../mcp/mcp-setup-login-service.js", () => ({
	getDesktopMcpSetupLoginService: () => ({
		getStatus: async (name: string) => {
			fake.mcpSetupCalls.push(["status", name]);
			return { state: "unauthenticated" as const };
		},
		start: async (name: string, requestId: string) => {
			fake.mcpSetupCalls.push(["start", name, requestId]);
			return { state: "qr_code" as const, image: "data:image/png;base64,AA==", expiresInSeconds: 60 };
		},
		cancel: (requestId: string) => {
			fake.mcpSetupCalls.push(["cancel", requestId]);
		},
		clear: async (name: string) => {
			fake.mcpSetupCalls.push(["clear", name]);
			return { state: "unauthenticated" as const };
		},
		cancelAll: async () => {},
	}),
}));

vi.mock("../mcp/mcp-tools-service.js", () => ({
	getDesktopMcpToolsService: () => ({
		list: async (serverName: string, cwd?: string) => [{ name: `${serverName}:${cwd ?? "global"}` }],
	}),
	listDesktopReferenceableMcpServers: async (cwd?: string) => [
		{ name: `ref:${cwd ?? "global"}`, origin: "global" as const, disabled: false },
	],
}));

vi.mock("../models/fetch-models.js", () => ({
	fetchProviderModels: async (name: string) => ({ models: [{ id: `${name}-model` }] }),
}));
vi.mock("../models/lookup-model-metadata.js", () => ({
	lookupModelMetadata: (id: string) => ({ provider: "openai", modelId: id }),
}));
vi.mock("../models/model-diagnostics.js", () => ({
	getDesktopModelsDiagnostics: () => ({
		availableModelCount: 2,
		configuredProviderCount: 1,
		enabledProviderCount: 1,
		issues: [],
	}),
}));
vi.mock("../models/model-settings-host.js", () => ({
	getDesktopModelSettingsService: () => ({
		getRendererConfig: async () => ({ providers: {} }),
		replaceConfig: async (config: unknown) => {
			fake.modelsReplaced.push(config);
		},
		getProviderApiKey: async (id: string) => (id === "openai" ? "sk-secret-key" : undefined),
	}),
	onDesktopModelSettingsChanged: (listener: (providerIds: readonly string[]) => void) => {
		fake.modelsChangedListeners.add(listener);
		return () => fake.modelsChangedListeners.delete(listener);
	},
}));
vi.mock("../models/probe.js", () => ({
	probeModelProvider: async (ref: { provider: string; model: string }) => ({
		ok: true,
		message: `${ref.provider}/${ref.model}`,
	}),
}));
vi.mock("../models/provider-oauth-host.js", () => ({
	getDesktopProviderOAuthService: () => ({
		login: async (providerId: string, opts: { onDeviceCode: (info: { url: string; userCode: string }) => void }) => {
			opts.onDeviceCode({ url: "https://oauth.example", userCode: "ABCD-1234" });
			return { ok: providerId === "grok" };
		},
		logout: async (providerId: string) => {
			fake.oauthLogouts.push(providerId);
		},
		status: () => ({ grok: true }),
		cancel: () => {
			fake.oauthCancelled += 1;
		},
	}),
}));
vi.mock("../proxy/proxy-host.js", () => ({
	refreshDesktopProxy: async () => {
		fake.proxyRefreshed += 1;
	},
}));
vi.mock("../sandbox/capability.js", () => ({
	getSandboxCapability: () => ({ status: "available", backend: "macos-seatbelt", platform: "darwin" }),
	getLinuxSandboxCapability: () => ({ status: "unknown", backend: null }),
	recheckSandboxCapability: async () => {
		fake.sandboxRechecked += 1;
	},
}));
vi.mock("../shortcuts/shortcut-service.js", () => ({
	getDesktopShortcutService: () => ({
		notifyBindingsChanged: (bindings: Record<string, string>) => {
			fake.shortcutsNotified.push(bindings);
		},
	}),
}));

import { disposeAllRemoteDirectoryWatchers, registerFsIpc } from "./fs.js";

function connectRenderer() {
	const listeners = new Map<string, Set<RendererListener>>();
	const senderEvents = new EventEmitter();
	const sender = Object.assign(senderEvents, {
		id: 7,
		isDestroyed: () => false,
		send: (channel: string, ...args: unknown[]) => {
			for (const listener of listeners.get(channel) ?? []) listener({}, ...args);
		},
	});
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({ sender }, ...args);
	};
	const ipc = {
		invoke,
		on: (channel: string, listener: RendererListener) => {
			let set = listeners.get(channel);
			if (!set) {
				set = new Set();
				listeners.set(channel, set);
			}
			set.add(listener);
		},
		removeListener: (channel: string, listener: RendererListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;
	const emitFromMain = (channel: string, ...args: unknown[]) => {
		for (const listener of listeners.get(channel) ?? []) listener({}, ...args);
	};
	return { api: createSystemApi(ipc, {} as WebUtils), invoke, emitFromMain };
}

describe("fs / config / models / mcp preload/main IPC contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.windowBroadcasts = [];
		fake.clipboardText = "";
		fake.allowedRoots = [];
		fake.fsCalls = [];
		fake.remoteWatchStops = 0;
		fake.remoteWatchCallbacks.clear();
		fake.proxyRefreshed = 0;
		fake.shortcutsNotified = [];
		fake.sandboxRechecked = 0;
		fake.modelsChangedListeners.clear();
		fake.modelsReplaced = [];
		fake.oauthLogouts = [];
		fake.oauthCancelled = 0;
		fake.mcpReplaced = [];
		fake.mcpBrowserLogins = [];
		fake.mcpDeviceLogins = [];
		fake.mcpLogouts = [];
		fake.mcpSetupCalls = [];
		dispose = registerFsIpc();
	});

	afterEach(() => {
		dispose();
	});

	afterAll(() => {
		rmSync(fake.root, { recursive: true, force: true });
	});

	it("routes filesystem operations, directory listings, and remote watchers through preload", async () => {
		const { api, emitFromMain } = connectRenderer();

		await expect(api.fs.readDir("/work")).resolves.toHaveLength(1);
		await expect(api.fs.readFile("/work/a.ts")).resolves.toEqual({ content: "hi", encoding: "utf8" });
		await expect(api.fs.readTextPreviewFile("/work/a.ts")).resolves.toEqual({
			status: "text",
			content: "preview",
			size: 7,
		});
		await expect(api.fs.needsPreviewConsent("/outside/a.txt")).resolves.toBe(true);
		await expect(api.fs.requestPreviewConsent("/outside/ok.txt")).resolves.toBe(true);
		await expect(api.fs.readEditableTextFile("/work/a.ts")).resolves.toMatchObject({ revision: "rev-1" });
		await expect(
			api.fs.saveEditableTextFile("/work/a.ts", "next", { expectedRevision: "rev-1", force: true }),
		).resolves.toMatchObject({ status: "saved", revision: "rev-2" });
		await api.fs.writeFile("/work/b.bin", "AA==", "base64");
		await expect(api.fs.stat("/work/a.ts")).resolves.toEqual({ size: 5, modifiedAt: 100, createdAt: 50 });
		await api.fs.rename("/work/a.ts", "/work/b.ts");
		await api.fs.delete("/work/b.ts");
		await api.fs.move("/work/c.ts", "/work/sub");
		await expect(api.fs.createEntry("/work", "new.ts", "file")).resolves.toMatchObject({ name: "new.ts" });
		await api.fs.createDirectory("/work/sub");
		await expect(api.fs.listFilesRecursive("/work", { includeDirectories: true })).resolves.toHaveLength(1);

		const subDirs = await api.fs.listSubDirs(fake.root);
		expect(subDirs.map((entry) => entry.name)).toEqual(["alpha"]);
		expect(fake.allowedRoots).toContain(join(fake.root, "alpha"));

		const remoteUri = "ssh://demo-host/workspace";
		await api.fs.watchDir(remoteUri);
		fake.remoteWatchCallbacks.get(remoteUri)?.();
		expect(fake.windowBroadcasts).toContainEqual({ channel: "vetta:fs:dir-changed", args: [remoteUri] });

		const dirChanges: string[] = [];
		const off = api.fs.onDirChanged((dir) => dirChanges.push(dir));
		emitFromMain("vetta:fs:dir-changed", remoteUri);
		expect(dirChanges).toEqual([remoteUri]);
		off();

		await api.fs.unwatchDir(remoteUri);
		expect(fake.remoteWatchStops).toBe(1);

		await api.fs.watchDir(remoteUri);
		disposeAllRemoteDirectoryWatchers();
		expect(fake.remoteWatchStops).toBe(2);
	});

	it("routes config, models, OAuth, and MCP channels through preload", async () => {
		const { api } = connectRenderer();

		const config = await api.config.get();
		expect(config.proxy).toMatchObject({ passwordConfigured: true });
		expect(fake.allowedRoots).toContain("/work/app");

		await api.config.set({
			debugMode: true,
			shortcuts: { bindings: { "new-session": "mod+shift+n" } },
			proxy: { enabled: true },
		});
		expect(fake.configState.sshHosts).toEqual([{ id: "h1", host: "example.com" }]);
		expect(fake.shortcutsNotified).toEqual([{ "new-session": "mod+shift+n" }]);
		expect(fake.proxyRefreshed).toBe(1);

		await expect(api.config.checkSandboxDirectory("/bad")).resolves.toEqual({ reason: "not-found" });
		await api.config.recheckSandbox();
		expect(fake.sandboxRechecked).toBe(1);

		await expect(api.models.get()).resolves.toEqual({ providers: {} });
		await api.models.set({ providers: {} });
		expect(fake.modelsReplaced).toHaveLength(1);
		await expect(api.models.getDiagnostics()).resolves.toMatchObject({ availableModelCount: 2 });
		await expect(api.models.copyApiKey("openai")).resolves.toBe(true);
		expect(fake.clipboardText).toBe("sk-secret-key");
		await expect(api.models.probe({ provider: "openai", model: "gpt-4o" })).resolves.toEqual({
			ok: true,
			message: "openai/gpt-4o",
		});
		await expect(api.models.fetchProviderModels("openai")).resolves.toEqual({ models: [{ id: "openai-model" }] });
		await expect(api.models.lookupModelMetadata("gpt-4o")).resolves.toEqual({
			provider: "openai",
			modelId: "gpt-4o",
		});

		const deviceCodes: Array<{ url: string; userCode: string }> = [];
		const offDevice = api.models.onOAuthDevice((info) => deviceCodes.push(info));
		await expect(api.models.loginOAuth("grok")).resolves.toEqual({ ok: true });
		expect(deviceCodes).toEqual([{ url: "https://oauth.example", userCode: "ABCD-1234" }]);
		offDevice();

		await api.models.logoutOAuth("grok");
		expect(fake.oauthLogouts).toEqual(["grok"]);
		await expect(api.models.oauthStatus()).resolves.toEqual({ grok: true });
		await api.models.cancelOAuth();
		expect(fake.oauthCancelled).toBe(1);

		for (const listener of fake.modelsChangedListeners) listener(["openai"]);
		expect(fake.windowBroadcasts).toContainEqual({
			channel: "vetta:models:changed",
			args: [{ providerIds: ["openai"] }],
		});

		await expect(api.mcp.listTools("notion", " /work ")).resolves.toEqual([{ name: "notion:/work" }]);
		await expect(api.mcp.listReferenceable("/work")).resolves.toEqual([
			{ name: "ref:/work", origin: "global", disabled: false },
		]);
		await expect(api.mcp.get()).resolves.toMatchObject({ mcpServers: { notion: { type: "http" } } });
		await api.mcp.set({ mcpServers: {} });
		expect(fake.mcpReplaced).toHaveLength(1);
		await api.mcp.login("notion");
		await api.mcp.login("github");
		expect(fake.mcpBrowserLogins).toHaveLength(1);
		expect(fake.mcpDeviceLogins).toHaveLength(1);
		await api.mcp.logout("notion");
		expect(fake.mcpLogouts).toEqual(["notion"]);
		await expect(api.mcp.hasAuth("notion")).resolves.toBe(true);
		await expect(api.mcp.authStatus(["notion", "github"])).resolves.toEqual({ notion: true, github: false });
		await expect(api.mcp.getSetupLoginStatus("notion")).resolves.toEqual({ state: "unauthenticated" });
		await expect(api.mcp.startSetupLogin("notion", "req-1")).resolves.toMatchObject({ state: "qr_code" });
		await api.mcp.cancelSetupLogin("req-1");
		await expect(api.mcp.clearSetupLogin("notion")).resolves.toEqual({ state: "unauthenticated" });
		expect(fake.mcpSetupCalls).toEqual([
			["status", "notion"],
			["start", "notion", "req-1"],
			["cancel", "req-1"],
			["clear", "notion"],
		]);
	});

	it("validates invalid arguments and cleanly removes and re-registers all handlers", async () => {
		const { invoke } = connectRenderer();

		await expect(invoke("vetta:fs:read-dir", "")).rejects.toThrow("Invalid dirPath");
		await expect(invoke("vetta:fs:create-entry", "/work", "a", "symlink")).rejects.toThrow("Invalid kind");
		await expect(invoke("vetta:config:set", null)).rejects.toThrow("Invalid config");
		await expect(invoke("vetta:models:set", "bad")).rejects.toThrow("Invalid models config");
		await expect(invoke("vetta:mcp:list-tools", "  ")).rejects.toThrow("Invalid server name");

		dispose();
		expect(fake.handlers.size).toBe(0);
		expect(fake.modelsChangedListeners.size).toBe(0);

		dispose = registerFsIpc();
		expect(fake.handlers.size).toBe(45);
	});
});
