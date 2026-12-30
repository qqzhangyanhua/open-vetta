import type {
	EnvironmentDoctorReport,
	EnvironmentDoctorScanOptions,
	ExternalCliId,
	ExternalCliUpdateResult,
} from "../../shared/environment-doctor.js";

export type {
	EnvironmentDoctorCheckFacts,
	EnvironmentDoctorCheckId,
	EnvironmentDoctorCheckItem,
	EnvironmentDoctorCheckStatus,
	EnvironmentDoctorReport,
	EnvironmentDoctorScanOptions,
	ExternalCliAuthStatus,
	ExternalCliId,
	ExternalCliInstallGuide,
	ExternalCliStatusItem,
	ExternalCliUpdateErrorCode,
	ExternalCliUpdatePlan,
	ExternalCliUpdateResult,
} from "../../shared/environment-doctor.js";

export interface DesktopEnvironmentDoctorApi {
	scan(options?: EnvironmentDoctorScanOptions): Promise<EnvironmentDoctorReport>;
	updateCli(agentId: ExternalCliId): Promise<ExternalCliUpdateResult>;
}
