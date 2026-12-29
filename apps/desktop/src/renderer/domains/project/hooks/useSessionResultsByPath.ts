import { findSidebarSessions } from "@domains/command-menu/lib/sidebar-sessions";
import {
	defaultConversationCwdAtom,
	defaultImConversationCwdAtom,
	projectsAtom,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DesktopSessionSearchResult } from "@/shared/session-search";
import { useSessionSearch } from "./useSessionSearch";

/** 一次检索至少要这么多条，与命令面板每组的上限一致。 */
const MIN_RESULT_LIMIT = 12;

export interface SessionResultsByPath {
	/** 已取到元数据的会话，按路径查；侧栏内存优先于检索缓存。 */
	readonly results: ReadonlyMap<string, DesktopSessionSearchResult>;
	/** 侧栏里没有、还在等检索给出结果的路径；没有时为 undefined。 */
	readonly pendingPaths: readonly string[] | undefined;
}

/**
 * 按路径取一批会话的元数据（与检索结果同形），供「进行中」这类按路径关注会话的界面使用。
 *
 * 优先取侧栏内存（零 IPC、标题实时）；侧栏里没有的（例如自动化 / IM 在没展开的项目里跑起来的会话）
 * 才去检索，检索到的结果缓存下来，跨多次启用复用。每个路径在本实例里最多检索一次：检索不到的
 * （已删除、来源不在检索范围）记下来不再重试，否则它会永远「缺数据」，每次启用都重新检索、闪一次骨架。
 *
 * `paths` 需要调用方保持引用稳定（成员不变就不换数组），否则每次渲染都会重算缺口。
 */
export function useSessionResultsByPath(paths: readonly string[], enabled: boolean): SessionResultsByPath {
	const sessionsByBucket = useAtomValue(sessionsMapAtom);
	const projects = useAtomValue(projectsAtom);
	const defaultConversationCwd = useAtomValue(defaultConversationCwdAtom);
	const imConversationCwd = useAtomValue(defaultImConversationCwdAtom);
	const sidebarMeta = useMemo(
		() => findSidebarSessions(paths, { sessionsByBucket, projects, defaultConversationCwd, imConversationCwd }),
		[paths, sessionsByBucket, projects, defaultConversationCwd, imConversationCwd],
	);
	const [searchedMeta, setSearchedMeta] = useState<ReadonlyMap<string, DesktopSessionSearchResult>>(() => new Map());
	const searchedMetaRef = useRef(searchedMeta);
	searchedMetaRef.current = searchedMeta;
	const attemptedPathsRef = useRef(new Set<string>());
	// 只在关注集合、侧栏数据变化或重新启用时计算缺口，而不是检索结果每合入一条就重算：
	// 结果逐条流式到达，缺口若随之变化，就会不断取消、重开同一次检索。
	const missingPaths = useMemo(() => {
		if (!enabled) return undefined;
		const missing = paths.filter(
			(path) => !sidebarMeta.has(path) && !searchedMetaRef.current.has(path) && !attemptedPathsRef.current.has(path),
		);
		return missing.length > 0 ? missing : undefined;
	}, [paths, sidebarMeta, enabled]);

	const search = useSessionSearch(Boolean(missingPaths), {
		query: "",
		limit: Math.max(MIN_RESULT_LIMIT, missingPaths?.length ?? 0),
		activePaths: missingPaths,
	});
	// 一次检索结束（loading 由真转假）后，把这批路径记为已尝试；检索不到的不再重试。
	// 放在 effect 里而不是计算缺口的 memo 里：memo 必须是纯的（开发模式会执行两次）。
	const [settledPaths, setSettledPaths] = useState<readonly string[]>();
	const searchWasLoadingRef = useRef(false);
	useEffect(() => {
		const finished = searchWasLoadingRef.current && !search.loading;
		searchWasLoadingRef.current = search.loading;
		if (!finished || !missingPaths) return;
		for (const path of missingPaths) attemptedPathsRef.current.add(path);
		setSettledPaths(missingPaths);
	}, [search.loading, missingPaths]);
	useEffect(() => {
		if (search.results.length === 0) return;
		setSearchedMeta((previous) => {
			const next = new Map(previous);
			for (const result of search.results) next.set(result.session.path, result);
			return next;
		});
	}, [search.results]);

	const results = useMemo(() => {
		if (searchedMeta.size === 0) return sidebarMeta;
		const merged = new Map(searchedMeta);
		for (const [path, result] of sidebarMeta) merged.set(path, result);
		return merged;
	}, [sidebarMeta, searchedMeta]);
	// 从缺口出现的第一帧就算在等：检索的 loading 要到下一次提交才变真，按它判断会先闪一帧「没有」。
	const pendingPaths = useMemo(() => {
		if (!missingPaths || missingPaths === settledPaths) return undefined;
		const pending = missingPaths.filter((path) => !searchedMeta.has(path));
		return pending.length > 0 ? pending : undefined;
	}, [missingPaths, settledPaths, searchedMeta]);

	return { results, pendingPaths };
}
