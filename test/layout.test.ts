import { describe, expect, it } from "vitest";
import { tidyLayout, type TidyNode } from "../src/core/layout";
import { layoutCanvas, registerLayout, spacingFor, grow } from "../src/core/layout";
import { buildForest, type Forest } from "../src/core/model";
import type { CanvasData, CanvasNode, LayoutMode } from "../src/core/types";
import { dedent, deepFreeze, invariantViolations, mindmap, nodeById, rng, treeEdgeInto } from "./helpers";

const GAPS = { levelGap: 80, siblingGap: 20 };

interface Box {
	id: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

function overlaps(a: Box, b: Box): boolean {
	return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Pairs of visible nodes in the same tree that overlap, skipping pinned subtrees. */
function overlapping(data: CanvasData, forest: Forest = buildForest(data)): string[] {
	const pinnedBelow = (id: string): boolean => {
		for (let t = forest.nodes.get(id); t && t.parent !== null; t = forest.nodes.get(t.parent)) {
			if (nodeById(data, t.id).mindmap?.pinned) return true;
		}
		return false;
	};
	const byTree = new Map<string, CanvasNode[]>();
	for (const node of data.nodes) {
		const tree = forest.nodes.get(node.id);
		if (!tree || tree.hidden || pinnedBelow(node.id)) continue;
		byTree.set(tree.root, [...(byTree.get(tree.root) ?? []), node]);
	}
	const out: string[] = [];
	for (const nodes of byTree.values()) {
		for (let i = 0; i < nodes.length; i++) {
			for (let j = i + 1; j < nodes.length; j++) {
				if (overlaps(nodes[i] as Box, nodes[j] as Box)) out.push(`${(nodes[i] as Box).id} overlaps ${(nodes[j] as Box).id}`);
			}
		}
	}
	return out;
}

const pos = (data: CanvasData, id: string) => {
	const n = nodeById(data, id);
	return { x: n.x, y: n.y };
};
const centreY = (data: CanvasData, id: string) => {
	const n = nodeById(data, id);
	return n.y + n.height / 2;
};
const centreX = (data: CanvasData, id: string) => {
	const n = nodeById(data, id);
	return n.x + n.width / 2;
};

const laid = (text: string, layout: LayoutMode = "balanced") => layoutCanvas(deepFreeze(mindmap(dedent(text), { layout }))).data;

describe("tidyLayout", () => {
	const leaf = (id: string, breadth = 50, length = 100): TidyNode => ({ id, breadth, length, children: [] });

	it("stacks children and centres the parent on them", () => {
		const out = tidyLayout({ id: "r", breadth: 60, length: 180, children: [leaf("a"), leaf("b"), leaf("c")] }, GAPS);
		expect(out.get("r")).toEqual({ main: 0, cross: 0 });
		expect(out.get("a")).toEqual({ main: 260, cross: -70 });
		expect(out.get("b")).toEqual({ main: 260, cross: 0 });
		expect(out.get("c")).toEqual({ main: 260, cross: 70 });
	});

	it("starts children after their own parent, not after the longest node of the level", () => {
		const out = tidyLayout(
			{
				id: "r",
				breadth: 50,
				length: 100,
				children: [
					{ ...leaf("long", 50, 300), children: [leaf("x")] },
					{ ...leaf("short", 50, 50), children: [leaf("y")] },
				],
			},
			GAPS,
		);
		expect(out.get("x")?.main).toBe(180 + 300 + 80);
		expect(out.get("y")?.main).toBe(180 + 50 + 80);
	});

	it("lets a small subtree tuck under a long neighbour only where the contours allow", () => {
		const out = tidyLayout(
			{
				id: "r",
				breadth: 50,
				length: 100,
				children: [{ ...leaf("a"), children: [leaf("a1"), leaf("a2"), leaf("a3")] }, leaf("b")],
			},
			GAPS,
		);
		// b only shares a's own column, so it sits right under a, not under a's children.
		const a = out.get("a")?.cross as number;
		expect((out.get("b")?.cross as number) - a).toBe(70);
	});

	it("keeps a neighbour out of the fan of edges between a parent and its children", () => {
		const out = tidyLayout(
			{
				id: "r",
				breadth: 50,
				length: 100,
				children: [
					{ ...leaf("a", 20, 100), children: [leaf("a1"), leaf("a2"), leaf("a3"), leaf("a4")] },
					{ ...leaf("b", 20, 100), children: [{ ...leaf("b1", 20, 40), children: [leaf("b2", 20)] }] },
				],
			},
			GAPS,
		);
		const lastChildOfA = out.get("a4")?.cross as number;
		// b's subtree crosses a's fan only below a's last child.
		expect(out.get("b")?.cross as number).toBeGreaterThanOrEqual(lastChildOfA + 25 + 20 + 10);
	});
});

describe("layoutCanvas", () => {
	it("keeps the root where it is", () => {
		const before = mindmap("Root\n  A\n  B <\n    B1");
		const root = pos(before, "Root");
		const after = layoutCanvas(before).data;
		expect(pos(after, "Root")).toEqual(root);
	});

	it("balanced: right branches to the right, left ones to the left, each side centred on the root", () => {
		const data = laid(`
			Root
			  A
			  B
			  C <
		`);
		const root = nodeById(data, "Root");
		expect(nodeById(data, "A").x).toBe(root.x + root.width + 80);
		expect(nodeById(data, "C").x + nodeById(data, "C").width).toBe(root.x - 80);
		expect((centreY(data, "A") + centreY(data, "B")) / 2).toBe(centreY(data, "Root"));
		expect(centreY(data, "C")).toBe(centreY(data, "Root"));
		expect(centreY(data, "B") - centreY(data, "A")).toBe(50 + 20);
	});

	it("right and left put every branch on one side, and down grows downwards", () => {
		const right = laid("Root\n  A\n  B", "right");
		expect(nodeById(right, "B").x).toBe(nodeById(right, "A").x);
		expect(nodeById(right, "A").x).toBeGreaterThan(nodeById(right, "Root").x);

		const left = laid("Root\n  A\n  B", "left");
		expect(nodeById(left, "A").x + 160).toBe(nodeById(left, "Root").x - 80);

		const down = laid("Root\n  A\n  B", "down");
		const root = nodeById(down, "Root");
		expect(nodeById(down, "A").y).toBe(root.y + root.height + 80);
		expect(nodeById(down, "B").x - nodeById(down, "A").x).toBe(160 + 20);
		expect((centreX(down, "A") + centreX(down, "B")) / 2).toBe(centreX(down, "Root"));
	});

	it("sets tree edge sides from the layout", () => {
		const data = laid("Root\n  A\n  B <\n    B1");
		expect(treeEdgeInto(data, "B1")).toMatchObject({ fromSide: "left", toSide: "right" });
		expect(treeEdgeInto(data, "A")).toMatchObject({ fromSide: "right", toSide: "left" });
		const down = laid("Root\n  A", "down");
		expect(treeEdgeInto(down, "A")).toMatchObject({ fromSide: "bottom", toSide: "top" });
	});

	it("is idempotent, and returns the input itself when nothing moves", () => {
		const once = laid("Root\n  A\n    A1\n    A2\n  B <");
		const twice = layoutCanvas(deepFreeze(once));
		expect(twice.changed).toBe(false);
		expect(twice.data).toBe(once);
	});

	it("lays out each tree with its own layout, anchored at its own root", () => {
		const data = mindmap("R1\n  A\nR2\n  B");
		nodeById(data, "R2").mindmap = { ...nodeById(data, "R2").mindmap, layout: "down" };
		const r2 = pos(data, "R2");
		const out = layoutCanvas(data).data;
		expect(pos(out, "R2")).toEqual(r2);
		expect(nodeById(out, "B").y).toBe(r2.y + 60 + 80 - 10); // R2 is 50 high in the fixture
		expect(nodeById(out, "A").x).toBeGreaterThan(nodeById(out, "R1").x);
	});

	it("lays out only the trees asked for", () => {
		const data = mindmap("R1\n  A\nR2\n  B");
		const b = pos(data, "B");
		const out = layoutCanvas(data, { roots: ["R1"] }).data;
		expect(pos(out, "B")).toEqual(b);
		expect(pos(out, "A")).not.toEqual(pos(data, "A"));
	});

	it("writes measured sizes, rounded up, and lays out with them", () => {
		const data = mindmap("Root\n  A\n  B");
		const out = layoutCanvas(data, { sizes: new Map([["A", { width: 80.2, height: 99.5 }]]) }).data;
		expect(nodeById(out, "A")).toMatchObject({ width: 81, height: 100 });
		expect(nodeById(out, "B").y).toBe(nodeById(out, "A").y + 100 + 20);
	});

	it("skips folded descendants, which move with the folded node", () => {
		const before = mindmap("Root\n  A [-]\n    A1\n    A2\n  B");
		const out = layoutCanvas(before).data;
		const a = nodeById(out, "A");
		const aBefore = nodeById(before, "A");
		const dy = a.y - aBefore.y;
		const dx = a.x - aBefore.x;
		expect(pos(out, "A1")).toEqual({ x: nodeById(before, "A1").x + dx, y: nodeById(before, "A1").y + dy });
		// B sits right under A, as if A had no children.
		expect(nodeById(out, "B").y).toBe(a.y + a.height + 20);
	});

	it("keeps a pinned node where it is and lays out its subtree from it", () => {
		const before = mindmap("Root\n  A\n  P\n    P1\n    P2\n  B");
		const p = nodeById(before, "P");
		p.x = 900;
		p.y = 700;
		p.mindmap = { ...p.mindmap, pinned: true };
		const out = layoutCanvas(before).data;
		expect(pos(out, "P")).toEqual({ x: 900, y: 700 });
		expect(nodeById(out, "P1").x).toBe(900 + 160 + 80);
		expect((centreY(out, "P1") + centreY(out, "P2")) / 2).toBe(700 + 25);
		// Its siblings close up.
		expect(nodeById(out, "B").y).toBe(nodeById(out, "A").y + 50 + 20);
	});

	it("never pins a root", () => {
		const before = mindmap("Root\n  A");
		nodeById(before, "Root").mindmap = { role: "root", pinned: true };
		const out = layoutCanvas(before).data;
		expect(nodeById(out, "A").x).toBe(nodeById(out, "Root").x + 160 + 80);
	});

	it("takes spacing from options, overridden by the canvas", () => {
		const data = mindmap("Root\n  A\n  B");
		expect(spacingFor(data, { levelGap: 50 })).toEqual({ levelGap: 50, siblingGap: 20 });
		data.mindmap = { version: 1, layout: "balanced", spacing: { siblingGap: 5, levelGap: -1 } };
		expect(spacingFor(data, { levelGap: 50, siblingGap: 30 })).toEqual({ levelGap: 50, siblingGap: 5 });
		const out = layoutCanvas(data).data;
		expect(nodeById(out, "B").y - nodeById(out, "A").y).toBe(50 + 5);
	});

	it("uses a registered layout by name, and falls back to balanced for an unknown one", () => {
		registerLayout("test-up", (input) => {
			const placed = grow(input, "down");
			const anchor = input.position(input.anchor);
			for (const [id, p] of placed) placed.set(id, { x: p.x, y: anchor.y - (p.y - anchor.y) });
			return placed;
		});
		const up = laid("Root\n  A", "test-up");
		expect(nodeById(up, "A").y).toBeLessThan(nodeById(up, "Root").y);
		const unknown = laid("Root\n  A\n  B <", "no-such-layout");
		expect(nodeById(unknown, "B").x).toBeLessThan(nodeById(unknown, "Root").x);
	});

	it("keeps the mind map's invariants", () => {
		const out = laid("Root\n  A\n    A1\n  B <\n    B1");
		expect(invariantViolations(out)).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// Property test: the phase 3 exit criterion.

/** A random tree with random sizes, possibly folded or pinned in places, as a canvas. */
function randomTree(seed: number, layout: LayoutMode): CanvasData {
	const r = rng(seed);
	const count = 1 + r.int(60);
	const nodes: CanvasNode[] = [];
	const edges: CanvasData["edges"] = [];
	const childCount = new Map<string, number>();
	for (let i = 0; i < count; i++) {
		const id = `n${i}`;
		const node: CanvasNode = {
			id,
			type: "text",
			text: id,
			// Scattered, so nothing is in place before layout.
			x: r.int(2000) - 1000,
			y: r.int(2000) - 1000,
			width: 30 + r.int(300),
			height: 20 + r.int(150),
			mindmap: {},
		};
		if (i === 0) {
			node.mindmap = { role: "root" };
		} else {
			// Favour recent nodes as parents, for depth; sometimes a shallow one, for width.
			const parent = r.next() < 0.6 ? i - 1 - r.int(Math.min(i, 4)) : r.int(i);
			const order = childCount.get(`n${parent}`) ?? 0;
			childCount.set(`n${parent}`, order + 1);
			node.mindmap = { order };
			if (parent === 0 && layout === "balanced") node.mindmap.side = r.next() < 0.5 ? "left" : "right";
			edges.push({ id: `e${i}`, fromNode: `n${parent}`, toNode: id, toEnd: "none", mindmap: { tree: true } });
		}
		nodes.push(node);
	}
	for (const node of nodes) {
		if ((childCount.get(node.id) ?? 0) > 0 && r.next() < 0.05) node.mindmap = { ...node.mindmap, collapsed: true };
		if (node.id !== "n0" && r.next() < 0.03) node.mindmap = { ...node.mindmap, pinned: true };
	}
	return { mindmap: { version: 1, layout }, nodes, edges };
}

describe("property: no overlaps on 500 random trees, and the root never moves", () => {
	for (const layout of ["balanced", "right", "left", "down"] as const) {
		it(layout, () => {
			for (let seed = 1; seed <= 500; seed++) {
				const data = deepFreeze(randomTree(seed * 31 + layout.length, layout));
				const { data: out } = layoutCanvas(data);
				const forest = buildForest(out);
				const context = `${layout} seed ${seed}`;
				expect(pos(out, "n0"), context).toEqual(pos(data, "n0"));
				expect(overlapping(out, forest), context).toEqual([]);

				// Children follow their order along the cross axis, and start after their parent.
				for (const tree of forest.nodes.values()) {
					if (tree.hidden || tree.collapsed) continue;
					const parent = nodeById(out, tree.id);
					const kids = tree.children.filter((c) => !nodeById(out, c).mindmap?.pinned).map((c) => nodeById(out, c));
					for (let k = 1; k < kids.length; k++) {
						const [a, b] = [kids[k - 1] as CanvasNode, kids[k] as CanvasNode];
						if (layout === "down") expect(b.x, context).toBeGreaterThanOrEqual(a.x + a.width + 19);
						else if (tree.parent !== null || layout !== "balanced" || a.mindmap?.side === b.mindmap?.side) {
							expect(b.y, context).toBeGreaterThanOrEqual(a.y + a.height + 19);
						}
					}
					for (const kid of kids) {
						if (layout === "down") expect(kid.y, context).toBe(parent.y + parent.height + 80);
						else if (forest.nodes.get(kid.id)?.side === "left") expect(kid.x + kid.width, context).toBe(parent.x - 80);
						else expect(kid.x, context).toBe(parent.x + parent.width + 80);
					}
				}

				// Laying out again changes nothing.
				expect(layoutCanvas(out).changed, context).toBe(false);
			}
		});
	}
});

describe("performance", () => {
	it("lays out a 2,000-node map quickly", () => {
		const nodes: CanvasNode[] = [{ id: "n0", type: "text", x: 0, y: 0, width: 180, height: 60, mindmap: { role: "root" } }];
		const edges: CanvasData["edges"] = [];
		const r = rng(42);
		for (let i = 1; i < 2000; i++) {
			const parent = Math.max(0, i - 1 - r.int(Math.min(i, 30)));
			nodes.push({ id: `n${i}`, type: "text", x: 0, y: 0, width: 60 + r.int(200), height: 30 + r.int(60), mindmap: { order: i } });
			edges.push({ id: `e${i}`, fromNode: `n${parent}`, toNode: `n${i}`, mindmap: { tree: true } });
		}
		const data: CanvasData = { mindmap: { version: 1, layout: "balanced" }, nodes, edges };
		const start = performance.now();
		const out = layoutCanvas(data).data;
		const ms = performance.now() - start;
		expect(overlapping(out)).toEqual([]);
		expect(ms).toBeLessThan(1000);
	});
});
