/**
 * The only module that touches Obsidian's undocumented canvas internals (proposal section 3.1).
 * Everything it relies on was observed in the running app: see docs/spike-findings.md. The
 * interfaces below describe just that surface, so an Obsidian update that changes it breaks here
 * and nowhere else.
 */

import { ItemView, type App, type Scope, type View } from "obsidian";
import { deepEqual } from "../core/equal";
import type { CanvasPatch } from "../core/diff";
import type { CanvasData } from "../core/types";

export interface BBox {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface InternalNode {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
	isEditing?: boolean;
	nodeEl?: HTMLElement;
	getBBox(): BBox;
	startEditing(): void;
	blur(): void;
}

export interface InternalEdge {
	id: string;
}

interface Debounced {
	(...args: unknown[]): unknown;
	run(): unknown;
	cancel(): void;
}

export interface InternalCanvas {
	data: CanvasData;
	nodes: Map<string, InternalNode>;
	edges: Map<string, InternalEdge>;
	selection: Set<InternalNode | InternalEdge>;
	history: { data: CanvasData[]; current: number };
	readonly?: boolean;
	wrapperEl: HTMLElement;
	view: View & { file: { path: string } | null };
	getData(): CanvasData;
	importData(data: Pick<CanvasData, "nodes" | "edges">, clear: boolean): void;
	removeNode(node: InternalNode): void;
	removeEdge(edge: InternalEdge): void;
	requestSave(pushHistory?: boolean): void;
	requestPushHistory: Debounced;
	selectOnly(item: InternalNode): void;
	deselectAll(): void;
	panIntoView(bbox: BBox): void;
}

type CanvasView = View & { canvas?: InternalCanvas };

function canvasOf(view: View | null | undefined): InternalCanvas | null {
	if (!view || view.getViewType() !== "canvas") return null;
	const canvas = (view as CanvasView).canvas;
	return canvas && typeof canvas.getData === "function" ? canvas : null;
}

/**
 * The canvas in the active view. Checked by view type: `getActiveViewOfType(ItemView)` returns the
 * file explorer when it has focus, so keys typed there must not reach a canvas.
 */
export function activeCanvas(app: App): InternalCanvas | null {
	return canvasOf(app.workspace.getActiveViewOfType(ItemView));
}

/** Canvases open in any leaf. */
export function openCanvases(app: App): InternalCanvas[] {
	return app.workspace
		.getLeavesOfType("canvas")
		.map((leaf) => canvasOf(leaf.view))
		.filter((c): c is InternalCanvas => c !== null);
}

export function isMindmapCanvas(canvas: InternalCanvas): boolean {
	const mark = canvas.data?.mindmap;
	return typeof mark === "object" && mark !== null;
}

/** The current state as JSON Canvas. `getData` spreads `canvas.data`, so top-level keys are kept. */
export function readData(canvas: InternalCanvas): CanvasData {
	return canvas.getData();
}

/** The single selected node, or null when nothing, an edge, or several items are selected. */
export function selectedNode(canvas: InternalCanvas): InternalNode | null {
	if (canvas.selection.size !== 1) return null;
	const item = canvas.selection.values().next().value;
	// Edges are selectable too: nodes have a size, edges don't.
	return item && "width" in item ? item : null;
}

/**
 * Make sure the current state is the latest undo entry: record a pending (debounced) push now, or
 * push the state if it differs from the latest entry (for example, text just committed from the
 * editor). Call before an operation, so that the operation is its own undo step.
 */
export function settleHistory(canvas: InternalCanvas): void {
	canvas.requestPushHistory.run();
	const latest = canvas.history?.data?.[canvas.history.current];
	if (!latest || !deepEqual(latest, canvas.getData())) recordStep(canvas);
}

/**
 * Save and record one undo step now. `requestSave` refreshes `canvas.data` and schedules the
 * debounced push; `run()` performs it at once, so an undo pressed straight away can't skip it.
 * Never call `pushHistory` directly as well: that records a duplicate step.
 */
export function recordStep(canvas: InternalCanvas): void {
	canvas.requestSave();
	canvas.requestPushHistory.run();
}

/** Apply a patch from `diffCanvas` and record it as one undo step. */
export function applyPatch(canvas: InternalCanvas, patch: CanvasPatch): void {
	for (const id of patch.edges.removed) {
		const edge = canvas.edges.get(id);
		if (edge) canvas.removeEdge(edge);
	}
	for (const id of patch.nodes.removed) {
		const node = canvas.nodes.get(id);
		if (node) canvas.removeNode(node);
	}
	const nodes = [...patch.nodes.updated, ...patch.nodes.added];
	const edges = [...patch.edges.updated, ...patch.edges.added];
	// importData upserts by id and, with clear = false, leaves everything else alone.
	if (nodes.length > 0 || edges.length > 0) canvas.importData({ nodes, edges }, false);
	if (patch.mindmap) {
		// requestSave rebuilds canvas.data from `{ ...canvas.data, nodes, edges }`.
		if (patch.mindmap.value === undefined) delete canvas.data.mindmap;
		else canvas.data.mindmap = structuredClone(patch.mindmap.value);
	}
	recordStep(canvas);
}

/** Select a node, scroll it into view and, optionally, start editing its text. */
export function focusNode(canvas: InternalCanvas, id: string, edit: boolean): boolean {
	const node = canvas.nodes.get(id);
	if (!node) return false;
	canvas.selectOnly(node);
	canvas.panIntoView(node.getBBox());
	if (edit && !canvas.readonly) startEditingWhenReady(canvas, node);
	return true;
}

/**
 * Start editing a node's text. Deferred, because starting the editor in the same tick as an import
 * can lose focus; and retried for a short while, because `startEditing` does nothing until the
 * canvas has rendered the node (for example, straight after a canvas file is opened). Gives up if
 * the node is no longer the only one selected.
 */
function startEditingWhenReady(canvas: InternalCanvas, node: InternalNode, attempts = 40): void {
	window.setTimeout(() => {
		if (node.isEditing || selectedNode(canvas) !== node) return;
		node.startEditing();
		if (!node.isEditing && attempts > 1) startEditingWhenReady(canvas, node, attempts - 1);
	}, attempts === 40 ? 0 : 25);
}

/** End text editing, keeping the node selected and its text. */
export function stopEditing(node: InternalNode): void {
	if (node.isEditing) node.blur();
}

/**
 * Put a catch-all key handler at the front of a keymap scope, ahead of the scope's own bindings.
 *
 * Obsidian's keymap listens on `window` in the capture phase and was registered before any plugin,
 * so a plugin's window listener only sees a key after the scopes have had it. The canvas view's
 * scope binds the arrow keys, and the root scope (`app.scope`) runs the global hotkeys, such as F2
 * to rename the file. Handlers in a scope run in order and the first to return `false` claims the
 * key, so ours goes first. Moving it to the front touches the scope's internal `keys` array.
 */
export function interceptScope(scope: Scope, handle: (event: KeyboardEvent) => boolean): () => void {
	const handler = scope.register(null, null, (event) => (handle(event) ? false : undefined));
	const keys = (scope as unknown as { keys?: unknown[] }).keys;
	if (Array.isArray(keys)) {
		const i = keys.indexOf(handler);
		if (i > 0) {
			keys.splice(i, 1);
			keys.unshift(handler);
		}
	}
	return () => scope.unregister(handler);
}
