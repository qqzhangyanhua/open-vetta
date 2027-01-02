import type {
	InstalledSkill,
	SkillInfo,
	SkillMarketInstallResult,
	SwarmSkillCreateInput,
	SwarmSkillDocument,
	SwarmSkillUpdateInput,
	SwarmSkillWritePreview,
	SwarmSkillWriteRequest,
} from "../preload/api-types/skills.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

/** 技能列表、自定义导入、蜂巢技能维护与变更广播模块的 IPC 合同（ADR-0198）。 */
export const SKILLS_CHANNELS = {
	LIST: invokeChannel<[cwd?: string], SkillInfo[]>("vetta:skills:list"),
	INSTALL_FROM_MARKET_SLUG: invokeChannel<[type: "skill", slug: string], SkillMarketInstallResult>(
		"vetta:skills:install-from-market-slug",
	),
	IMPORT_CUSTOM: invokeChannel<[archiveBuffer: ArrayBuffer], { name: string; type: "skill" }>(
		"vetta:skills:import-custom",
	),
	UNINSTALL: invokeChannel<[name: string, type?: "skill"], void>("vetta:skills:uninstall"),
	TOGGLE: invokeChannel<[name: string], { name: string; enabled: boolean }>("vetta:skills:toggle"),
	GET_MARKET_MANIFEST: invokeChannel<[], Record<string, InstalledSkill>>("vetta:skills:get-market-manifest"),
	GET_SKILL_MD_PATH: invokeChannel<[name: string, type?: "skill"], string>("vetta:skills:get-skill-md-path"),
	SWARM_READ: invokeChannel<[name: string], SwarmSkillDocument | null>("vetta:skills:swarm:read"),
	SWARM_PREVIEW: invokeChannel<[request: SwarmSkillWriteRequest], SwarmSkillWritePreview>(
		"vetta:skills:swarm:preview",
	),
	SWARM_CREATE: invokeChannel<[input: SwarmSkillCreateInput], SwarmSkillDocument>("vetta:skills:swarm:create"),
	SWARM_UPDATE: invokeChannel<[input: SwarmSkillUpdateInput], SwarmSkillDocument>("vetta:skills:swarm:update"),
	SWARM_CONVERT_TO_REGULAR: invokeChannel<[name: string], void>("vetta:skills:swarm:convert-to-regular"),
	SWARM_CONVERT_FROM_REGULAR: invokeChannel<[name: string], void>("vetta:skills:swarm:convert-from-regular"),
	CHANGED: eventChannel("vetta:skills:changed"),
} as const;
