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
import { animateMoves, positionsBefore } from "./animate";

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
	/** Text nodes only. */
	text?: string;
	isEditing?: boolean;
	nodeEl?: HTMLElement;
	canvas?: InternalCanvas;
	/** The rendered content. For a text node, `previewMode.renderer.previewEl` is its rendered Markdown. */
	child?: { previewMode?: { renderer?: InternalRenderer } };
	/** In the page: the canvas takes nodes out of it when they are off screen. */
	isAttached?: boolean;
	/** Showing its content rather than a placeholder: not so when zoomed far out. */
	isContentMounted?: boolean;
	attach?(): void;
	detach?(): void;
	render?(): void;
	mountContent?(): void;
	unmountContent?(): void;
	getBBox(): BBox;
	startEditing(): void;
	blur(): void;
	setIsEditing(editing: boolean): void;
}

export interface InternalRenderer {
	previewEl?: HTMLElement;
	onResize?: () => void;
	/** Draw on a later frame. It draws nothing while the element isn't showing, and doesn't retry. */
	queueRender?: () => void;
	/** The text it is to show, and the text it last drew. */
	text?: string;
	lastText?: string;
	/** Set while a draw is queued or under way. */
	rendered?: unknown;
}

export interface Point2 {
	x: number;
	y: number;
}

export interface InternalEdge {
	id: string;
	canvas?: InternalCanvas;
	/** The SVG group holding the edge's paths, and the one holding its arrow ends. */
	lineGroupEl?: SVGGElement;
	lineEndGroupEl?: SVGGElement;
	path?: { display: SVGPathElement; interaction: SVGPathElement };
	/** The curve last drawn: from and to are the ends of the curve itself, inside the end stubs. */
	bezier?: { from: Point2; to: Point2; cp1: Point2; cp2: Point2; path: string };
	updatePath(): void;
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
	/** Zoom as a power of two. Below `zoomBreakpoint`, nodes show placeholders instead of content. */
	zoom?: number;
	zoomBreakpoint?: number;
	lastNodesInViewport?: Set<unknown>;
	/** Canvas coordinates of a pointer event. */
	posFromEvt(event: MouseEvent): Point2;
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
	applyChanges(canvas, patch);
	recordStep(canvas);
}

/**
 * Apply a follow-up patch (a size refit after an edit) as part of the latest undo step rather than
 * a new one. If changes are still waiting to be recorded (text typed less than the debounce ago),
 * they and the patch are recorded together as one new step. Otherwise the latest step is replaced
 * by the patched state, so one undo still goes back to before the action that caused the refit.
 */
export function amendLatestStep(canvas: InternalCanvas, patch: CanvasPatch): void {
	const history = canvas.history;
	const latest = history?.data?.[history.current];
	const pending = !latest || !deepEqual(latest, canvas.getData());
	applyChanges(canvas, patch);
	if (pending) {
		recordStep(canvas);
		return;
	}
	canvas.requestSave();
	canvas.requestPushHistory.cancel();
	history.data[history.current] = canvas.getData();
}

function applyChanges(canvas: InternalCanvas, patch: CanvasPatch): void {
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
	const sizeBefore = new Map<string, string>();
	for (const n of patch.nodes.updated) {
		const live = canvas.nodes.get(n.id);
		if (live) sizeBefore.set(n.id, `${live.width}x${live.height}`);
	}
	const before = positionsBefore(canvas, patch.nodes.updated.map((n) => n.id));
	// importData upserts by id and, with clear = false, leaves everything else alone.
	if (nodes.length > 0 || edges.length > 0) canvas.importData({ nodes, edges }, false);
	animateMoves(canvas, before);
	if (patch.mindmap) {
		// requestSave rebuilds canvas.data from `{ ...canvas.data, nodes, edges }`. Replace the object
		// rather than change it: after a step is recorded (or undone), canvas.data *is* that history
		// entry, and changing it in place would rewrite the step that undo goes back to.
		const { mindmap: _old, ...rest } = canvas.data;
		canvas.data = patch.mindmap.value === undefined ? (rest as CanvasData) : { ...rest, mindmap: structuredClone(patch.mindmap.value) } as CanvasData;
	}
	// A resize through importData doesn't tell the text renderer, which then keeps the heights it
	// worked out for the old width, so the text overflows and scrolls. Tell it, as Obsidian's own
	// resize does, once the canvas has drawn the new size: it draws in an animation frame that
	// importData has already requested, so a frame requested now runs after it.
	const resized = [...sizeBefore].filter(([id, before]) => {
		const live = canvas.nodes.get(id);
		return live && `${live.width}x${live.height}` !== before;
	});
	if (resized.length === 0) return;
	const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
	win.requestAnimationFrame(() => {
		for (const [id] of resized) {
			const renderer = canvas.nodes.get(id)?.child?.previewMode?.renderer;
			renderer?.onResize?.();
			if (renderer?.previewEl) renderer.previewEl.scrollTop = 0;
		}
	});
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

/** The rendered Markdown of a text node, when it is showing (not being edited, and rendered). */
export function renderedText(node: InternalNode): HTMLElement | null {
	const el = node.child?.previewMode?.renderer?.previewEl;
	if (!el || node.isEditing || typeof node.text !== "string") return null;
	return el.isShown() ? el : null;
}

/** Is the canvas on screen (not in a background tab)? Only then can its text be measured. */
export function isCanvasShown(canvas: InternalCanvas): boolean {
	return canvas.wrapperEl.isConnected && canvas.wrapperEl.isShown();
}

/**
 * Render the text of nodes the canvas isn't drawing (off screen, folded away, or zoomed out too
 * far to show text), run `measure` on the ids of those that rendered, then put the canvas back as
 * it was. `measure` runs synchronously, so the canvas can't take the nodes away from under it.
 */
export async function withRendered<T>(canvas: InternalCanvas, ids: Iterable<string>, measure: (rendered: string[]) => T): Promise<T> {
	const nodes = [...ids]
		.map((id) => canvas.nodes.get(id))
		.filter((n): n is InternalNode => !!n && !n.isEditing && !!n.nodeEl && !!n.attach && !!n.render && !!n.mountContent);
	const saved = nodes.map((node) => ({
		node,
		attached: node.isAttached,
		mounted: node.isContentMounted,
		hidden: node.nodeEl?.dataset.mmHidden,
	}));
	const show = (node: InternalNode) => {
		if (node.nodeEl) delete node.nodeEl.dataset.mmHidden;
		node.attach?.();
		node.render?.();
		node.mountContent?.();
	};
	const drawn = (node: InternalNode) => {
		const renderer = node.child?.previewMode?.renderer;
		return !!renderer && renderer.lastText === renderer.text && !renderer.rendered;
	};
	const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
	const frame = () => new Promise<void>((resolve) => win.requestAnimationFrame(() => resolve()));
	try {
		// Usually done within a few frames. Give up on any node that hasn't drawn after a second or so.
		for (let attempt = 0; attempt < 60; attempt++) {
			for (const node of nodes) {
				show(node);
				if (!drawn(node)) node.child?.previewMode?.renderer?.queueRender?.();
			}
			await frame();
			if (nodes.every(drawn)) break;
		}
		await frame();
		nodes.forEach(show);
		return measure(nodes.filter(drawn).map((n) => n.id));
	} finally {
		for (const { node, attached, mounted, hidden } of saved) {
			if (hidden !== undefined && node.nodeEl) node.nodeEl.dataset.mmHidden = hidden;
			if (node.isEditing) continue;
			if (!attached && !canvas.lastNodesInViewport?.has(node)) node.detach?.();
			else if (!mounted && (canvas.zoom ?? 0) <= (canvas.zoomBreakpoint ?? -Infinity)) node.unmountContent?.();
		}
	}
}

/**
 * Call `onEnd(node)` whenever a canvas node stops being edited, however that happens (a key, a
 * click elsewhere). Wraps `setIsEditing` on the nodes' shared prototype, found from a live node.
 * Returns an undo function.
 */
export function onEditingEnd(sample: InternalNode, onEnd: (node: InternalNode) => void): () => void {
	let proto: object | null = Object.getPrototypeOf(sample) as object | null;
	while (proto && !Object.prototype.hasOwnProperty.call(proto, "setIsEditing")) proto = Object.getPrototypeOf(proto) as object | null;
	if (!proto) return () => {};
	const owner = proto as { setIsEditing: (this: InternalNode, editing: boolean) => void };
	const original = owner.setIsEditing;
	owner.setIsEditing = function (this: InternalNode, editing: boolean) {
		const was = !!this.isEditing;
		original.call(this, editing);
		if (was && !editing) {
			try {
				onEnd(this);
			} catch (e) {
				console.error("canvas-map: after editing", e);
			}
		}
	};
	return () => {
		if (owner.setIsEditing !== original) owner.setIsEditing = original;
	};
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

/**
 * Wrap a method on the prototype shared by every instance of `sample`'s class, so `after` runs
 * after each call. Returns a function that restores the original.
 */
function wrapPrototype<T extends object>(sample: T, method: string, after: (self: T) => void): () => void {
	let proto = Object.getPrototypeOf(sample) as object | null;
	while (proto && !Object.prototype.hasOwnProperty.call(proto, method)) proto = Object.getPrototypeOf(proto) as object | null;
	if (!proto) return () => undefined;
	const owner = proto as Record<string, (this: T, ...args: unknown[]) => unknown>;
	const original = owner[method] as (this: T, ...args: unknown[]) => unknown;
	const wrapped = function (this: T, ...args: unknown[]) {
		const result = original.apply(this, args);
		try {
			after(this);
		} catch (e) {
			console.error(`canvas-map: after ${method}`, e);
		}
		return result;
	};
	owner[method] = wrapped;
	return () => {
		if (owner[method] === wrapped) owner[method] = original;
	};
}

/**
 * Call `onChange` whenever a canvas changes: it asks to be saved after any change (the plugin's
 * own, a drag, typing), and undo and redo go through `applyHistory`, which saves through the view
 * instead. Wraps both on the prototype shared by every canvas.
 */
export function onCanvasChange(sample: InternalCanvas, onChange: (canvas: InternalCanvas) => void): () => void {
	const unwrapSave = wrapPrototype(sample, "requestSave", onChange);
	const unwrapHistory = wrapPrototype(sample, "applyHistory", onChange);
	return () => {
		unwrapHistory();
		unwrapSave();
	};
}

/**
 * Call `onLoad` whenever a canvas takes in a whole file (`setData`): when it is opened, and when
 * it is reloaded because the file changed outside Obsidian. Undo and redo don't go through it.
 */
export function onCanvasLoad(sample: InternalCanvas, onLoad: (canvas: InternalCanvas) => void): () => void {
	return wrapPrototype(sample, "setData", onLoad);
}

/** Call `after` each time any edge redraws its path (`updatePath`, on the edges' shared prototype). */
export function onEdgePath(sample: InternalEdge, after: (edge: InternalEdge) => void): () => void {
	return wrapPrototype(sample, "updatePath", after);
}

/** Call `after` whenever a canvas's selection changes (`updateSelection`, on the canvases' shared prototype). */
export function onSelectionChange(sample: InternalCanvas, after: (canvas: InternalCanvas) => void): () => void {
	return wrapPrototype(sample, "updateSelection", after);
}

/** Callbacks added to one drag. `end` runs after Obsidian's own, which has already saved the drop. */
export interface DragHooks {
	move?(event: PointerEvent): void;
	end?(event: PointerEvent): void;
	/** After the drag ends or is cancelled. */
	cleanup?(): void;
}

interface DragCallbacks {
	move?: (event: PointerEvent) => void;
	end?: (event: PointerEvent) => void;
	cleanup?: () => void;
	[key: string]: unknown;
}

/**
 * Follow every drag on a canvas: moving a selection, drawing an edge, resizing. Each goes through
 * `handleDragWithPan(downEvent, callbacks)`, wrapped here on the canvases' shared prototype.
 * `start` sees the pointerdown and may return hooks to run alongside the drag's own callbacks.
 */
export function onDrag(sample: InternalCanvas, start: (canvas: InternalCanvas, down: PointerEvent) => DragHooks | null): () => void {
	let proto = Object.getPrototypeOf(sample) as object | null;
	while (proto && !Object.prototype.hasOwnProperty.call(proto, "handleDragWithPan")) proto = Object.getPrototypeOf(proto) as object | null;
	if (!proto) return () => undefined;
	const owner = proto as { handleDragWithPan: (this: InternalCanvas, down: PointerEvent, callbacks: DragCallbacks) => unknown };
	const original = owner.handleDragWithPan;
	const guard = (label: string, fn: () => void) => {
		try {
			fn();
		} catch (e) {
			console.error(`canvas-map: drag ${label}`, e);
		}
	};
	const wrapped = function (this: InternalCanvas, down: PointerEvent, callbacks: DragCallbacks) {
		let hooks: DragHooks | null = null;
		guard("start", () => (hooks = start(this, down)));
		const h = hooks as DragHooks | null;
		if (!h) return original.call(this, down, callbacks);
		return original.call(this, down, {
			...callbacks,
			move: (event: PointerEvent) => {
				callbacks.move?.(event);
				guard("move", () => h.move?.(event));
			},
			end: (event: PointerEvent) => {
				callbacks.end?.(event);
				guard("end", () => h.end?.(event));
			},
			cleanup: () => {
				callbacks.cleanup?.();
				guard("cleanup", () => h.cleanup?.());
			},
		});
	};
	owner.handleDragWithPan = wrapped;
	return () => {
		if (owner.handleDragWithPan === wrapped) owner.handleDragWithPan = original;
	};
}
