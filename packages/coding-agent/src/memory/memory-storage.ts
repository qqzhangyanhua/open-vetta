export interface MemoryTextStorage {
	read(): string | undefined;
	/** Optional existence probe so append-only writers avoid reading whole files just to check headers. */
	exists?(): boolean;
	replace(content: string): void;
	append(content: string): void;
}
