import type { DetectedExternalApp, OpenExternalAppRequest, OpenExternalAppResult } from "../../shared/external-apps.js";

export type {
	DetectedExternalApp,
	ExternalAppId,
	ExternalAppKind,
	OpenExternalAppRequest,
	OpenExternalAppResult,
} from "../../shared/external-apps.js";

export interface DesktopExternalAppsApi {
	list(options?: { readonly forceRefresh?: boolean }): Promise<readonly DetectedExternalApp[]>;
	open(request: OpenExternalAppRequest): Promise<OpenExternalAppResult>;
}
