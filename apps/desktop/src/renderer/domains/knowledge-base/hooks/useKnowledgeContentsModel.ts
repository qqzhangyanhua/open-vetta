import { ipcErrorReason } from "@shared/lib/ipc-error";
import {
	confirmDialogAtom,
	ensureKnowledgePathLoadedAtom,
	filePreviewAtom,
	knowledgeBrowsePathByBaseAtom,
	knowledgeFileStatusesAtom,
	knowledgeNavTargetAtom,
	knowledgeStatusesHydratedAtom,
	knowledgeViewModeAtom,
	refreshKnowledgeBasesAtom,
} from "@shared/store/atoms";
import type { KnowledgeBase, KnowledgeNode, KnowledgeProcessStatus } from "@shared/types/knowledge-base";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ContextMenuItem } from "../components/KnowledgeContextMenu";
import {
	isKnowledgeDirLoaded,
	knowledgeBaseDisplayName,
	knowledgeNodeMatches,
	nodesAtPath,
	resolveKnowledgeFileStatus,
	shouldHoldForStatuses,
} from "../lib/knowledge-base";

interface UseKnowledgeContentsModelParams {
	knowledgeBase: KnowledgeBase;
	search: string;
}

type MenuState = { x: number; y: number; node: KnowledgeNode };

/** 稳定空路径：`?? []` 每次渲染都是新引用，会让依赖 path 的 effect 死循环。 */
const EMPTY_PATH: string[] = [];

export function useKnowledgeContentsModel({ knowledgeBase, search }: UseKnowledgeContentsModelParams) {
	const { t } = useTranslation(["settings", "common"]);
	const baseName = knowledgeBaseDisplayName(knowledgeBase);
	const [pathByBase, setPathByBase] = useAtom(knowledgeBrowsePathByBaseAtom);
	const path = pathByBase[knowledgeBase.id] ?? EMPTY_PATH;
	/** path 序列化键，作 effect 依赖（避免数组引用抖动）。 */
	const pathKey = path.join("/");
	const setPath = useCallback(
		(next: string[] | ((prev: string[]) => string[])) => {
			setPathByBase((prev) => {
				const current = prev[knowledgeBase.id] ?? EMPTY_PATH;
				const value = typeof next === "function" ? next(current) : next;
				if (current.length === value.length && current.every((seg, i) => seg === value[i])) return prev;
				return { ...prev, [knowledgeBase.id]: value };
			});
		},
		[knowledgeBase.id, setPathByBase],
	);
	const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
	const [anchorId, setAnchorId] = useState<string | null>(null);
	const [menu, setMenu] = useState<MenuState | null>(null);
	const [renameNode, setRenameNode] = useState<KnowledgeNode | null>(null);
	/** 当前路径链的懒加载：loading 出骨架而非「空目录」闪一下；failed 出错误与重试，不再一直停在骨架。 */
	const [levelLoad, setLevelLoad] = useState<"idle" | "loading" | "failed">("idle");
	/** 每次加载加一；换库、换目录或卸载也加一。只有最新一次加载的结果才写入。 */
	const levelRequestRef = useRef(0);
	const confirm = useSetAtom(confirmDialogAtom);
	const refresh = useSetAtom(refreshKnowledgeBasesAtom);
	const ensurePathLoaded = useSetAtom(ensureKnowledgePathLoadedAtom);
	const openPreview = useSetAtom(filePreviewAtom);
	const fileStatuses = useAtomValue(knowledgeFileStatusesAtom);
	const statusesHydrated = useAtomValue(knowledgeStatusesHydratedAtom);
	const viewMode = useAtomValue(knowledgeViewModeAtom);
	const [navTarget, setNavTarget] = useAtom(knowledgeNavTargetAtom);

	const statusFor = useCallback(
		(node: KnowledgeNode): KnowledgeProcessStatus | null => {
			if (node.type !== "file") return null;
			// 缺 key = 尚未回填，不得默认 unprocessed（否则首屏整表误灰）。
			return resolveKnowledgeFileStatus(fileStatuses, knowledgeBase.id, node.id);
		},
		[fileStatuses, knowledgeBase.id],
	);

	const wikiPathFor = useCallback(
		(node: KnowledgeNode): string | undefined =>
			node.type === "file" ? fileStatuses[`${knowledgeBase.id}/${node.id}`]?.wikiPath : undefined,
		[fileStatuses, knowledgeBase.id],
	);

	const openWiki = useCallback(
		(wikiPath: string) => {
			const name = wikiPath.split(/[/\\]/).pop() ?? "wiki.md";
			openPreview({ items: [{ name, path: wikiPath }], index: 0 });
		},
		[openPreview],
	);

	const clearSelection = useCallback(() => {
		// 已空则跳过：new Set() 每次新引用，盲目 set 会触发多余渲染。
		setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
		setAnchorId((prev) => (prev === null ? prev : null));
	}, []);

	// 切库 / 切目录后清空选中（path 按库存在 atom，切库不丢各自位置）
	// biome-ignore lint/correctness/useExhaustiveDependencies: pathKey 代表 path 内容
	useEffect(() => {
		clearSelection();
	}, [pathKey, knowledgeBase.id, clearSelection]);

	useEffect(() => {
		if (!navTarget) return;
		const segments = navTarget.fileId.split("/").slice(0, -1);
		const atTarget = segments.length === path.length && segments.every((seg, i) => seg === path[i]);
		if (!atTarget) {
			setPath(segments);
			return;
		}
		// 目标层可能仍在懒加载：本层 nodes 尚未含该文件则等下一轮。
		const level = nodesAtPath(knowledgeBase.nodes, path);
		if (!level?.some((n) => n.id === navTarget.fileId)) return;
		const el = document.querySelector(`[data-knode-id="${CSS.escape(navTarget.fileId)}"]`);
		if (!el) return;
		setSelectedIds(new Set([navTarget.fileId]));
		setAnchorId(navTarget.fileId);
		el.scrollIntoView({ block: "center" });
		setNavTarget(null);
	}, [navTarget, path, setNavTarget, knowledgeBase.nodes, setPath]);

	useEffect(() => window.vetta.knowledge.onStatusesChanged(() => void refresh()), [refresh]);

	/** 按路径链逐层 listDir，重试也走这里。依赖 pathKey（内容）而非 path 引用。 */
	const loadLevel = useCallback(() => {
		const request = ++levelRequestRef.current;
		setLevelLoad("loading");
		const segments = pathKey ? pathKey.split("/") : EMPTY_PATH;
		void ensurePathLoaded({ kbId: knowledgeBase.id, pathSegments: segments }).then(
			() => {
				if (request === levelRequestRef.current) setLevelLoad("idle");
			},
			(error: unknown) => {
				console.warn("[useKnowledgeContentsModel] load directory failed", error);
				if (request === levelRequestRef.current) setLevelLoad("failed");
			},
		);
	}, [ensurePathLoaded, knowledgeBase.id, pathKey]);

	// 进入目录 / 深链跳转：本层未回填就加载；已回填（含换库、换目录到已加载的层）回到 idle，清掉上一处的失败。
	useEffect(() => {
		if (isKnowledgeDirLoaded(knowledgeBase.nodes, pathKey)) {
			setLevelLoad("idle");
			return;
		}
		loadLevel();
		return () => {
			levelRequestRef.current += 1;
		};
	}, [loadLevel, knowledgeBase.nodes, pathKey]);

	const currentNodes = useMemo(() => nodesAtPath(knowledgeBase.nodes, path), [knowledgeBase.nodes, path]);
	const query = search.trim().toLocaleLowerCase();
	const visibleNodes = useMemo(() => {
		if (!currentNodes) return [];
		return query ? currentNodes.filter((node) => knowledgeNodeMatches(node, query)) : currentNodes;
	}, [currentNodes, query]);
	const filesAtLevel = useMemo(() => (currentNodes ?? []).filter((node) => node.type === "file"), [currentNodes]);
	const levelFailed = levelLoad === "failed";
	/** 本层未加载完，或本层有文件但加工态未回填：骨架，避免空态/灰闪；不卸载面板。读取失败不算 pending，改出错误与重试。 */
	const levelPending =
		!levelFailed &&
		(levelLoad === "loading" ||
			currentNodes === null ||
			shouldHoldForStatuses({ statusesHydrated, levelNodes: currentNodes }));

	const openNode = useCallback(
		(node: KnowledgeNode) => {
			if (node.type === "directory") {
				setPath((prev) => [...prev, node.name]);
				return;
			}
			if (!node.sourcePath) return;
			const index = filesAtLevel.findIndex((item) => item.id === node.id);
			if (index < 0) return;
			openPreview({
				items: filesAtLevel.map((item) => ({
					name: item.name,
					path: item.sourcePath,
					size: item.size,
				})),
				index,
			});
		},
		[filesAtLevel, openPreview, setPath],
	);

	const onItemClick = useCallback(
		(node: KnowledgeNode, event: React.MouseEvent) => {
			if (event.shiftKey && anchorId) {
				const a = visibleNodes.findIndex((n) => n.id === anchorId);
				const b = visibleNodes.findIndex((n) => n.id === node.id);
				if (a >= 0 && b >= 0) {
					const [lo, hi] = a < b ? [a, b] : [b, a];
					setSelectedIds(new Set(visibleNodes.slice(lo, hi + 1).map((n) => n.id)));
				}
				return;
			}
			if (event.metaKey || event.ctrlKey) {
				setSelectedIds((prev) => {
					const next = new Set(prev);
					if (next.has(node.id)) next.delete(node.id);
					else next.add(node.id);
					return next;
				});
				setAnchorId(node.id);
				return;
			}
			setSelectedIds(new Set([node.id]));
			setAnchorId(node.id);
		},
		[anchorId, visibleNodes],
	);

	const onContextMenu = useCallback(
		(node: KnowledgeNode, event: React.MouseEvent) => {
			if (!selectedIds.has(node.id)) {
				setSelectedIds(new Set([node.id]));
				setAnchorId(node.id);
			}
			setMenu({ x: event.clientX, y: event.clientY, node });
		},
		[selectedIds],
	);

	const showError = useCallback(
		(err: unknown) => {
			confirm({
				title: t("settings:kbPageOpFailed"),
				message: ipcErrorReason(err),
				confirmLabel: t("settings:kbPageGotIt"),
				onConfirm: () => {},
			});
		},
		[confirm, t],
	);

	const deleteIds = useCallback(
		(ids: string[], label: string) => {
			confirm({
				title: t("settings:kbEntryDeleteTitle"),
				message: t("settings:kbEntryDeleteMsg", { base: baseName, label }),
				variant: "danger",
				confirmLabel: t("common:actions.delete"),
				onConfirm: () => {
					void (async () => {
						// 某项失败不中断后面的；全部跑完照常清选中、刷新，再弹一次，内容用第一条失败。
						const failures: unknown[] = [];
						for (const id of ids) {
							await window.vetta.knowledge
								.deleteEntry(knowledgeBase.id, id)
								.catch((err: unknown) => failures.push(err));
						}
						clearSelection();
						await refresh();
						if (failures.length > 0) showError(failures[0]);
					})();
				},
			});
		},
		[confirm, knowledgeBase.id, baseName, refresh, clearSelection, showError, t],
	);

	const deleteWiki = useCallback(
		(ids: string[], label: string) => {
			confirm({
				title: t("settings:kbWikiDeleteTitle"),
				message: t("settings:kbWikiDeleteMsg", { label }),
				variant: "danger",
				confirmLabel: t("settings:kbWikiDeleteConfirm"),
				onConfirm: () => {
					void (async () => {
						const failures: unknown[] = [];
						await window.vetta.knowledge
							.deleteWiki(knowledgeBase.id, ids)
							.catch((err: unknown) => failures.push(err));
						clearSelection();
						await refresh();
						if (failures.length > 0) showError(failures[0]);
					})();
				},
			});
		},
		[confirm, knowledgeBase.id, refresh, clearSelection, showError, t],
	);

	const submitRename = useCallback(
		(newName: string) => {
			const node = renameNode;
			setRenameNode(null);
			if (!node) return;
			void (async () => {
				// 失败也刷新：撞名常因列表已落后于磁盘（如同名文件刚在 Finder 里放进来）。
				const failures: unknown[] = [];
				await window.vetta.knowledge
					.renameEntry(knowledgeBase.id, node.id, newName)
					.catch((err: unknown) => failures.push(err));
				await refresh();
				if (failures.length > 0) showError(failures[0]);
			})();
		},
		[renameNode, knowledgeBase.id, refresh, showError],
	);

	const menuItems = useMemo((): ContextMenuItem[] => {
		if (!menu) return [];
		const ids = [...selectedIds];
		if (ids.length > 1) {
			const selectedLabel = t("settings:kbLabelSelectedItems", { n: ids.length });
			return [
				{
					label: t("settings:kbMenuDeleteWikiSelected", { n: ids.length }),
					icon: "icon-[mdi--file-document-remove-outline]",
					onClick: () => deleteWiki(ids, selectedLabel),
				},
				{
					label: t("settings:kbMenuDeleteSelected", { n: ids.length }),
					icon: "icon-[mdi--trash-can-outline]",
					danger: true,
					onClick: () => deleteIds(ids, selectedLabel),
				},
			];
		}
		const node = menu.node;
		const wikiPath = wikiPathFor(node);
		const nodeLabel = t("settings:kbLabelNode", { name: node.name });
		return [
			...(wikiPath
				? [
						{
							label: t("settings:kbMenuViewWiki"),
							icon: "icon-[mdi--text-box-search-outline]",
							onClick: () => openWiki(wikiPath),
						},
						{
							label: t("settings:kbWikiDeleteTitle"),
							icon: "icon-[mdi--file-document-remove-outline]",
							onClick: () => deleteWiki([node.id], nodeLabel),
						},
					]
				: []),
			{
				label: t("settings:kbMenuRename"),
				icon: "icon-[mdi--rename-outline]",
				onClick: () => setRenameNode(node),
			},
			{
				label: t("settings:kbEntryDeleteTitle"),
				icon: "icon-[mdi--trash-can-outline]",
				danger: true,
				onClick: () => deleteIds([node.id], nodeLabel),
			},
		];
	}, [menu, selectedIds, deleteIds, deleteWiki, wikiPathFor, openWiki, t]);

	const onBackgroundClick = useCallback(
		(event: React.MouseEvent) => {
			if (!(event.target as HTMLElement).closest("[data-knode]")) clearSelection();
		},
		[clearSelection],
	);

	const navigateBreadcrumb = useCallback(
		(index: number) => setPath(index < 0 ? [] : path.slice(0, index + 1)),
		[path, setPath],
	);

	return {
		baseName,
		clearSelection,
		levelFailed,
		levelPending,
		menu,
		menuItems,
		navigateBreadcrumb,
		onBackgroundClick,
		onContextMenu,
		onItemClick,
		openNode,
		path,
		query,
		renameNode,
		retryLevel: loadLevel,
		selectedIds,
		setMenu,
		setRenameNode,
		setSelectedIds,
		statusFor,
		submitRename,
		viewMode,
		visibleNodes,
	};
}
