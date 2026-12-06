import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildForest, layoutOf, type Forest } from "../src/core/model";
import type { BranchSide, CanvasData, CanvasEdge, CanvasNode, LayoutMode } from "../src/core/types";

export function loadFixture(name: string): CanvasData {
	const path = fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
	return JSON.parse(readFileSync(path, "utf8")) as CanvasData;
}

interface BuildOptions {
	layout?: LayoutMode;
	/** Write mindmap keys (order, side, tree flags, root role). Default true. */
	marks?: boolean;
	/** Leave out the top-level `mindmap` key. */
	plain?: boolean;
}

/**
 * Build a canvas from an indented outline, two spaces per level. Each line's text is also the
 * node's id, so it must be unique. A first-level line can end in `<` to put it on the left;
 * a line ending in `[-]` is collapsed. Lines at indent 0 are separate roots.
 *
 *     Root
 *       A
 *         A1
 *       B <
 */
export function mindmap(outline: string, options: BuildOptions = {}): CanvasData {
	const marks = options.marks ?? true;
	const layout = options.layout ?? "balanced";
	const nodes: CanvasNode[] = [];
	const edges: CanvasEdge[] = [];
	const stack: Array<{ id: string; depth: number; side: BranchSide }> = [];
	const childCount = new Map<string, number>();
	const rows = new Map<string, number>();
	let rootY = 0;

	for (const raw of outline.split("\n")) {
		if (raw.trim() === "") continue;
		const indent = raw.length - raw.trimStart().length;
		if (indent % 2 !== 0) throw new Error(`Odd indent: "${raw}"`);
		const depth = indent / 2;
		let text = raw.trim();
		const collapsed = text.endsWith("[-]");
		if (collapsed) text = text.slice(0, -3).trim();
		let side: BranchSide = "right";
		if (text.endsWith("<")) {
			side = "left";
			text = text.slice(0, -1).trim();
		}
		while (stack.length > depth) stack.pop();
		const parent = stack.at(-1);
		if (depth > 0 && parent === undefined) throw new Error(`No parent for "${raw}"`);
		if (depth === 0) rootY += 400;
		if (parent && depth > 1) side = parent.side;
		if (layout === "left") side = "left";
		if (layout === "right") side = "right";
		const rowKey = `${stack[0]?.id ?? text}:${side}`;
		const row = rows.get(rowKey) ?? 0;
		rows.set(rowKey, row + 1);

		const node: CanvasNode = {
			id: text,
			type: "text",
			text,
			x: depth === 0 ? 0 : side === "left" ? -240 * depth : 240 * depth,
			y: depth === 0 ? rootY : rootY + 70 * row - 100,
			width: 160,
			height: 50,
		};
		if (layout === "down" && depth > 0) {
			node.x = 200 * row;
			node.y = rootY + 120 * depth;
		}
		if (marks) {
			node.mindmap = {};
			if (depth === 0) node.mindmap.role = "root";
			if (parent) {
				const order = childCount.get(parent.id) ?? 0;
				childCount.set(parent.id, order + 1);
				node.mindmap.order = order;
			}
			if (depth === 1 && layout === "balanced") node.mindmap.side = side;
			if (collapsed) node.mindmap.collapsed = true;
		} else if (collapsed) {
			node.mindmap = { collapsed: true };
		}
		nodes.push(node);
		if (parent) {
			const edge: CanvasEdge = { id: `${parent.id}->${text}`, fromNode: parent.id, toNode: text };
			if (marks) {
				const sides = layout === "down" ? ["bottom", "top"] : side === "left" ? ["left", "right"] : ["right", "left"];
				Object.assign(edge, { fromSide: sides[0], toSide: sides[1], toEnd: "none", mindmap: { tree: true } });
			}
			edges.push(edge);
		}
		stack.push({ id: text, depth, side });
	}
	const data: CanvasData = { nodes, edges };
	if (!options.plain) data.mindmap = { version: 1, layout };
	return data;
}

function label(data: CanvasData, id: string): string {
	const node = data.nodes.find((n) => n.id === id);
	return node?.text || node?.file || node?.url || id;
}

/** Render the forest in the same outline format `mindmap()` reads. */
export function outline(data: CanvasData, forest: Forest = buildForest(data)): string {
	const lines: string[] = [];
	const walk = (id: string) => {
		const tree = forest.nodes.get(id);
		if (!tree) return;
		let line = "  ".repeat(tree.depth) + label(data, id);
		if (tree.depth === 1 && tree.side === "left" && layoutOf(data) === "balanced") line += " <";
		if (tree.collapsed) line += " [-]";
		lines.push(line);
		tree.children.forEach(walk);
	};
	forest.roots.forEach(walk);
	return lines.join("\n");
}

/** Strip the common leading indent from a template literal outline. */
export function dedent(text: string): string {
	const lines = text.split("\n").filter((l) => l.trim() !== "");
	const indent = Math.min(...lines.map((l) => l.length - l.trimStart().length));
	return lines.map((l) => l.slice(indent)).join("\n");
}

export function deepFreeze<T>(value: T): T {
	if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value)) deepFreeze(child);
	}
	return value;
}

export function nodeById(data: CanvasData, id: string): CanvasNode {
	const node = data.nodes.find((n) => n.id === id);
	if (!node) throw new Error(`No node "${id}"`);
	return node;
}

export function treeEdgeInto(data: CanvasData, id: string): CanvasEdge {
	const forest = buildForest(data);
	const edgeId = forest.nodes.get(id)?.parentEdge;
	const edge = data.edges.find((e) => e.id === edgeId);
	if (!edge) throw new Error(`No tree edge into "${id}"`);
	return edge;
}

/**
 * Invariants every operation must keep on a normalized mind map. Returns the violations.
 */
export function invariantViolations(data: CanvasData): string[] {
	const out: string[] = [];
	const forest = buildForest(data);
	for (const issue of forest.issues) out.push(`issue: ${issue.kind} ${issue.message}`);

	const ids = new Set<string>();
	for (const node of data.nodes) {
		if (ids.has(node.id)) out.push(`duplicate node id ${node.id}`);
		ids.add(node.id);
	}
	for (const edge of data.edges) {
		if (ids.has(edge.id)) out.push(`edge id ${edge.id} reused`);
		ids.add(edge.id);
		if (forest.treeEdges.includes(edge.id) && edge.mindmap?.tree !== true) out.push(`tree edge ${edge.id} not marked`);
	}

	for (const tree of forest.nodes.values()) {
		const node = nodeById(data, tree.id);
		const layout = tree.layout;
		tree.children.forEach((child, i) => {
			const order = nodeById(data, child).mindmap?.order;
			if (order !== i) out.push(`${child} under ${tree.id} has order ${String(order)}, expected ${i}`);
		});
		const stored = node.mindmap?.side;
		if (tree.depth !== 1 && stored !== undefined) out.push(`${tree.id} at depth ${tree.depth} stores side ${stored}`);
		if (tree.depth === 1 && layout === "balanced" && stored === undefined) out.push(`${tree.id} at depth 1 has no stored side`);
		if (node.mindmap?.collapsed === true && tree.children.length === 0) {
			// A leaf left marked collapsed is harmless but untidy; ops never create one.
			out.push(`${tree.id} is a collapsed leaf`);
		}
		if (tree.parentEdge !== null) {
			const edge = data.edges.find((e) => e.id === tree.parentEdge) as CanvasEdge;
			const expected = layout === "down" ? ["bottom", "top"] : tree.side === "left" ? ["left", "right"] : ["right", "left"];
			if (edge.fromSide !== expected[0] || edge.toSide !== expected[1]) {
				out.push(`edge into ${tree.id} has sides ${String(edge.fromSide)}/${String(edge.toSide)}, expected ${expected.join("/")}`);
			}
		}
	}
	return out;
}

/** mulberry32: a small seeded PRNG, so a failure can be replayed. */
export function rng(seed: number) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int: (n: number) => Math.floor(next() * n),
		pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
	};
}
