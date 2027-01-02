import {
	ENVIRONMENT_DOCTOR_CHANNELS,
	type EnvironmentDoctorScanOptions,
	type ExternalCliId,
} from "../../shared/environment-doctor.js";
import { findExternalCliCatalogEntry } from "../environment-doctor/cli-catalog.js";
import { getEnvironmentDoctorService } from "../environment-doctor/host.js";
import { invalidateExternalAgentDetectorCache, isExternalAgentRunning } from "./external-invocation.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

function parseScanOptions(value: unknown): EnvironmentDoctorScanOptions {
	if (value === undefined || value === null) return {};
	if (typeof value !== "object") {
		throw new Error("environment-doctor: scan options must be an object");
	}
	const input = value as { checkUpdates?: unknown };
	return { checkUpdates: input.checkUpdates === true };
}

function requireExternalCliId(value: unknown): ExternalCliId {
	if (typeof value !== "string" || !findExternalCliCatalogEntry(value)) {
		throw new Error("environment-doctor: unknown external CLI id");
	}
	return value as ExternalCliId;
}

/** 外部智能体 CLI 版本/更新管理与环境诊断 IPC（薄桥接层，业务逻辑位于 `main/environment-doctor/`）。 */
export function registerEnvironmentDoctorIpc(): () => void {
	const service = getEnvironmentDoctorService({
		isAgentRunning: (agentId) => isExternalAgentRunning(agentId),
		onCliChanged: () => invalidateExternalAgentDetectorCache(),
	});

	return composeDisposers(
		handleIpc(ENVIRONMENT_DOCTOR_CHANNELS.scan, (_event, options) => service.scan(parseScanOptions(options))),
		handleIpc(ENVIRONMENT_DOCTOR_CHANNELS.updateCli, (_event, agentId) =>
			service.updateCli(requireExternalCliId(agentId)),
		),
	);
}
