/**
 * Mouse and drag (proposal 4.3): what a dropped node or a hand-drawn edge does to the tree. Pure,
 * like the rest of the core: the adapter reports where the pointer was and what changed, and gets
 * back the new data.
 *
 * Dropping a node:
 * - on the middle of another node makes it that node's last child (reparent);
 * - on the leading or trailing quarter of a node, along its siblings' axis (top and bottom, or left
 *   and right in the `down` layout), puts it before or after that node among its siblings
 *   (reorder, or reparent and reorder). A root has no siblings, so all of it means "child";
 * - anywhere else pins it where it was dropped, if it ended up clear of the rest of its tree and
 *   moved far enough to be deliberate. Otherwise it snaps back. A root just moves, taking its tree.
 * Nodes in the dragged subtree, and nodes hidden by folding, are never drop targets.
 *
 * Drawing an edge between two existing nodes makes a relation, unless Alt was held, which makes it
 * a tree edge: the target moves under the source, with its subtree.
 */

import { buildForest, isDescendantOrSelf, subtreeIds, type Forest } from "./model";
import { normalize, reparent, type OpOptions, type OpResult } from "./ops";
import type { Point } from "./layout";
import type { BranchSide, CanvasData, CanvasNode } from "./types";

export type DropZone = "child" | "before" | "after";

export interface DropTarget {
	/** The node under the pointer. */
	node: string;
	zone: DropZone;
	/** The new parent, and the index among its children (the dragged node left out). */
	parent: string;
	index: number;
	/** The side, when the new parent is a balanced root. */
	side?: BranchSide;
}

/** How far a node must be dragged (canvas units) before a drop clear of its tree pins it. */
export const PIN_DISTANCE = 40;
/** The share of a node, at each end of its siblings' axis, that means "before" or "after". */
const EDGE_ZONE = 0.25;

function contains(node: CanvasNode, p: Point): boolean {
	return p.x >= node.x && p.x <= node.x + node.width && p.y >= node.y && p.y <= node.y + node.height;
}

function boxesOverlap(a: Box, b: Box): boolean {
	return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

interface Box {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

function boxOf(node: CanvasNode): Box {
	return { minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height };
}

/**
 * The drop target under `point` for the dragged node, or null when there is none. Later nodes in
 * the file are drawn on top, so they win where nodes overlap.
 */
export function dropTarget(data: CanvasData, draggedId: string, point: Point, forest: Forest = buildForest(data)): DropTarget | null {
	if (!forest.nodes.has(draggedId)) return null;
	let hit: CanvasNode | undefined;
	for (const node of data.nodes) {
		const tree = forest.nodes.get(node.id);
		if (!tree || tree.hidden || isDescendantOrSelf(forest, node.id, draggedId)) continue;
		if (contains(node, point)) hit = node;
	}
	if (!hit) return null;
	const target = forest.nodes.get(hit.id)!;

	let zone: DropZone = "child";
	if (target.parent !== null) {
		const vertical = target.layout !== "down";
		const offset = vertical ? (point.y - hit.y) / hit.height : (point.x - hit.x) / hit.width;
		if (offset < EDGE_ZONE) zone = "before";
		else if (offset > 1 - EDGE_ZONE) zone = "after";
	}

	if (zone === "child") {
		const children = target.children.filter((c) => c !== draggedId);
		const side = target.parent === null && target.layout === "balanced" ? (point.x < hit.x + hit.width / 2 ? "left" : "right") : undefined;
		return { node: hit.id, zone, parent: hit.id, index: children.length, ...(side ? { side } : {}) };
	}
	const parent = forest.nodes.get(target.parent!)!;
	const siblings = parent.children.filter((c) => c !== draggedId);
	const index = siblings.indexOf(hit.id) + (zone === "after" ? 1 : 0);
	const side = parent.parent === null && target.side !== null && parent.layout === "balanced" ? target.side : undefined;
	return { node: hit.id, zone, parent: parent.id, index, ...(side ? { side } : {}) };
}

export interface DropOptions extends OpOptions {
	/** Where the dragged node was before the drag. */
	from: Point;
}

/**
 * Apply a drop. `data` is the canvas as the drag left it, with the dragged node at its new
 * position. With a target, the node moves there; without one, it is pinned where it is (when it
 * was dragged clear of its tree), or left for layout to put back. The result still needs laying
 * out: the trees to lay out are the node's old and new ones.
 */
export function applyDrop(data: CanvasData, draggedId: string, target: DropTarget | null, options: DropOptions): OpResult {
	const normalized = normalize(data, options).data;
	const forest = buildForest(normalized);
	const tree = forest.nodes.get(draggedId);
	if (!tree) return { data, focus: null, changed: false };
	if (target) {
		const result = reparent(normalized, draggedId, target.parent, { ...options, index: target.index, ...(target.side ? { side: target.side } : {}) });
		// Dropped onto a node: stop pinning it, layout places it now.
		return { ...result, data: setPinned(result.data, draggedId, false), changed: true };
	}
	if (tree.parent === null) return { data: normalized, focus: draggedId, changed: true };
	const node = normalized.nodes.find((n) => n.id === draggedId)!;
	const wasPinned = node.mindmap?.pinned === true;
	const moved = Math.hypot(node.x - options.from.x, node.y - options.from.y);
	const pin = wasPinned || (moved >= PIN_DISTANCE && clearOfTree(normalized, forest, draggedId));
	return { data: pin === wasPinned ? normalized : setPinned(normalized, draggedId, pin), focus: draggedId, changed: true };
}

/** Is the node's box clear of every other node in its tree, outside its own subtree? */
function clearOfTree(data: CanvasData, forest: Forest, id: string): boolean {
	const tree = forest.nodes.get(id)!;
	const own = new Set(subtreeIds(forest, id));
	const rest = subtreeIds(forest, tree.root).filter((n) => !own.has(n) && !forest.nodes.get(n)?.hidden);
	const byId = new Map(data.nodes.map((n) => [n.id, n]));
	const box = boxOf(byId.get(id)!);
	if (rest.length === 0) return true;
	const bounds = rest.map((n) => boxOf(byId.get(n)!)).reduce((a, b) => ({
		minX: Math.min(a.minX, b.minX),
		minY: Math.min(a.minY, b.minY),
		maxX: Math.max(a.maxX, b.maxX),
		maxY: Math.max(a.maxY, b.maxY),
	}));
	return !boxesOverlap(box, bounds);
}

function setPinned(data: CanvasData, id: string, pinned: boolean): CanvasData {
	const node = data.nodes.find((n) => n.id === id);
	if (!node || (node.mindmap?.pinned === true) === pinned) return data;
	return {
		...data,
		nodes: data.nodes.map((n) => {
			if (n.id !== id) return n;
			const { pinned: _old, ...rest } = n.mindmap ?? {};
			return { ...n, mindmap: pinned ? { ...rest, pinned: true } : rest };
		}),
	};
}

/**
 * A hand-drawn edge (proposal 4.3). Without Alt it is marked a relation, so it never becomes a
 * tree edge by inference. With Alt it is removed and its target moves under its source, with its
 * subtree; if that would make a cycle, it is kept as a relation instead.
 */
export function applyDrawnEdge(data: CanvasData, edgeId: string, makeTree: boolean, options: OpOptions = {}): OpResult {
	const edge = data.edges.find((e) => e.id === edgeId);
	if (!edge) return { data, focus: null, changed: false };
	const without: CanvasData = { ...data, edges: data.edges.filter((e) => e.id !== edgeId) };
	const forest = buildForest(without);
	const canTree = makeTree && forest.nodes.has(edge.fromNode) && forest.nodes.has(edge.toNode) && !isDescendantOrSelf(forest, edge.fromNode, edge.toNode);
	if (canTree) {
		const result = reparent(normalize(without, options).data, edge.toNode, edge.fromNode, options);
		return { ...result, data: setPinned(result.data, edge.toNode, false), changed: true };
	}
	const marked: CanvasData = {
		...data,
		edges: data.edges.map((e) => (e.id === edgeId ? { ...e, mindmap: { ...e.mindmap, tree: false } } : e)),
	};
	return { data: normalize(marked, options).data, focus: null, changed: true };
}
