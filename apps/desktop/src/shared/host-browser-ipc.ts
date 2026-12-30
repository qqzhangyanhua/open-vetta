export const HOST_BROWSER_OPEN_CHANNEL = "vetta:host-browser:open-url";

export interface HostBrowserOpenPayload {
	readonly workspaceId: string;
	readonly url: string;
}
