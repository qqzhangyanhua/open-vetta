// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphWorkspace } from "../src/canvas/GraphWorkspace";
import { createContentProject } from "../src/project/types";

const reactFlowCapture = vi.hoisted(() => ({
	props: null as Record<string, unknown> | null,
}));
const projectMenuCapture = vi.hoisted(() => ({
	props: null as Record<string, unknown> | null,
}));
const shortcutScopeCapture = vi.hoisted(() => ({
	options: [] as Record<string, unknown>[],
}));
const alignmentGuidesCapture = vi.hoisted(() => {
	const updates: unknown[] = [];
	const state = {
		updates,
		clearCount: 0,
		update: (guides: unknown) => {
			updates.push(guides);
		},
		clear: () => {
			state.clearCount += 1;
		},
	};
	return state;
});

vi.mock("@xyflow/react", () => ({
	Controls: ({ children }: { children?: unknown }) => <>{children}</>,
	ControlButton: ({ children }: { children?: ReactNode }) => <button type="button">{children}</button>,
	useStore: (
		selector: (state: {
			transform: [number, number, number];
			minZoom: number;
			maxZoom: number;
		}) => unknown,
	) => selector({ transform: [0, 0, 1], minZoom: 0.1, maxZoom: 4 }),
	useReactFlow: () => ({
		zoomTo: () => {},
		zoomIn: () => {},
		zoomOut: () => {},
		fitView: () => {},
	}),
	SelectionMode: { Partial: "partial" },
	ReactFlow: (props: Record<string, unknown>) => {
		reactFlowCapture.props = props;
		return <div>{props.children as never}</div>;
	},
}));

vi.mock("@vetta-org/plugin-sdk", () => ({
	usePluginShortcutScope: (_register: unknown, options: Record<string, unknown>) => {
		shortcutScopeCapture.options.push(options);
	},
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../src/node/ContentNodeCard", () => ({
	ContentNodeCard: () => null,
}));

vi.mock("../src/canvas/AlignmentGuidesLayer", async () => {
	const { forwardRef, useImperativeHandle } = await vi.importActual<typeof import("react")>("react");
	return {
		AlignmentGuidesLayer: forwardRef((_props, ref) => {
			useImperativeHandle(ref, () => alignmentGuidesCapture, []);
			return null;
		}),
	};
});

vi.mock("../src/canvas/GraphOverlayLayer", () => ({
	GraphOverlayLayer: () => null,
}));

vi.mock("../src/canvas/SelectionToolbar", () => ({
	SelectionToolbar: () => null,
}));

vi.mock("../src/canvas/CanvasProjectMenu", () => ({
	CanvasProjectMenu: (props: Record<string, unknown>) => {
		projectMenuCapture.props = props;
		return null;
	},
}));

describe("GraphWorkspace mouse interactions", () => {
	beforeEach(() => {
		reactFlowCapture.props = null;
		projectMenuCapture.props = null;
		shortcutScopeCapture.options = [];
		alignmentGuidesCapture.updates.length = 0;
		alignmentGuidesCapture.clearCount = 0;
	});
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("uses primary-button drag for canvas panning and Control-drag for box selection", () => {
		renderToStaticMarkup(
			<GraphWorkspace
				project={createContentProject("C:\\project")}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={() => undefined}
				onOpenSettings={() => undefined}
			/>,
		);

		expect(reactFlowCapture.props?.selectionOnDrag).toBe(false);
		expect(reactFlowCapture.props?.selectionKeyCode).toBe("Control");
		expect(reactFlowCapture.props?.selectionMode).toBe("partial");
		expect(reactFlowCapture.props?.panOnDrag).toBe(true);
		expect(reactFlowCapture.props?.minZoom).toBe(0.1);
		expect(reactFlowCapture.props?.maxZoom).toBe(4);
	});

	it("applies an injected viewport range and uses its default zoom for reset", () => {
		renderToStaticMarkup(
			<GraphWorkspace
				project={createContentProject("C:\\project")}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={() => undefined}
				onOpenSettings={() => undefined}
				viewportConfig={{ minZoom: 0.2, maxZoom: 3, defaultZoom: 1.25 }}
			/>,
		);

		expect(reactFlowCapture.props?.minZoom).toBe(0.2);
		expect(reactFlowCapture.props?.maxZoom).toBe(3);
		expect(reactFlowCapture.props?.fitView).toBeUndefined();
		expect(reactFlowCapture.props?.defaultViewport).toEqual({ x: 0, y: 0, zoom: 1.25 });

		const zoomToCalls: unknown[][] = [];
		const setViewportCalls: unknown[] = [];
		(reactFlowCapture.props?.onInit as (instance: Record<string, unknown>) => void)({
			setNodes: () => {},
			setEdges: () => {},
			zoomTo: async (...args: unknown[]) => {
				zoomToCalls.push(args);
				return true;
			},
			setViewport: async (viewport: unknown) => {
				setViewportCalls.push(viewport);
				return true;
			},
			fitView: async () => true,
		});
		// Empty project opens at default zoom without auto-fitting scale.
		expect(setViewportCalls).toEqual([{ x: 0, y: 0, zoom: 1.25 }]);
		(projectMenuCapture.props?.onResetZoom as () => void)();

		expect(zoomToCalls).toEqual([[1.25, { duration: 180 }]]);
	});

	it("centers existing nodes at default zoom on init without auto-scaling", () => {
		const project = createContentProject("C:\\project");
		project.graph.nodes.push({
			id: "n1",
			kind: "prompt",
			position: { x: 120, y: 80 },
			status: "idle",
			data: {},
		});

		renderToStaticMarkup(
			<GraphWorkspace
				project={project}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={() => undefined}
				onOpenSettings={() => undefined}
			/>,
		);

		const fitViewCalls: unknown[] = [];
		(reactFlowCapture.props?.onInit as (instance: Record<string, unknown>) => void)({
			setNodes: () => {},
			setEdges: () => {},
			setViewport: async () => true,
			fitView: async (options: unknown) => {
				fitViewCalls.push(options);
				return true;
			},
		});

		expect(fitViewCalls).toEqual([{ minZoom: 1, maxZoom: 1, padding: 0.16 }]);
	});

	it("hydrates current asset previews when React Flow initializes after preview resolution", () => {
		const project = createContentProject("C:\\project");
		const assetId = "generated-image";
		const previewUrl = "vetta-media://local/generated-image";
		project.assets = [
			{
				id: assetId,
				blobId: "generated-image-blob",
				kind: "image",
				name: "Generated image",
				mimeType: "image/png",
				createdAt: "2026-08-07T00:00:00.000Z",
			},
		];
		project.graph.nodes = [
			{
				id: "asset-node",
				kind: "asset",
				position: { x: 0, y: 0 },
				status: "idle",
				data: { assetIds: [assetId] },
			},
			{
				id: "image-node",
				kind: "image-generator",
				position: { x: 420, y: 0 },
				status: "succeeded",
				data: { assetId },
			},
		];

		renderToStaticMarkup(
			<GraphWorkspace
				project={project}
				assetPreviewUrls={new Map([[assetId, previewUrl]])}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={() => undefined}
				onOpenSettings={() => undefined}
			/>,
		);

		const onInit = reactFlowCapture.props?.onInit;
		const appliedNodes: unknown[] = [];
		expect(typeof onInit).toBe("function");
		(onInit as (instance: Record<string, unknown>) => void)({
			setNodes: (nodes: unknown) => {
				appliedNodes.push(nodes);
			},
			setEdges: () => {},
			fitView: async () => true,
			setViewport: async () => true,
		});

		expect(appliedNodes).toContainEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: "asset-node",
					data: expect.objectContaining({
						assets: [expect.objectContaining({ id: assetId, previewUrl })],
					}),
				}),
				expect.objectContaining({
					id: "image-node",
					data: expect.objectContaining({ assetUrl: previewUrl }),
				}),
			]),
		);
	});

	it("routes project menu view actions through the current React Flow instance", () => {
		const project = createContentProject("C:\\project");
		project.graph.nodes = [
			{ id: "first", kind: "prompt", position: { x: 0, y: 0 }, status: "idle", data: {} },
			{ id: "second", kind: "image-generator", position: { x: 400, y: 0 }, status: "running", data: {} },
		];
		let openSettingsCount = 0;
		renderToStaticMarkup(
			<GraphWorkspace
				project={project}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={() => undefined}
				onOpenSettings={() => {
					openSettingsCount += 1;
				}}
			/>,
		);

		const flowNodes = [{ id: "first" }, { id: "second" }];
		const fitViewCalls: unknown[] = [];
		const zoomToCalls: unknown[][] = [];
		(reactFlowCapture.props?.onInit as (instance: Record<string, unknown>) => void)({
			setNodes: () => {},
			setEdges: () => {},
			getNodes: () => flowNodes,
			fitView: async (options: unknown) => {
				fitViewCalls.push(options);
				return true;
			},
			zoomTo: async (...args: unknown[]) => {
				zoomToCalls.push(args);
				return true;
			},
		});

		(projectMenuCapture.props?.onFitContent as () => void)();
		expect(fitViewCalls.at(-1)).toEqual({ duration: 240, padding: 0.16 });

		(projectMenuCapture.props?.onFocusNodes as (nodeIds: readonly string[]) => void)(["second"]);
		expect(fitViewCalls.at(-1)).toEqual({ nodes: [flowNodes[1]], duration: 240, padding: 0.28 });

		(projectMenuCapture.props?.onResetZoom as () => void)();
		expect(zoomToCalls).toEqual([[1, { duration: 180 }]]);

		(projectMenuCapture.props?.onOpenSettings as () => void)();
		expect(openSettingsCount).toBe(1);
	});

	it("registers mod+a and selects every React Flow node while the canvas surface is visible", async () => {
		const project = createContentProject("C:\\project");
		project.graph.nodes = [
			{ id: "first", kind: "prompt", position: { x: 0, y: 0 }, status: "idle", data: {} },
			{
				id: "locked",
				kind: "image-generator",
				position: { x: 400, y: 0 },
				locked: true,
				status: "idle",
				data: {},
			},
		];
		const visibleRects = [{ width: 900, height: 600 }] as unknown as DOMRectList;
		const rects = vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue(visibleRects);
		const selectionHistory: Array<readonly string[]> = [];
		render(
			<GraphWorkspace
				project={project}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={(ids) => {
					selectionHistory.push(ids);
				}}
				onOpenSettings={() => undefined}
			/>,
		);

		let flowNodes: Array<{ id: string; selected?: boolean }> = [];
		const setNodes = (next: typeof flowNodes | ((nodes: typeof flowNodes) => typeof flowNodes)) => {
			flowNodes = typeof next === "function" ? next(flowNodes) : next;
		};
		act(() => {
			(reactFlowCapture.props?.onInit as (instance: Record<string, unknown>) => void)({
				setNodes,
				setEdges: () => {},
				fitView: async () => true,
				setViewport: async () => true,
			});
		});

		const selectAllScope = shortcutScopeCapture.options.find((options) => options.id === "graph-select-all");
		expect(selectAllScope).toBeDefined();
		expect((selectAllScope?.enabled as () => boolean)()).toBe(true);
		const binding = (selectAllScope?.bindings as Array<Record<string, unknown>>)[0];
		expect(binding).toMatchObject({ key: "mod+a", when: "not-editable" });

		act(() => {
			(binding?.run as (event: KeyboardEvent) => void)({} as KeyboardEvent);
		});

		expect(flowNodes.map((node) => ({ id: node.id, selected: node.selected }))).toEqual([
			{ id: "first", selected: true },
			{ id: "locked", selected: true },
		]);
		await waitFor(() => expect(selectionHistory.at(-1)).toEqual(["first", "locked"]));

		rects.mockReturnValue([] as unknown as DOMRectList);
		expect((selectAllScope?.enabled as () => boolean)()).toBe(false);
	});

	it("registers scoped undo and redo shortcuts outside editable fields", () => {
		const project = createContentProject("C:\\project");
		let undoCount = 0;
		let redoCount = 0;
		render(
			<GraphWorkspace
				project={project}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				history={{ canUndo: true, canRedo: true }}
				onUndo={async () => {
					undoCount += 1;
				}}
				onRedo={async () => {
					redoCount += 1;
				}}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={() => undefined}
				onOpenSettings={() => undefined}
			/>,
		);

		const historyScope = shortcutScopeCapture.options.find((options) => options.id === "graph-history");
		expect(historyScope).toBeDefined();
		const bindings = historyScope?.bindings as Array<Record<string, unknown>>;
		expect(bindings.map(({ key, when }) => ({ key, when }))).toEqual([
			{ key: "mod+z", when: "not-editable" },
			{ key: "mod+shift+z", when: "not-editable" },
			{ key: "mod+y", when: "not-editable" },
		]);
		(bindings[0]?.run as (event: KeyboardEvent) => void)({} as KeyboardEvent);
		(bindings[1]?.run as (event: KeyboardEvent) => void)({} as KeyboardEvent);
		expect(undoCount).toBe(1);
		expect(redoCount).toBe(1);
	});

	it("commits box selection once after the drag instead of rebuilding nodes on every move", async () => {
		const project = createContentProject("C:\\project");
		project.graph.nodes = [
			{ id: "first", kind: "prompt", position: { x: 0, y: 0 }, status: "idle", data: {} },
			{ id: "second", kind: "image-generator", position: { x: 400, y: 0 }, status: "idle", data: {} },
		];
		const selectionHistory: Array<readonly string[]> = [];
		render(
			<GraphWorkspace
				project={project}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={(ids) => {
					selectionHistory.push(ids);
				}}
				onOpenSettings={() => undefined}
			/>,
		);

		let flowNodes = [
			{ id: "first", selected: false },
			{ id: "second", selected: false },
		];
		let setNodesCount = 0;
		let setEdgesCount = 0;
		act(() => {
			(reactFlowCapture.props?.onInit as (instance: Record<string, unknown>) => void)({
				setNodes: () => {
					setNodesCount += 1;
				},
				setEdges: () => {
					setEdgesCount += 1;
				},
				getNodes: () => flowNodes,
				fitView: async () => true,
				setViewport: async () => true,
			});
		});
		await waitFor(() => expect(selectionHistory).toContainEqual([]));
		selectionHistory.length = 0;
		setNodesCount = 0;
		setEdgesCount = 0;
		const defaultNodes = reactFlowCapture.props?.defaultNodes;

		act(() => {
			(reactFlowCapture.props?.onSelectionStart as () => void)();
			(reactFlowCapture.props?.onSelectionChange as (selection: Record<string, unknown>) => void)({
				nodes: [{ id: "first" }],
			});
			(reactFlowCapture.props?.onSelectionChange as (selection: Record<string, unknown>) => void)({
				nodes: [{ id: "first" }, { id: "second" }],
			});
		});

		expect(selectionHistory).toEqual([]);
		expect(setNodesCount).toBe(0);
		expect(setEdgesCount).toBe(0);
		expect(reactFlowCapture.props?.defaultNodes).toBe(defaultNodes);

		flowNodes = [
			{ id: "first", selected: true },
			{ id: "second", selected: true },
		];
		act(() => {
			(reactFlowCapture.props?.onSelectionEnd as () => void)();
		});

		await waitFor(() => expect(selectionHistory).toEqual([["first", "second"]]));
		expect(setNodesCount).toBe(0);
		expect(setEdgesCount).toBe(1);
	});

	it("coalesces alignment-guide work to one calculation per animation frame", () => {
		const project = createContentProject("C:\\project");
		project.graph.nodes = [
			{ id: "active", kind: "prompt", position: { x: 0, y: 0 }, width: 100, height: 80, status: "idle", data: {} },
			{ id: "target", kind: "prompt", position: { x: 100, y: 100 }, width: 100, height: 80, status: "idle", data: {} },
		];
		const scheduledFrames = new Map<number, FrameRequestCallback>();
		let nextFrameId = 0;
		let requestedFrameCount = 0;
		let cancelledFrameCount = 0;
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
			requestedFrameCount += 1;
			const frameId = ++nextFrameId;
			scheduledFrames.set(frameId, callback);
			return frameId;
		});
		vi.spyOn(window, "cancelAnimationFrame").mockImplementation((frameId) => {
			cancelledFrameCount += 1;
			scheduledFrames.delete(frameId);
		});

		render(
			<GraphWorkspace
				project={project}
				assetPreviewUrls={new Map()}
				models={[]}
				onDispatch={async () => undefined}
				onRunNode={async () => undefined}
				onImportAssets={async () => undefined}
				onImportReferences={async () => undefined}
				onSelectedNodeIdsChange={() => undefined}
				onOpenSettings={() => undefined}
			/>,
		);

		const flowNodes = [
			{ id: "active", position: { x: 102, y: 18 }, width: 100, height: 80, data: { kind: "prompt", nodeData: {} } },
			{ id: "target", position: { x: 100, y: 100 }, width: 100, height: 80, data: { kind: "prompt", nodeData: {} } },
		];
		let getNodesCount = 0;
		act(() => {
			(reactFlowCapture.props?.onInit as (instance: Record<string, unknown>) => void)({
				setNodes: () => {},
				setEdges: () => {},
				getNodes: () => {
					getNodesCount += 1;
					return flowNodes;
				},
				getZoom: () => 1,
				fitView: async () => true,
				setViewport: async () => true,
			});
		});
		getNodesCount = 0;

		act(() => {
			(reactFlowCapture.props?.onNodeDrag as (event: unknown, node: unknown) => void)({}, flowNodes[0]);
			(reactFlowCapture.props?.onNodeDrag as (event: unknown, node: unknown) => void)({}, flowNodes[0]);
			(reactFlowCapture.props?.onNodeDrag as (event: unknown, node: unknown) => void)({}, flowNodes[0]);
		});

		expect(requestedFrameCount).toBe(1);
		expect(getNodesCount).toBe(0);
		expect(alignmentGuidesCapture.updates).toEqual([]);

		const frame = scheduledFrames.values().next().value;
		expect(frame).toBeTypeOf("function");
		act(() => frame?.(0));

		expect(getNodesCount).toBe(1);
		expect(alignmentGuidesCapture.updates).toEqual([
			{
				vertical: { x: 100, top: 18, bottom: 180 },
				horizontal: { y: 100, left: 100, right: 202 },
			},
		]);

		act(() => {
			(reactFlowCapture.props?.onNodeDrag as (event: unknown, node: unknown) => void)({}, flowNodes[0]);
			(reactFlowCapture.props?.onNodeDragStop as (event: unknown, node: unknown, nodes: unknown[]) => void)(
				{},
				flowNodes[0],
				[flowNodes[0]],
			);
		});

		expect(cancelledFrameCount).toBe(1);
		expect(alignmentGuidesCapture.clearCount).toBe(1);
	});
});
