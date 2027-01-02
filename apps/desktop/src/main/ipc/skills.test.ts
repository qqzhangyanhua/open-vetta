import { rmSync } from "node:fs";
import { join } from "node:path";
import type { IpcRenderer, WebUtils } from "electron";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type RendererListener = (event: unknown, ...args: unknown[]) => void;

const fake = await vi.hoisted(async () => {
	const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join: joinPath } = await import("node:path");
	const root = mkdtempSync(joinPath(tmpdir(), "vetta-skills-ipc-test-"));
	const skillsDir = joinPath(root, "skills");
	const builtinDir = joinPath(root, "builtin", "alpha-builtin");
	mkdirSync(joinPath(skillsDir, "my-skill"), { recursive: true });
	writeFileSync(joinPath(skillsDir, "my-skill", "SKILL.md"), "---\nname: my-skill\ndescription: demo\n---\n", "utf8");
	mkdirSync(builtinDir, { recursive: true });
	writeFileSync(joinPath(builtinDir, "SKILL.md"), "---\nname: alpha-builtin\ndescription: builtin\n---\n", "utf8");
	return {
		root,
		skillsDir,
		builtinDir,
		pluginSkillsDir: joinPath(root, "plugin-skills"),
		handlers: new Map<string, MainHandler>(),
		allowedRoots: [] as string[],
		listCwds: [] as Array<string | undefined>,
		uninstalled: [] as string[],
		toggled: [] as string[],
		swarmReads: [] as string[],
		swarmPreviews: [] as unknown[],
		swarmCreates: [] as unknown[],
		swarmUpdates: [] as Array<{ name: string; patch: Record<string, unknown> }>,
		convertedToRegular: [] as string[],
		convertedFromRegular: [] as string[],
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
}));

vi.mock("../abilities/ability-ledger.js", () => ({
	recordAbilityInstall: () => {},
}));

vi.mock("../builtin-skills.js", () => ({
	getBuiltinSkillPaths: () => [fake.builtinDir],
}));

vi.mock("../i18n/index.js", () => ({
	mainT: (key: string) => key,
}));

vi.mock("../plugins/plugin-catalog.js", () => ({
	pluginAgentContributionService: {
		buildRuntimeConfig: () => ({
			skillPathContributions: [{ paths: [fake.pluginSkillsDir] }],
		}),
	},
}));

vi.mock("../skills/skill-service.js", () => ({
	getDesktopSkillService: () => ({
		list: async (cwd?: string) => {
			fake.listCwds.push(cwd);
			return [{ name: "my-skill", description: "demo", source: "user", type: "skill" as const }];
		},
		uninstall: async (name: string) => {
			fake.uninstalled.push(name);
		},
		toggle: (name: string) => {
			fake.toggled.push(name);
			return { name, enabled: false };
		},
		getManifest: () => ({
			"my-skill": {
				name: "my-skill",
				version: "1.0.0",
				installedAt: "2026-01-01T00:00:00.000Z",
				source: "custom" as const,
				enabled: true,
				type: "skill" as const,
				description: "demo",
			},
		}),
	}),
	getSkillBaseDir: () => fake.skillsDir,
	readSkillsManifest: () => ({}),
	recordSkillResourceEvent: () => {},
	writeSkillsManifest: () => {},
}));

vi.mock("../skills/swarm-skill-service.js", () => ({
	readSwarmSkill: (name: string) => {
		fake.swarmReads.push(name);
		return { name, description: "swarm", color: 1, body: "body", content: "---\n---\nbody", builtin: false };
	},
	previewSwarmSkillWrite: (request: unknown) => {
		fake.swarmPreviews.push(request);
		return { name: "swarm-a", before: null, after: "content", color: 2 };
	},
	createSwarmSkill: (input: unknown) => {
		fake.swarmCreates.push(input);
		return { name: "swarm-a", description: "desc", color: 2, body: "body", content: "content", builtin: false };
	},
	updateSwarmSkill: (name: string, patch: Record<string, unknown>) => {
		fake.swarmUpdates.push({ name, patch });
		return { name, description: "updated", color: 3, body: "new", content: "updated", builtin: false };
	},
	convertSwarmSkillToRegular: async (name: string) => {
		fake.convertedToRegular.push(name);
	},
	convertRegularSkillToSwarm: async (name: string) => {
		fake.convertedFromRegular.push(name);
	},
}));

vi.mock("./fs.js", () => ({
	allowProjectRoot: (root: string) => {
		fake.allowedRoots.push(root);
	},
}));

import { registerSkillsIpc } from "./skills.js";

function connectRenderer() {
	const listeners = new Map<string, Set<RendererListener>>();
	const invokedChannels: string[] = [];
	const invoke = async (channel: string, ...args: unknown[]) => {
		invokedChannels.push(channel);
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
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
	const emit = (channel: string, ...args: unknown[]) => {
		for (const listener of listeners.get(channel) ?? []) listener({}, ...args);
	};
	return { api: createSystemApi(ipc, {} as WebUtils).skills, invoke, emit, invokedChannels };
}

describe("skills preload/main IPC contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.allowedRoots = [];
		fake.listCwds = [];
		fake.uninstalled = [];
		fake.toggled = [];
		fake.swarmReads = [];
		fake.swarmPreviews = [];
		fake.swarmCreates = [];
		fake.swarmUpdates = [];
		fake.convertedToRegular = [];
		fake.convertedFromRegular = [];
		dispose = registerSkillsIpc();
	});

	afterEach(() => {
		dispose();
	});

	afterAll(() => {
		rmSync(fake.root, { recursive: true, force: true });
	});

	it("routes list, manifest, skill-md lookup, toggle, uninstall, and market deprecation through preload", async () => {
		const { api, invokedChannels } = connectRenderer();

		await expect(api.list("/work/project")).resolves.toEqual([
			{ name: "my-skill", description: "demo", source: "user", type: "skill" },
		]);
		await api.list("   ");
		expect(fake.listCwds).toEqual(["/work/project", undefined]);
		expect(fake.allowedRoots).toContain(join(fake.root, "plugin-skills"));

		await expect(api.getMarketManifest()).resolves.toMatchObject({
			"my-skill": { name: "my-skill", source: "custom", enabled: true },
		});
		await expect(api.getSkillMdPath("my-skill", "skill")).resolves.toBe(join(fake.skillsDir, "my-skill", "SKILL.md"));
		await expect(api.getSkillMdPath("alpha-builtin", "skill")).resolves.toBe(join(fake.builtinDir, "SKILL.md"));
		await expect(api.getSkillMdPath("missing-skill", "skill")).rejects.toThrow("SKILL.md 不存在");

		await api.toggle("my-skill");
		await api.uninstall("my-skill", "skill");
		expect(fake.toggled).toEqual(["my-skill"]);
		expect(fake.uninstalled).toEqual(["my-skill"]);

		await expect(api.installFromMarketSlug("skill", "demo-slug")).rejects.toThrow("官方能力市场已下线");

		expect(invokedChannels).toEqual([
			"vetta:skills:list",
			"vetta:skills:list",
			"vetta:skills:get-market-manifest",
			"vetta:skills:get-skill-md-path",
			"vetta:skills:get-skill-md-path",
			"vetta:skills:get-skill-md-path",
			"vetta:skills:toggle",
			"vetta:skills:uninstall",
			"vetta:skills:install-from-market-slug",
		]);
	});

	it("routes swarm skill CRUD, preview, conversion, and change events through preload", async () => {
		const { api, emit } = connectRenderer();

		await expect(api.readSwarm("swarm-a")).resolves.toMatchObject({ name: "swarm-a", color: 1 });
		await expect(
			api.previewSwarmWrite({ operation: "create", name: "swarm-a", description: "desc", body: "body" }),
		).resolves.toEqual({ name: "swarm-a", before: null, after: "content", color: 2 });
		await expect(
			api.previewSwarmWrite({ operation: "update", name: "swarm-a", description: "updated" }),
		).resolves.toEqual({ name: "swarm-a", before: null, after: "content", color: 2 });
		await expect(api.createSwarm({ name: "swarm-a", description: "desc", body: "body" })).resolves.toMatchObject({
			name: "swarm-a",
			color: 2,
		});
		await expect(api.updateSwarm({ name: "swarm-a", description: "updated" })).resolves.toMatchObject({
			name: "swarm-a",
			description: "updated",
		});
		await api.convertSwarmToRegular("swarm-a");
		await api.convertRegularToSwarm("my-skill");

		expect(fake.swarmReads).toEqual(["swarm-a"]);
		expect(fake.swarmPreviews).toHaveLength(2);
		expect(fake.swarmCreates).toHaveLength(1);
		expect(fake.swarmUpdates).toEqual([{ name: "swarm-a", patch: { description: "updated" } }]);
		expect(fake.convertedToRegular).toEqual(["swarm-a"]);
		expect(fake.convertedFromRegular).toEqual(["my-skill"]);

		let changedCount = 0;
		const off = api.onChanged(() => {
			changedCount += 1;
		});
		emit("vetta:skills:changed");
		expect(changedCount).toBe(1);
		off();
		emit("vetta:skills:changed");
		expect(changedCount).toBe(1);
	});

	it("rejects malformed arguments and supports clean teardown and re-registration", async () => {
		const { invoke } = connectRenderer();

		await expect(invoke("vetta:skills:toggle", "   ")).rejects.toThrow("Invalid name");
		await expect(invoke("vetta:skills:uninstall", 123)).rejects.toThrow("Invalid name");
		await expect(invoke("vetta:skills:swarm:preview", { operation: "delete" })).rejects.toThrow("Invalid operation");
		await expect(invoke("vetta:skills:import-custom", "not-a-buffer")).rejects.toThrow("Invalid archive buffer");

		dispose();
		expect(fake.handlers.size).toBe(0);

		dispose = registerSkillsIpc();
		expect(fake.handlers.has("vetta:skills:list")).toBe(true);
		expect(fake.handlers.has("vetta:skills:swarm:convert-from-regular")).toBe(true);
	});
});
