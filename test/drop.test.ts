import { describe, expect, it } from "vitest";
import { applyDrawnEdge, applyDrop, dropTarget, PIN_DISTANCE } from "../src/core/drop";
import type { Point } from "../src/core/layout";
import { sequentialIds } from "../src/core/ids";
import type { CanvasData } from "../src/core/types";
import { dedent, deepFreeze, invariantViolations, mindmap, nodeById, outline } from "./helpers";

const MAP = `
	Root
	  A
	    A1
	    A2
	  B <
	    B1
	  C
`;
const frozen = (text = MAP, options?: Parameters<typeof mindmap>[1]) => deepFreeze(mindmap(dedent(text), options));
const ids = () => ({ newId: sequentialIds("n") });

/** A point inside a node: `fy` (and `fx`) is the fraction of its height (and width). */
function at(data: CanvasData, id: string, fy = 0.5, fx = 0.5): Point {
	const n = nodeById(data, id);
	return { x: n.x + n.width * fx, y: n.y + n.height * fy };
}

/** The data with one node moved to a new position, as a drag leaves it. */
function moved(data: CanvasData, id: string, x: number, y: number): CanvasData {
	return { ...data, nodes: data.nodes.map((n) => (n.id === id ? { ...n, x, y } : n)) };
}

describe("dropTarget", () => {
	it("makes the middle of a node mean 'child', appended last", () => {
		const data = frozen();
		expect(dropTarget(data, "C", at(data, "A"))).toEqual({ node: "A", zone: "child", parent: "A", index: 2 });
	});

	it("makes the top and bottom quarters mean 'before' and 'after'", () => {
		const data = frozen();
		expect(dropTarget(data, "C", at(data, "A2", 0.1))).toMatchObject({ zone: "before", parent: "A", index: 1 });
		expect(dropTarget(data, "C", at(data, "A2", 0.9))).toMatchObject({ zone: "after", parent: "A", index: 2 });
	});

	it("counts the index without the dragged node when reordering among its own siblings", () => {
		const data = frozen();
		expect(dropTarget(data, "A1", at(data, "A2", 0.9))).toMatchObject({ zone: "after", parent: "A", index: 1 });
	});

	it("uses left and right quarters in the down layout", () => {
		const data = frozen(MAP, { layout: "down" });
		expect(dropTarget(data, "C", at(data, "A", 0.1, 0.5))).toMatchObject({ zone: "child", parent: "A" });
		expect(dropTarget(data, "C", at(data, "A", 0.5, 0.1))).toMatchObject({ zone: "before", parent: "Root" });
	});

	it("treats all of a root as 'child', on the side of the root the pointer is on", () => {
		const data = frozen();
		expect(dropTarget(data, "A1", at(data, "Root", 0.05, 0.2))).toMatchObject({ zone: "child", parent: "Root", side: "left" });
		expect(dropTarget(data, "A1", at(data, "Root", 0.95, 0.8))).toMatchObject({ zone: "child", parent: "Root", side: "right" });
	});

	it("keeps the target's side when dropped beside a first-level node", () => {
		const data = frozen();
		expect(dropTarget(data, "A1", at(data, "B", 0.9))).toMatchObject({ zone: "after", parent: "Root", side: "left" });
	});

	it("never targets the dragged subtree, hidden nodes or empty space", () => {
		const data = frozen();
		expect(dropTarget(data, "A", at(data, "A1"))).toBeNull();
		expect(dropTarget(data, "A", at(data, "A"))).toBeNull();
		expect(dropTarget(data, "C", { x: -5000, y: -5000 })).toBeNull();
		const folded = frozen(`
			Root
			  A [-]
			    A1
			  C
		`);
		expect(dropTarget(folded, "C", at(folded, "A1"))).toBeNull();
	});
});

describe("applyDrop", () => {
	it("reparents onto a node and unpins it", () => {
		const data = frozen();
		const pinned = { ...data, nodes: data.nodes.map((n) => (n.id === "C" ? { ...n, mindmap: { ...n.mindmap, pinned: true } } : n)) };
		const target = dropTarget(pinned, "C", at(pinned, "A"));
		const result = applyDrop(pinned, "C", target, { ...ids(), from: at(pinned, "C", 0, 0) });
		expect(outline(result.data)).toBe(dedent(`
			Root
			  A
			    A1
			    A2
			    C
			  B <
			    B1
		`));
		expect(nodeById(result.data, "C").mindmap?.pinned).toBeUndefined();
		expect(result.focus).toBe("C");
		expect(invariantViolations(result.data)).toEqual([]);
	});

	it("reorders among siblings", () => {
		const data = frozen();
		const result = applyDrop(data, "A1", dropTarget(data, "A1", at(data, "A2", 0.9)), { ...ids(), from: at(data, "A1", 0, 0) });
		expect(outline(result.data)).toContain("  A\n    A2\n    A1");
	});

	it("moves a subtree to the other side of a balanced root", () => {
		const data = frozen();
		const result = applyDrop(data, "C", dropTarget(data, "C", at(data, "B", 0.1)), { ...ids(), from: at(data, "C", 0, 0) });
		expect(outline(result.data)).toContain("  C <\n  B <");
	});

	it("pins a node dropped clear of its tree", () => {
		const data = frozen();
		const c = nodeById(data, "C");
		const result = applyDrop(moved(data, "C", 2000, 2000), "C", null, { ...ids(), from: { x: c.x, y: c.y } });
		expect(nodeById(result.data, "C").mindmap?.pinned).toBe(true);
		expect(nodeById(result.data, "C").x).toBe(2000);
	});

	it("doesn't pin a short drag, or a drop inside the tree", () => {
		const data = frozen();
		const c = nodeById(data, "C");
		const short = applyDrop(moved(data, "C", c.x + PIN_DISTANCE / 2, c.y), "C", null, { ...ids(), from: { x: c.x, y: c.y } });
		expect(nodeById(short.data, "C").mindmap?.pinned).toBeUndefined();
		const a2 = nodeById(data, "A2");
		const inside = applyDrop(moved(data, "C", a2.x + 5, a2.y - 10), "C", null, { ...ids(), from: { x: c.x, y: c.y } });
		expect(nodeById(inside.data, "C").mindmap?.pinned).toBeUndefined();
	});

	it("keeps a pinned node pinned wherever it is dropped in space", () => {
		const data = frozen();
		const pinned = { ...data, nodes: data.nodes.map((n) => (n.id === "C" ? { ...n, x: 900, mindmap: { ...n.mindmap, pinned: true } } : n)) };
		const result = applyDrop(moved(pinned, "C", 905, 0), "C", null, { ...ids(), from: { x: 900, y: 0 } });
		expect(nodeById(result.data, "C").mindmap?.pinned).toBe(true);
	});

	it("never pins a root", () => {
		const data = frozen();
		const result = applyDrop(moved(data, "Root", 3000, 3000), "Root", null, { ...ids(), from: { x: 0, y: 400 } });
		expect(nodeById(result.data, "Root").mindmap?.pinned).toBeUndefined();
	});
});

describe("applyDrawnEdge", () => {
	const drawn = (data: CanvasData, from: string, to: string): CanvasData => ({
		...data,
		edges: [...data.edges, { id: "drawn", fromNode: from, toNode: to }],
	});

	it("marks an edge drawn without Alt as a relation, even into a lone node", () => {
		const data = drawn(frozen(`${MAP}\n\tLone`), "A1", "Lone");
		const result = applyDrawnEdge(data, "drawn", false, ids());
		expect(result.data.edges.find((e) => e.id === "drawn")?.mindmap?.tree).toBe(false);
		expect(outline(result.data)).toMatch(/^Lone$/m);
	});

	it("moves the target under the source with Alt, replacing the drawn edge", () => {
		const data = drawn(frozen(), "B1", "A");
		const result = applyDrawnEdge(data, "drawn", true, ids());
		expect(result.data.edges.some((e) => e.id === "drawn")).toBe(false);
		expect(outline(result.data)).toContain("    B1\n      A\n        A1");
		expect(invariantViolations(result.data)).toEqual([]);
	});

	it("keeps a relation when Alt would make a cycle", () => {
		const data = drawn(frozen(), "A1", "A");
		const result = applyDrawnEdge(data, "drawn", true, ids());
		expect(result.data.edges.find((e) => e.id === "drawn")?.mindmap?.tree).toBe(false);
		expect(outline(result.data)).toContain("  A\n    A1");
	});
});
