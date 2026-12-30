import type { LocalAdvertisedUrl, LocalPortScanResult, TerminateLocalProcessResult } from "../../shared/local-ports.js";

export type {
	LocalAdvertisedUrl,
	LocalListeningPort,
	LocalPortAttribution,
	LocalPortHostKind,
	LocalPortProtocol,
	LocalPortScannerTool,
	LocalPortScanResult,
	LocalPortSourceKind,
	TerminateLocalProcessResult,
} from "../../shared/local-ports.js";

export interface DesktopLocalPortsApi {
	scan(cwd: string): Promise<LocalPortScanResult>;
	listAdvertisedUrls(cwd?: string): Promise<readonly LocalAdvertisedUrl[]>;
	onAdvertisedUrlsChanged(listener: () => void): () => void;
	terminateProcess(request: { readonly pid: number; readonly force?: boolean }): Promise<TerminateLocalProcessResult>;
}
