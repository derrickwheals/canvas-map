/**
 * Lay out mind-map trees in a canvas (proposal section 5): the pure step between an operation and
 * the diff, so a whole action, layout included, is one patch and one undo step.
 *
 * - Each tree is laid out with its own mode (`TreeNode.layout`), anchored at its root, which keeps
 *   its position.
 * - A pinned node keeps its position too. Its subtree is laid out from it, and its siblings close
 *   up as if it weren't there.
 * - Descendants of a folded node are skipped. They move with the folded node, so they stay where
 *   they were relative to it.
 * - Tree edges get the `fromSide`/`toSide` of their branch's side.
 * - Sizes passed in (`sizes`) are written to the nodes first, rounded up to whole units. They are
 *   taken to be measurements, which clear a node's `mindmap.estimated`, unless `estimated` says
 *   they are guesses, which set it so that the plugin measures the node when it next loads it.
 */

import { deepEqual } from "../equal";
import { buildForest, type Forest } from "../model";
import { DEFAULTS, treeEdgeSides } from "../ops";
import type { CanvasData, CanvasNode } from "../types";
import { layoutFor, type Point, type Size, type Spacing } from "./modes";

export * from "./modes";
export { tidyLayout, type TidyNode, type TidyPlacement, type TidySpacing } from "./tidy";

export interface LayoutOptions {
	/** Spacing defaults (from the plugin's settings). The canvas's `mindmap.spacing` overrides them. */
	spacing?: Partial<Spacing>;
	/** Node sizes to write before laying out. Only nodes in the laid-out trees take them. */
	sizes?: ReadonlyMap<string, Size>;
	/** The sizes are guesses rather than measurements. */
	estimated?: boolean;
	/** The roots of the trees to lay out. Default: every tree. Ids that aren't roots are ignored. */
	roots?: Iterable<string>;
}

export interface LayoutResult {
	/** The laid-out data; the input object itself when nothing changed. */
	data: CanvasData;
	changed: boolean;
}

function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Spacing for a canvas: built-in defaults, then the given defaults, then the canvas's own. */
export function spacingFor(data: CanvasData, defaults: Partial<Spacing> = {}): Spacing {
	const own = data.mindmap?.spacing;
	return {
		levelGap: finite(own?.levelGap) ?? finite(defaults.levelGap) ?? DEFAULTS.levelGap,
		siblingGap: finite(own?.siblingGap) ?? finite(defaults.siblingGap) ?? DEFAULTS.siblingGap,
	};
}

/** Ids in the tree rooted at `root`, in pre-order. */
function treeIds(forest: Forest, root: string): string[] {
	const out: string[] = [];
	const stack = [root];
	while (stack.length > 0) {
		const id = stack.pop() as string;
		out.push(id);
		const children = forest.nodes.get(id)?.children ?? [];
		for (let i = children.length - 1; i >= 0; i--) stack.push(children[i] as string);
	}
	return out;
}

function markEstimated(node: CanvasNode, estimated: boolean): void {
	if (estimated) {
		node.mindmap = { ...node.mindmap, estimated: true };
	} else if (node.mindmap && "estimated" in node.mindmap) {
		delete node.mindmap.estimated;
		if (Object.keys(node.mindmap).length === 0) delete node.mindmap;
	}
}

export function layoutCanvas(input: CanvasData, options: LayoutOptions = {}): LayoutResult {
	const data = structuredClone(input);
	let forest = buildForest(data);
	const wanted = options.roots ? new Set(options.roots) : null;
	const roots = forest.roots.filter((r) => wanted === null || wanted.has(r));
	if (roots.length === 0) return { data: input, changed: false };

	const byId = new Map<string, CanvasNode>();
	for (const node of data.nodes) if (!byId.has(node.id)) byId.set(node.id, node);
	const node = (id: string) => byId.get(id) as CanvasNode;

	if (options.sizes) {
		for (const root of roots) {
			for (const id of treeIds(forest, root)) {
				const size = options.sizes.get(id);
				if (!size || !(size.width > 0) || !(size.height > 0)) continue;
				const sized = node(id);
				sized.width = Math.ceil(size.width);
				sized.height = Math.ceil(size.height);
				markEstimated(sized, options.estimated === true);
			}
		}
		// Sizes can change the order of siblings that have no `order` yet, so read the tree again.
		forest = buildForest(data);
	}

	const spacing = spacingFor(data, options.spacing);
	const pinned = (id: string) => node(id).mindmap?.pinned === true && forest.nodes.get(id)?.parent !== null;
	const base = {
		forest,
		spacing,
		position: (id: string): Point => ({ x: node(id).x, y: node(id).y }),
		size: (id: string): Size => ({ width: node(id).width, height: node(id).height }),
		children: (id: string): string[] => {
			const tree = forest.nodes.get(id);
			return !tree || tree.collapsed ? [] : tree.children.filter((c) => !pinned(c));
		},
	};

	for (const root of roots) {
		const ids = treeIds(forest, root);
		const fn = layoutFor(forest.nodes.get(root)?.layout ?? forest.layout);
		const positions = new Map<string, Point>();
		for (const anchor of [root, ...ids.filter((id) => pinned(id) && !forest.nodes.get(id)?.hidden)]) {
			for (const [id, point] of fn({ ...base, anchor })) positions.set(id, point);
		}

		// Write positions. Hidden nodes move by the same amount as their nearest placed ancestor.
		const delta = new Map<string, Point>();
		for (const id of ids) {
			const n = node(id);
			const point = positions.get(id);
			let d: Point;
			if (point) {
				d = { x: Math.round(point.x) - n.x, y: Math.round(point.y) - n.y };
			} else {
				const parent = forest.nodes.get(id)?.parent ?? null;
				d = (parent !== null ? delta.get(parent) : undefined) ?? { x: 0, y: 0 };
			}
			delta.set(id, d);
			n.x += d.x;
			n.y += d.y;
		}
	}

	const laidOut = new Set(roots);
	for (const edge of data.edges) {
		const tree = forest.nodes.get(edge.toNode);
		if (!tree || tree.parentEdge !== edge.id || !laidOut.has(tree.root)) continue;
		const sides = treeEdgeSides(tree.layout, tree.side);
		edge.fromSide = sides.fromSide;
		edge.toSide = sides.toSide;
	}

	const changed = !deepEqual(input, data);
	return { data: changed ? data : input, changed };
}
