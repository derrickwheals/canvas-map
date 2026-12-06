/**
 * Derives the mind-map forest from a JSON Canvas document (proposal section 2.1).
 *
 * Rules:
 * - Group nodes are not placed. They are reported as `unplaced` and left alone.
 * - An edge marked `mindmap.tree: false` is a relation.
 * - Candidate tree edges are those marked `tree: true` (taken first, in file order), then
 *   unmarked edges (in file order). A candidate becomes a tree edge unless the child already
 *   has a parent, it would close a cycle, the child is a marked root, or it touches a group.
 *   Rejected candidates are relations, and each rejection is reported as an issue.
 * - Edges that reference a node that doesn't exist are dangling: reported, and ignored.
 * - Every placed node without a tree parent is a root. This includes single nodes with no
 *   edges, and nodes that only have relations.
 * - Children are sorted by `mindmap.order`, then (for nodes without one) by position along the
 *   sibling axis (y, or x in a downward layout), then by file order.
 */

import {
	DEFAULT_LAYOUT,
	type BranchSide,
	type CanvasData,
	type CanvasEdge,
	type CanvasNode,
	type LayoutMode,
} from "./types";

export type IssueKind =
	| "duplicate-node-id"
	| "duplicate-edge-id"
	| "dangling-edge"
	| "group"
	| "group-edge"
	| "multiple-parents"
	| "cycle"
	| "parent-of-root";

export interface Issue {
	kind: IssueKind;
	message: string;
	nodeId?: string;
	edgeId?: string;
}

export interface TreeNode {
	id: string;
	parent: string | null;
	/** Tree edge from the parent, or null for a root. */
	parentEdge: string | null;
	/** Ordered children. */
	children: string[];
	depth: number;
	root: string;
	/** The first-level ancestor (the node itself at depth 1), or null for a root. */
	branch: string | null;
	/** Effective branch side for the current layout, or null for roots and in `down` layout. */
	side: BranchSide | null;
	/** True when the node has children and is marked collapsed. */
	collapsed: boolean;
	/** True when an ancestor is collapsed. */
	hidden: boolean;
	/** The layout of this node's tree: the root's override, else the canvas's. */
	layout: LayoutMode;
}

export interface Forest {
	/** The canvas's layout. A tree can override it: see `TreeNode.layout`. */
	layout: LayoutMode;
	/** Root ids in file order. */
	roots: string[];
	nodes: Map<string, TreeNode>;
	/** Tree edge ids, in file order. */
	treeEdges: string[];
	/** Relation edge ids (including rejected tree candidates), in file order. */
	relations: string[];
	/** Edge ids that reference a missing node. */
	dangling: string[];
	/** Node ids that are not part of any tree (groups). */
	unplaced: string[];
	issues: Issue[];
}

export function layoutOf(data: CanvasData): LayoutMode {
	return data.mindmap?.layout ?? DEFAULT_LAYOUT;
}

/** The layout of the tree rooted at `root`: its own override, else the canvas's. */
export function treeLayoutOf(data: CanvasData, root: CanvasNode | undefined): LayoutMode {
	const own = root?.mindmap?.layout;
	return typeof own === "string" && own !== "" ? own : layoutOf(data);
}

export function isMindmap(data: CanvasData): boolean {
	return typeof data.mindmap === "object" && data.mindmap !== null;
}

export function buildForest(data: CanvasData): Forest {
	const layout = layoutOf(data);
	const issues: Issue[] = [];

	// Index nodes. The first node with an id wins; duplicates are reported and skipped.
	const allNodes = new Map<string, CanvasNode>();
	const fileIndex = new Map<string, number>();
	data.nodes.forEach((node, i) => {
		if (allNodes.has(node.id)) {
			issues.push({ kind: "duplicate-node-id", nodeId: node.id, message: `Node id "${node.id}" is used more than once; only the first is used.` });
			return;
		}
		allNodes.set(node.id, node);
		fileIndex.set(node.id, i);
	});

	const unplaced: string[] = [];
	const placed = new Map<string, CanvasNode>();
	for (const node of allNodes.values()) {
		if (node.type === "group") {
			unplaced.push(node.id);
			issues.push({ kind: "group", nodeId: node.id, message: `Group "${node.label ?? node.id}" is not part of the mind map and is left untouched.` });
		} else {
			placed.set(node.id, node);
		}
	}

	// Index edges, dropping duplicates and dangling ones.
	const edges: CanvasEdge[] = [];
	const seenEdges = new Set<string>();
	const dangling: string[] = [];
	for (const edge of data.edges) {
		if (seenEdges.has(edge.id)) {
			issues.push({ kind: "duplicate-edge-id", edgeId: edge.id, message: `Edge id "${edge.id}" is used more than once; only the first is used.` });
			continue;
		}
		seenEdges.add(edge.id);
		if (!allNodes.has(edge.fromNode) || !allNodes.has(edge.toNode)) {
			dangling.push(edge.id);
			issues.push({ kind: "dangling-edge", edgeId: edge.id, message: `Edge "${edge.id}" points to a node that doesn't exist.` });
			continue;
		}
		edges.push(edge);
	}

	// Pick tree edges: explicit ones first, then unmarked ones, each in file order.
	const parentOf = new Map<string, string>();
	const parentEdgeOf = new Map<string, string>();
	const treeEdgeIds = new Set<string>();
	const candidates = [
		...edges.filter((e) => e.mindmap?.tree === true),
		...edges.filter((e) => e.mindmap?.tree === undefined),
	];

	const reject = (edge: CanvasEdge, kind: IssueKind, message: string) => {
		issues.push({ kind, edgeId: edge.id, nodeId: edge.toNode, message });
	};

	for (const edge of candidates) {
		const from = edge.fromNode;
		const to = edge.toNode;
		if (!placed.has(from) || !placed.has(to)) {
			if (edge.mindmap?.tree === true) {
				reject(edge, "group-edge", `Edge "${edge.id}" connects a group, so it is treated as a relation.`);
			}
			continue;
		}
		if (placed.get(to)?.mindmap?.role === "root") {
			reject(edge, "parent-of-root", `Edge "${edge.id}" points into the marked root "${to}", so it is treated as a relation.`);
			continue;
		}
		if (parentOf.has(to)) {
			reject(edge, "multiple-parents", `Node "${to}" already has a parent, so edge "${edge.id}" is treated as a relation.`);
			continue;
		}
		if (isAncestorOrSelf(parentOf, to, from)) {
			reject(edge, "cycle", `Edge "${edge.id}" would make a cycle, so it is treated as a relation.`);
			continue;
		}
		parentOf.set(to, from);
		parentEdgeOf.set(to, edge.id);
		treeEdgeIds.add(edge.id);
	}

	const treeEdges: string[] = [];
	const relations: string[] = [];
	for (const edge of edges) {
		(treeEdgeIds.has(edge.id) ? treeEdges : relations).push(edge.id);
	}

	// Ordered children.
	const childrenOf = new Map<string, string[]>();
	for (const id of placed.keys()) childrenOf.set(id, []);
	for (const [child, parent] of parentOf) childrenOf.get(parent)?.push(child);
	const rootOf = (id: string): string => {
		let current = id;
		for (let parent = parentOf.get(current); parent !== undefined; parent = parentOf.get(current)) current = parent;
		return current;
	};
	const layoutByRoot = new Map<string, LayoutMode>();
	const layoutUnder = (root: string): LayoutMode => {
		let found = layoutByRoot.get(root);
		if (found === undefined) {
			found = treeLayoutOf(data, placed.get(root));
			layoutByRoot.set(root, found);
		}
		return found;
	};
	const sortKey = (id: string, axis: "x" | "y") => {
		const node = placed.get(id) as CanvasNode;
		const order = node.mindmap?.order;
		return {
			order: typeof order === "number" && Number.isFinite(order) ? order : Number.POSITIVE_INFINITY,
			pos: axis === "x" ? node.x + node.width / 2 : node.y + node.height / 2,
			file: fileIndex.get(id) ?? 0,
		};
	};
	for (const [parent, list] of childrenOf) {
		if (list.length < 2) continue;
		const axis: "x" | "y" = layoutUnder(rootOf(parent)) === "down" ? "x" : "y";
		list.sort((a, b) => {
			const ka = sortKey(a, axis);
			const kb = sortKey(b, axis);
			if (ka.order !== kb.order) return ka.order < kb.order ? -1 : 1;
			return ka.pos - kb.pos || ka.file - kb.file;
		});
	}

	// Walk each tree from its root.
	const roots = [...placed.keys()].filter((id) => !parentOf.has(id));
	const nodes = new Map<string, TreeNode>();
	for (const root of roots) {
		const rootNode = placed.get(root) as CanvasNode;
		const treeLayout = layoutUnder(root);
		const stack: Array<{ id: string; depth: number; branch: string | null; side: BranchSide | null; hidden: boolean }> = [
			{ id: root, depth: 0, branch: null, side: null, hidden: false },
		];
		while (stack.length > 0) {
			const item = stack.pop() as (typeof stack)[number];
			const node = placed.get(item.id) as CanvasNode;
			const children = childrenOf.get(item.id) ?? [];
			const collapsed = node.mindmap?.collapsed === true && children.length > 0;
			nodes.set(item.id, {
				id: item.id,
				parent: parentOf.get(item.id) ?? null,
				parentEdge: parentEdgeOf.get(item.id) ?? null,
				children,
				depth: item.depth,
				root,
				branch: item.branch,
				side: item.side,
				collapsed,
				hidden: item.hidden,
				layout: treeLayout,
			});
			for (let i = children.length - 1; i >= 0; i--) {
				const child = children[i] as string;
				const isMain = item.depth === 0;
				stack.push({
					id: child,
					depth: item.depth + 1,
					branch: isMain ? child : item.branch,
					side: isMain ? mainBranchSide(treeLayout, placed.get(child) as CanvasNode, rootNode) : item.side,
					hidden: item.hidden || collapsed,
				});
			}
		}
	}

	return { layout, roots, nodes, treeEdges, relations, dangling, unplaced, issues };
}

/** Is `ancestor` the node `id` itself, or one of its ancestors? */
function isAncestorOrSelf(parentOf: Map<string, string>, ancestor: string, id: string): boolean {
	let current: string | undefined = id;
	while (current !== undefined) {
		if (current === ancestor) return true;
		current = parentOf.get(current);
	}
	return false;
}

function mainBranchSide(layout: LayoutMode, node: CanvasNode, root: CanvasNode): BranchSide | null {
	if (layout === "right") return "right";
	if (layout === "left") return "left";
	if (layout === "down") return null;
	const stored = node.mindmap?.side;
	if (stored === "left" || stored === "right") return stored;
	return node.x + node.width / 2 < root.x + root.width / 2 ? "left" : "right";
}

// ---------------------------------------------------------------------------
// Queries

export function getTreeNode(forest: Forest, id: string): TreeNode {
	const node = forest.nodes.get(id);
	if (!node) throw new Error(`Node "${id}" is not part of the mind map.`);
	return node;
}

/** The node and all its descendants, in pre-order. */
export function subtreeIds(forest: Forest, id: string): string[] {
	const out: string[] = [];
	const stack = [id];
	while (stack.length > 0) {
		const current = stack.pop() as string;
		out.push(current);
		const children = forest.nodes.get(current)?.children ?? [];
		for (let i = children.length - 1; i >= 0; i--) stack.push(children[i] as string);
	}
	return out;
}

/** Ancestors from the parent up to the root. */
export function ancestorIds(forest: Forest, id: string): string[] {
	const out: string[] = [];
	let current = forest.nodes.get(id)?.parent ?? null;
	while (current !== null) {
		out.push(current);
		current = forest.nodes.get(current)?.parent ?? null;
	}
	return out;
}

export function isDescendantOrSelf(forest: Forest, id: string, ancestor: string): boolean {
	return id === ancestor || ancestorIds(forest, id).includes(ancestor);
}

/**
 * Siblings that share the node's side, in order, including the node itself. Under a root in
 * balanced layout these are the branches on the same side; everywhere else, all siblings.
 * Roots have no siblings.
 */
export function sameSideSiblings(forest: Forest, id: string): string[] {
	const node = getTreeNode(forest, id);
	if (node.parent === null) return [id];
	const parent = getTreeNode(forest, node.parent);
	return parent.children.filter((c) => forest.nodes.get(c)?.side === node.side);
}

/**
 * For each folded node that is itself visible, the number of descendants it hides (its whole
 * subtree below it, whatever is folded further down). This is the count the fold badge shows.
 */
export function foldedCounts(forest: Forest): Map<string, number> {
	const out = new Map<string, number>();
	for (const tree of forest.nodes.values()) {
		if (tree.collapsed && !tree.hidden) out.set(tree.id, subtreeIds(forest, tree.id).length - 1);
	}
	return out;
}
