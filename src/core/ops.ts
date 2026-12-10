/**
 * Pure mind-map operations (proposal sections 3 and 4).
 *
 * Every operation takes a `CanvasData`, never mutates it, and returns an `OpResult`: the new
 * data, the node to select afterwards, and whether anything changed. When an operation doesn't
 * apply (promoting a first-level node, moving the first sibling up, and so on) it returns the
 * input object itself with `changed: false`. Passing an id that isn't a placed node throws.
 *
 * Operations only touch what they change: the nodes and edges they create, move or remove, and
 * the `order` of the sibling lists they edit. New nodes get a provisional position next to their
 * parent; the layout phase replaces it.
 */

import { deepEqual } from "./equal";
import { randomId } from "./ids";
import {
	buildForest,
	isDescendantOrSelf,
	layoutOf,
	sameSideSiblings,
	subtreeIds,
	type Forest,
	type Issue,
	type IssueKind,
	type TreeNode,
} from "./model";
import { mediaSize, parseEmbed, type EmbedResolver } from "./media";
import type { OutlineItem } from "./outline";
import {
	DEFAULT_LAYOUT,
	type BranchSide,
	type CanvasData,
	type CanvasEdge,
	type CanvasNode,
	type EdgeMindmap,
	type LayoutMode,
	type NodeMindmap,
	type NodeSide,
} from "./types";

export const DEFAULTS = {
	nodeWidth: 160,
	nodeHeight: 50,
	rootWidth: 180,
	rootHeight: 60,
	levelGap: 80,
	siblingGap: 20,
} as const;

export interface OpOptions {
	/** Id generator for new nodes and edges. Defaults to random 16-character hex ids. */
	newId?: () => string;
}

export interface OpResult {
	data: CanvasData;
	/** The node to select afterwards, or null for none. */
	focus: string | null;
	changed: boolean;
}

// ---------------------------------------------------------------------------
// Draft: a mutable working copy of the input

class Draft {
	readonly input: CanvasData;
	readonly data: CanvasData;
	forest!: Forest;
	private nodeMap = new Map<string, CanvasNode>();
	private edgeMap = new Map<string, CanvasEdge>();
	private usedIds = new Set<string>();
	private readonly newId: () => string;

	constructor(input: CanvasData, options: OpOptions) {
		this.input = input;
		this.data = structuredClone(input);
		this.newId = options.newId ?? randomId;
		this.reindex();
	}

	/** Rebuild the lookup maps and the forest after a structural change. */
	reindex(): void {
		this.nodeMap = new Map();
		this.edgeMap = new Map();
		for (const node of this.data.nodes) {
			if (!this.nodeMap.has(node.id)) this.nodeMap.set(node.id, node);
			this.usedIds.add(node.id);
		}
		for (const edge of this.data.edges) {
			if (!this.edgeMap.has(edge.id)) this.edgeMap.set(edge.id, edge);
			this.usedIds.add(edge.id);
		}
		this.forest = buildForest(this.data);
	}

	tree(id: string): TreeNode {
		const node = this.forest.nodes.get(id);
		if (!node) throw new Error(`Node "${id}" is not part of the mind map.`);
		return node;
	}

	node(id: string): CanvasNode {
		const node = this.nodeMap.get(id);
		if (!node) throw new Error(`Node "${id}" doesn't exist.`);
		return node;
	}

	edge(id: string): CanvasEdge {
		const edge = this.edgeMap.get(id);
		if (!edge) throw new Error(`Edge "${id}" doesn't exist.`);
		return edge;
	}

	freshId(): string {
		for (let attempt = 0; attempt < 1000; attempt++) {
			const id = this.newId();
			if (!this.usedIds.has(id)) {
				this.usedIds.add(id);
				return id;
			}
		}
		throw new Error("Couldn't generate an unused id.");
	}

	addNode(node: CanvasNode): void {
		this.data.nodes.push(node);
		this.nodeMap.set(node.id, node);
	}

	addEdge(edge: CanvasEdge): void {
		this.data.edges.push(edge);
		this.edgeMap.set(edge.id, edge);
	}

	removeNodes(ids: Set<string>): void {
		this.data.nodes = this.data.nodes.filter((n) => !ids.has(n.id));
		this.data.edges = this.data.edges.filter((e) => !ids.has(e.fromNode) && !ids.has(e.toNode));
	}

	setMeta<K extends keyof NodeMindmap>(id: string, key: K, value: NodeMindmap[K] | undefined): void {
		const node = this.node(id);
		if (value === undefined) {
			if (!node.mindmap || !(key in node.mindmap)) return;
			delete node.mindmap[key];
			if (Object.keys(node.mindmap).length === 0) delete node.mindmap;
		} else {
			node.mindmap = { ...node.mindmap, [key]: value };
		}
	}

	setEdgeMeta<K extends keyof EdgeMindmap>(id: string, key: K, value: EdgeMindmap[K]): void {
		const edge = this.edge(id);
		edge.mindmap = { ...edge.mindmap, [key]: value };
	}

	/** Write `order` 0..n-1 for a sibling list, touching only nodes whose order changes. */
	writeOrders(ids: string[]): void {
		ids.forEach((id, i) => {
			if (this.node(id).mindmap?.order !== i) this.setMeta(id, "order", i);
		});
	}

	expand(id: string): void {
		this.setMeta(id, "collapsed", undefined);
	}

	/** A node that lost its last child shouldn't stay collapsed. Call after `reindex`. */
	expandIfLeaf(id: string | null): void {
		if (id !== null && this.tree(id).children.length === 0) this.expand(id);
	}

	/** The effective side of a new or moved first-level branch under `rootId`. */
	mainSide(rootId: string, preferred?: BranchSide | null): BranchSide | null {
		const layout = this.tree(rootId).layout;
		if (layout === "right") return "right";
		if (layout === "left") return "left";
		if (layout === "down") return null;
		if (preferred) return preferred;
		// Balanced: put it on the lighter side, by number of nodes. A tie goes right.
		let left = 0;
		let right = 0;
		for (const child of this.tree(rootId).children) {
			const size = subtreeIds(this.forest, child).length;
			if (this.tree(child).side === "left") left += size;
			else right += size;
		}
		return left < right ? "left" : "right";
	}

	/**
	 * Store `side` on a node that is (now) first-level in a tree with the given layout, or clear
	 * it on a deeper one. Outside balanced layout a stored side is kept, so switching back to
	 * balanced restores the arrangement.
	 */
	storeMainSide(id: string, side: BranchSide | null, isMain: boolean, layout: LayoutMode): void {
		if (!isMain) this.setMeta(id, "side", undefined);
		else if (layout === "balanced" && side) this.setMeta(id, "side", side);
	}

	/**
	 * After moving a subtree under a parent: recompute `fromSide`/`toSide` for its tree edges,
	 * and clear `side` on its descendants, which are now at depth 2 or deeper (they may have been
	 * first-level when the moved node was a root). Call after `reindex`.
	 */
	settleMovedSubtree(id: string): void {
		for (const nodeId of subtreeIds(this.forest, id)) {
			const tree = this.tree(nodeId);
			if (nodeId !== id) this.setMeta(nodeId, "side", undefined);
			if (tree.parentEdge !== null) Object.assign(this.edge(tree.parentEdge), treeEdgeSides(tree.layout, tree.side));
		}
	}

	result(focus: string | null): OpResult {
		const changed = !deepEqual(this.input, this.data);
		return { data: changed ? this.data : this.input, focus, changed };
	}
}

export function treeEdgeSides(layout: LayoutMode, side: BranchSide | null): { fromSide: NodeSide; toSide: NodeSide } {
	if (layout === "down") return { fromSide: "bottom", toSide: "top" };
	return side === "left" ? { fromSide: "left", toSide: "right" } : { fromSide: "right", toSide: "left" };
}

function clampIndex(index: number, length: number): number {
	return Math.max(0, Math.min(length, Math.trunc(index)));
}

// ---------------------------------------------------------------------------
// Creating nodes

/**
 * A rough position for a new node, next to its same-side neighbours or beside its parent.
 * Layout replaces it; it only has to be sensible if layout doesn't run.
 */
function provisionalPosition(
	d: Draft,
	parentId: string,
	siblings: string[],
	index: number,
	side: BranchSide | null,
	width: number,
	height: number,
): { x: number; y: number } {
	const parent = d.node(parentId);
	const sameSide = (id: string) => d.forest.nodes.get(id)?.side === side;
	const before = siblings.slice(0, index).filter(sameSide).at(-1);
	const after = siblings.slice(index).filter(sameSide)[0];
	const prev = before === undefined ? undefined : d.node(before);
	const next = after === undefined ? undefined : d.node(after);
	const { levelGap, siblingGap } = DEFAULTS;

	if (d.tree(parentId).layout === "down") {
		const y = parent.y + parent.height + levelGap;
		if (prev) return { x: prev.x + prev.width + siblingGap, y: prev.y };
		if (next) return { x: next.x - siblingGap - width, y: next.y };
		return { x: Math.round(parent.x + parent.width / 2 - width / 2), y };
	}
	const anchor = prev ?? next;
	const x = anchor
		? side === "left"
			? anchor.x + anchor.width - width
			: anchor.x
		: side === "left"
			? parent.x - levelGap - width
			: parent.x + parent.width + levelGap;
	if (prev) return { x, y: prev.y + prev.height + siblingGap };
	if (next) return { x, y: next.y - siblingGap - height };
	return { x, y: Math.round(parent.y + parent.height / 2 - height / 2) };
}

/** What a new node holds: text, or a vault file (an image, a PDF, a note) at a given size. */
type NewContent = string | { file: string; subpath?: string; width: number; height: number };

/** Insert a new node (empty text by default) as a child of `parentId` at `index`. Returns its id. */
function insertNewNode(d: Draft, parentId: string, index: number | undefined, content: NewContent, preferredSide?: BranchSide | null): string {
	const parent = d.tree(parentId);
	const isMain = parent.depth === 0;
	const side = isMain ? d.mainSide(parentId, preferredSide) : parent.side;
	const children = [...parent.children];
	const at = clampIndex(index ?? children.length, children.length);
	const { width, height } = typeof content === "string" ? { width: DEFAULTS.nodeWidth, height: DEFAULTS.nodeHeight } : content;
	const { x, y } = provisionalPosition(d, parentId, children, at, side, width, height);

	const id = d.freshId();
	const mindmap: NodeMindmap = {};
	if (isMain && parent.layout === "balanced" && side) mindmap.side = side;
	if (typeof content === "string") d.addNode({ id, type: "text", text: content, x, y, width, height, mindmap });
	else d.addNode({ id, type: "file", file: content.file, ...(content.subpath ? { subpath: content.subpath } : {}), x, y, width, height, mindmap });
	d.addEdge({
		id: d.freshId(),
		fromNode: parentId,
		toNode: id,
		...treeEdgeSides(parent.layout, side),
		toEnd: "none",
		mindmap: { tree: true },
	});
	children.splice(at, 0, id);
	d.writeOrders(children);
	d.expand(parentId);
	return id;
}

/** Tab: a new child, appended (or at `index`), selected. Expands a collapsed parent. */
export function addChild(data: CanvasData, parentId: string, options: OpOptions & { index?: number; text?: string } = {}): OpResult {
	const d = new Draft(data, options);
	const id = insertNewNode(d, parentId, options.index, options.text ?? "");
	return d.result(id);
}

export interface PasteOptions extends OpOptions {
	/** Finds the vault file an embed names. Without one, or when it finds none, the link is used as written. */
	resolveEmbed?: EmbedResolver;
}

/** A file node's content for an item that is a single embed (`![[photo.png]]`), else its text. */
function itemContent(text: string, resolve?: EmbedResolver): NewContent {
	const embed = parseEmbed(text);
	if (!embed) return text;
	const found = resolve?.(embed) ?? null;
	const file = found?.path ?? embed.link;
	return { file, ...(embed.subpath ? { subpath: embed.subpath } : {}), ...mediaSize(file, embed, found?.natural) };
}

/**
 * Paste a Markdown outline (proposal 4.4): each item becomes a text node, appended under
 * `parentId` with the outline's nesting. An item that is only an embed (`![[photo.png]]`,
 * `![](file.pdf)`) becomes a file node instead, so the image or PDF shows at a usable size and is
 * never fitted to text. Expands a collapsed parent. Selects the first new node.
 */
export function pasteOutline(data: CanvasData, parentId: string, items: readonly OutlineItem[], options: PasteOptions = {}): OpResult {
	const d = new Draft(data, options);
	d.tree(parentId);
	if (items.length === 0) return d.result(parentId);
	let first: string | null = null;
	const add = (parent: string, item: OutlineItem): void => {
		const id = insertNewNode(d, parent, undefined, itemContent(item.text, options.resolveEmbed));
		first ??= id;
		d.reindex();
		for (const child of item.children) add(id, child);
	};
	for (const item of items) add(parentId, item);
	return d.result(first);
}

/**
 * Enter / Shift+Enter: a new sibling after (or `before`) the node, on the same side.
 * On a root there are no siblings, so it adds a child (first child when `before`).
 */
export function addSibling(data: CanvasData, nodeId: string, options: OpOptions & { before?: boolean; text?: string } = {}): OpResult {
	const d = new Draft(data, options);
	const node = d.tree(nodeId);
	const text = options.text ?? "";
	if (node.parent === null) {
		return d.result(insertNewNode(d, nodeId, options.before ? 0 : undefined, text));
	}
	const index = d.tree(node.parent).children.indexOf(nodeId);
	const id = insertNewNode(d, node.parent, options.before ? index : index + 1, text, node.side);
	return d.result(id);
}

/** Cmd/Ctrl+D: copy the node and its subtree (with internal relations) as its next sibling. */
export function duplicateSubtree(data: CanvasData, nodeId: string, options: OpOptions = {}): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	const ids = subtreeIds(d.forest, nodeId);
	const idSet = new Set(ids);
	const copyOf = new Map(ids.map((id) => [id, d.freshId()] as const));

	const nodes = ids.map((id) => d.node(id));
	const top = Math.min(...nodes.map((n) => n.y));
	const bottom = Math.max(...nodes.map((n) => n.y + n.height));
	const left = Math.min(...nodes.map((n) => n.x));
	const right = Math.max(...nodes.map((n) => n.x + n.width));
	const [dx, dy] = tree.layout === "down" ? [right - left + DEFAULTS.siblingGap, 0] : [0, bottom - top + DEFAULTS.siblingGap];

	for (const node of nodes) {
		d.addNode({ ...structuredClone(node), id: copyOf.get(node.id) as string, x: node.x + dx, y: node.y + dy });
	}
	for (const edge of [...d.data.edges]) {
		if (idSet.has(edge.fromNode) && idSet.has(edge.toNode)) {
			d.addEdge({
				...structuredClone(edge),
				id: d.freshId(),
				fromNode: copyOf.get(edge.fromNode) as string,
				toNode: copyOf.get(edge.toNode) as string,
			});
		}
	}
	const copy = copyOf.get(nodeId) as string;
	if (tree.parent !== null && tree.parentEdge !== null) {
		d.addEdge({ ...structuredClone(d.edge(tree.parentEdge)), id: d.freshId(), toNode: copy });
		const siblings = [...d.tree(tree.parent).children];
		siblings.splice(siblings.indexOf(nodeId) + 1, 0, copy);
		d.writeOrders(siblings);
	}
	return d.result(copy);
}

// ---------------------------------------------------------------------------
// Removing nodes

/**
 * Delete/Backspace: remove the node and its whole subtree, with every edge that touches them.
 * Selects the previous sibling on the same side, or else the parent.
 */
export function deleteSubtree(data: CanvasData, nodeId: string, options: OpOptions = {}): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	let focus: string | null = null;
	if (tree.parent !== null) {
		const sameSide = sameSideSiblings(d.forest, nodeId);
		focus = sameSide[sameSide.indexOf(nodeId) - 1] ?? tree.parent;
	}
	d.removeNodes(new Set(subtreeIds(d.forest, nodeId)));
	d.reindex();
	if (tree.parent !== null) d.writeOrders(d.tree(tree.parent).children);
	d.expandIfLeaf(tree.parent);
	return d.result(focus);
}

// ---------------------------------------------------------------------------
// Moving nodes in the tree

/**
 * Shift+Tab: the node (with its subtree) becomes a sibling of its parent, placed right after
 * it. First-level nodes and roots can't be promoted.
 */
export function promote(data: CanvasData, nodeId: string, options: OpOptions = {}): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	if (tree.depth < 2 || tree.parent === null || tree.parentEdge === null) return d.result(nodeId);
	const parent = d.tree(tree.parent);
	const grandparentId = parent.parent as string;
	const grandparent = d.tree(grandparentId);

	const oldSiblings = parent.children.filter((c) => c !== nodeId);
	const newSiblings = [...grandparent.children];
	newSiblings.splice(newSiblings.indexOf(parent.id) + 1, 0, nodeId);

	d.edge(tree.parentEdge).fromNode = grandparentId;
	d.setEdgeMeta(tree.parentEdge, "tree", true);
	d.storeMainSide(nodeId, parent.side, grandparent.depth === 0, grandparent.layout);
	d.writeOrders(oldSiblings);
	d.writeOrders(newSiblings);
	d.reindex();
	d.settleMovedSubtree(nodeId);
	d.expandIfLeaf(parent.id);
	return d.result(nodeId);
}

/**
 * Tab-style indent: the node becomes the last child of its previous same-side sibling.
 * Does nothing for a root or a first sibling.
 */
export function demote(data: CanvasData, nodeId: string, options: OpOptions = {}): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	if (tree.parent === null || tree.parentEdge === null) return d.result(nodeId);
	const sameSide = sameSideSiblings(d.forest, nodeId);
	const newParentId = sameSide[sameSide.indexOf(nodeId) - 1];
	if (newParentId === undefined) return d.result(nodeId);

	const oldSiblings = d.tree(tree.parent).children.filter((c) => c !== nodeId);
	const newSiblings = [...d.tree(newParentId).children, nodeId];
	d.edge(tree.parentEdge).fromNode = newParentId;
	d.setEdgeMeta(tree.parentEdge, "tree", true);
	d.storeMainSide(nodeId, null, false, tree.layout);
	d.expand(newParentId);
	d.writeOrders(oldSiblings);
	d.writeOrders(newSiblings);
	d.reindex();
	d.settleMovedSubtree(nodeId);
	d.expandIfLeaf(tree.parent);
	return d.result(nodeId);
}

/**
 * Cmd/Ctrl+Up/Down: swap the node with its previous (-1) or next (+1) sibling on the same side.
 * Does nothing at either end of the list, or on a root.
 */
export function moveAmongSiblings(data: CanvasData, nodeId: string, delta: -1 | 1, options: OpOptions = {}): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	if (tree.parent === null) return d.result(nodeId);
	const sameSide = sameSideSiblings(d.forest, nodeId);
	const other = sameSide[sameSide.indexOf(nodeId) + delta];
	if (other === undefined) return d.result(nodeId);
	const siblings = [...d.tree(tree.parent).children];
	const i = siblings.indexOf(nodeId);
	const j = siblings.indexOf(other);
	siblings[i] = other;
	siblings[j] = nodeId;
	d.writeOrders(siblings);
	return d.result(nodeId);
}

export const moveUp = (data: CanvasData, nodeId: string, options?: OpOptions) => moveAmongSiblings(data, nodeId, -1, options);
export const moveDown = (data: CanvasData, nodeId: string, options?: OpOptions) => moveAmongSiblings(data, nodeId, 1, options);

/** Can `nodeId` be moved under `newParentId`? Not onto itself or into its own subtree. */
export function canReparent(data: CanvasData, nodeId: string, newParentId: string): boolean {
	const forest = buildForest(data);
	return forest.nodes.has(nodeId) && forest.nodes.has(newParentId) && !isDescendantOrSelf(forest, newParentId, nodeId);
}

/**
 * Drag and drop: move the node (with its subtree) under `newParentId` at `index` among the new
 * siblings (default: last). `side` picks the side when the new parent is a root in balanced
 * layout; without it a node keeps its side if it stays under the same root, or goes to the
 * lighter side. A root can be moved under another tree, and loses its root mark. Moving a node
 * into its own subtree does nothing.
 */
export function reparent(
	data: CanvasData,
	nodeId: string,
	newParentId: string,
	options: OpOptions & { index?: number; side?: BranchSide } = {},
): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	const newParent = d.tree(newParentId);
	if (isDescendantOrSelf(d.forest, newParentId, nodeId)) return d.result(nodeId);

	const isMain = newParent.depth === 0;
	const keepSide = tree.depth === 1 && tree.root === newParentId ? tree.side : undefined;
	const side = isMain ? d.mainSide(newParentId, options.side ?? keepSide) : null;

	if (tree.parent !== null && tree.parent !== newParentId) {
		d.writeOrders(d.tree(tree.parent).children.filter((c) => c !== nodeId));
	}
	const siblings = newParent.children.filter((c) => c !== nodeId);
	siblings.splice(clampIndex(options.index ?? siblings.length, siblings.length), 0, nodeId);

	if (tree.parentEdge !== null) {
		d.edge(tree.parentEdge).fromNode = newParentId;
		d.setEdgeMeta(tree.parentEdge, "tree", true);
	} else {
		d.addEdge({ id: d.freshId(), fromNode: newParentId, toNode: nodeId, toEnd: "none", mindmap: { tree: true } });
	}
	// No longer a root: drop the root mark and any per-tree layout.
	d.setMeta(nodeId, "role", undefined);
	d.setMeta(nodeId, "layout", undefined);
	d.storeMainSide(nodeId, side, isMain, newParent.layout);
	d.expand(newParentId);
	d.writeOrders(siblings);
	d.reindex();
	d.settleMovedSubtree(nodeId);
	d.expandIfLeaf(tree.parent);
	return d.result(nodeId);
}

/**
 * Pin a node where it is, or unpin it. Layout keeps a pinned node's position and lays out its
 * subtree from there. A root always keeps its position, so pinning one does nothing.
 */
export function togglePin(data: CanvasData, nodeId: string, options: OpOptions = {}): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	if (tree.parent !== null) d.setMeta(nodeId, "pinned", d.node(nodeId).mindmap?.pinned === true ? undefined : true);
	return d.result(nodeId);
}

/**
 * Unpin every node, so that layout places them all again: on the whole canvas, or in one tree
 * (`root`). Returns the input unchanged when nothing was pinned.
 */
export function unpinAll(data: CanvasData, options: OpOptions & { root?: string } = {}): OpResult {
	const d = new Draft(data, options);
	for (const [id, tree] of d.forest.nodes) {
		if (options.root !== undefined && tree.root !== options.root) continue;
		d.setMeta(id, "pinned", undefined);
	}
	return d.result(null);
}

/**
 * Change the layout of the whole canvas, or of one tree (`root`). A tree's own layout is cleared
 * when it matches the canvas's. Trees that end up balanced give each first-level node without a
 * stored side one, filling the lighter side first; stored sides are kept, so switching away from
 * balanced and back restores the arrangement. Tree edge sides follow the new layout.
 */
export function setLayout(data: CanvasData, layout: LayoutMode, options: OpOptions & { root?: string } = {}): OpResult {
	const d = new Draft(data, options);
	const canvasLayout = layoutOf(d.data);
	if (options.root !== undefined) {
		const root = d.tree(options.root);
		if (root.parent !== null) return d.result(options.root);
		d.setMeta(options.root, "layout", layout === canvasLayout ? undefined : layout);
	} else {
		d.data.mindmap = { ...d.data.mindmap, version: 1, layout };
		// A tree whose own layout now matches the canvas's no longer needs it.
		for (const root of d.forest.roots) if (d.node(root).mindmap?.layout === layout) d.setMeta(root, "layout", undefined);
	}
	d.reindex();

	const roots = options.root !== undefined ? [options.root] : d.forest.roots;
	for (const rootId of roots) {
		const root = d.tree(rootId);
		if (root.layout === "balanced") {
			let left = 0;
			let right = 0;
			const unsided: string[] = [];
			for (const child of root.children) {
				const stored = d.node(child).mindmap?.side;
				const size = subtreeIds(d.forest, child).length;
				if (stored === "left") left += size;
				else if (stored === "right") right += size;
				else unsided.push(child);
			}
			for (const child of unsided) {
				const side: BranchSide = left < right ? "left" : "right";
				d.setMeta(child, "side", side);
				if (side === "left") left += subtreeIds(d.forest, child).length;
				else right += subtreeIds(d.forest, child).length;
			}
		}
	}
	d.reindex();
	for (const rootId of roots) {
		for (const id of subtreeIds(d.forest, rootId)) {
			const tree = d.tree(id);
			if (tree.parentEdge !== null) Object.assign(d.edge(tree.parentEdge), treeEdgeSides(tree.layout, tree.side));
		}
	}
	return d.result(options.root ?? null);
}

/** Cmd/Ctrl+.: fold or unfold the node's children. Does nothing on a leaf. */
export function toggleCollapse(data: CanvasData, nodeId: string, options: OpOptions = {}): OpResult {
	const d = new Draft(data, options);
	const tree = d.tree(nodeId);
	if (tree.children.length > 0) d.setMeta(nodeId, "collapsed", tree.collapsed ? undefined : true);
	return d.result(nodeId);
}

// ---------------------------------------------------------------------------
// Whole-canvas operations

/**
 * Write down what the forest inferred, so later reads don't depend on inference:
 * - every edge gets `mindmap.tree` (true or false); tree edges get `toEnd: "none"` and sides,
 * - every sibling list gets contiguous `order`,
 * - first-level nodes in balanced layout get `side`; `side` is cleared on roots and deeper nodes,
 * - `collapsed` is cleared on leaves,
 * - dangling edges are removed.
 * Returns the issues found before normalizing.
 */
export function normalize(data: CanvasData, options: OpOptions = {}): OpResult & { issues: Issue[] } {
	const d = new Draft(data, options);
	const forest = d.forest;
	const dangling = new Set(forest.dangling);
	d.data.edges = d.data.edges.filter((e) => !dangling.has(e.id));
	d.reindex();

	const treeEdges = new Set(forest.treeEdges);
	const relations = new Set(forest.relations);
	for (const edge of d.data.edges) {
		if (treeEdges.has(edge.id)) {
			d.setEdgeMeta(edge.id, "tree", true);
			edge.toEnd = "none";
			const child = d.tree(edge.toNode);
			Object.assign(edge, treeEdgeSides(child.layout, child.side));
		} else if (relations.has(edge.id)) {
			d.setEdgeMeta(edge.id, "tree", false);
		}
	}
	for (const tree of forest.nodes.values()) {
		d.writeOrders(tree.children);
		if (tree.depth === 1) d.storeMainSide(tree.id, tree.side, true, tree.layout);
		else d.setMeta(tree.id, "side", undefined);
		if (tree.children.length === 0) d.setMeta(tree.id, "collapsed", undefined);
	}
	return { ...d.result(null), issues: forest.issues };
}

/** Issues that stop a canvas from being converted: anything that isn't a clean forest. */
const BLOCKING: ReadonlySet<IssueKind> = new Set<IssueKind>([
	"duplicate-node-id",
	"duplicate-edge-id",
	"group",
	"group-edge",
	"multiple-parents",
	"cycle",
	"parent-of-root",
]);

export type ConvertResult = { ok: true; data: CanvasData; issues: Issue[] } | { ok: false; issues: Issue[] };

/**
 * "Convert canvas to mind map": only when the canvas is already one or more clean trees.
 * Otherwise returns the issues that stand in the way, and the canvas is left alone.
 */
export function convertToMindmap(data: CanvasData, options: OpOptions & { layout?: LayoutMode } = {}): ConvertResult {
	const forest = buildForest(data);
	const blocking = forest.issues.filter((i) => BLOCKING.has(i.kind));
	if (blocking.length > 0) return { ok: false, issues: blocking };
	const marked: CanvasData = {
		...data,
		mindmap: { ...data.mindmap, version: 1, layout: options.layout ?? data.mindmap?.layout ?? DEFAULT_LAYOUT },
	};
	const result = normalize(marked, options);
	return { ok: true, data: result.data, issues: result.issues };
}

/** "New mind map": a mind-map canvas with one empty root, selected. */
export function newMindmap(options: OpOptions & { text?: string; layout?: LayoutMode } = {}): OpResult {
	const id = (options.newId ?? randomId)();
	const data: CanvasData = {
		mindmap: { version: 1, layout: options.layout ?? DEFAULT_LAYOUT },
		nodes: [
			{
				id,
				type: "text",
				text: options.text ?? "",
				x: 0,
				y: 0,
				width: DEFAULTS.rootWidth,
				height: DEFAULTS.rootHeight,
				mindmap: { role: "root" },
			},
		],
		edges: [],
	};
	return { data, focus: id, changed: true };
}
