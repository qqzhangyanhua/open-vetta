/**
 * 规整渲染端用于比较归属关系的本机路径（统一分隔符、去除末尾斜杠；Windows 盘符路径忽略大小写）。
 */
export function normalizeLocalPathPrefix(value: string): string {
	const unified = value.replace(/[\\/]+/g, "/");
	const trimmed = unified.length > 1 && unified.endsWith("/") ? unified.slice(0, -1) : unified;
	return /^[a-zA-Z]:(?:\/|$)/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/** 判断候选本机路径是否等于或位于目标项目/Worktree 目录下。 */
export function isLocalCwdInside(candidate: string, workspaceCwd: string): boolean {
	const target = normalizeLocalPathPrefix(candidate);
	const root = normalizeLocalPathPrefix(workspaceCwd);
	if (target === root) return true;
	return root === "/" ? target.startsWith("/") : target.startsWith(`${root}/`);
}
