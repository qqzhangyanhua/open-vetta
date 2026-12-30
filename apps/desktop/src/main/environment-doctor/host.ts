import {
	createEnvironmentDoctorService,
	type EnvironmentDoctorService,
	type EnvironmentDoctorServiceDeps,
} from "./environment-doctor-service.js";

let service: EnvironmentDoctorService | undefined;

export function getEnvironmentDoctorService(deps?: EnvironmentDoctorServiceDeps): EnvironmentDoctorService {
	service ??= createEnvironmentDoctorService(deps);
	return service;
}
