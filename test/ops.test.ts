import { describe, expect, it } from "vitest";
import { sequentialIds } from "../src/core/ids";
import { buildForest } from "../src/core/model";
import {
	addChild,
	addSibling,
	canReparent,
	convertToMindmap,
	DEFAULTS,
	deleteSubtree,
	demote,
	duplicateSubtree,
	moveDown,
	moveUp,
	newMindmap,
	normalize,
	promote,
	reparent,
	setLayout,
	toggleCollapse,
	togglePin,
	unpinAll,
} from "../src/core/ops";
import type { CanvasData } from "../src/core/types";
import { dedent, deepFreeze, invariantViolations, loadFixture, mindmap, nodeById, outline, treeEdgeInto } from "./helpers";

/** A frozen map, so any mutation of an op's input throws. */
const frozen = (text: string, options?: Parameters<typeof mindmap>[1]) => deepFreeze(mindmap(dedent(text), options));
const ids = () => ({ newId: sequentialIds("n") });

const MAP = `
	Root
	  A
	    A1
	    A2
	      A2a
	    A3
	  B <
	    B1
	  C
`;

function expectClean(data: CanvasData) {
	expect(invariantViolations(data)).toEqual([]);
}

describe("addChild", () => {
	it("appends a selected, empty text child with a tree edge", () => {
		const before = frozen(MAP);
		const result = addChild(before, "A2", ids());
		expect(result.changed).toBe(true);
		expect(result.focus).toBe("n1");
		expect(outline(result.data)).toContain("    A2\n      A2a\n      n1\n    A3");
		expect(nodeById(result.data, "n1")).toMatchObject({ type: "text", text: "", width: DEFAULTS.nodeWidth, height: DEFAULTS.nodeHeight, mindmap: { order: 1 } });
		expect(treeEdgeInto(result.data, "n1")).toEqual({ id: "n2", fromNode: "A2", toNode: "n1", fromSide: "right", toSide: "left", toEnd: "none", mindmap: { tree: true } });
		expectClean(result.data);
	});

	it("inserts at an index and renumbers the siblings", () => {
		const result = addChild(frozen(MAP), "A", { ...ids(), index: 1 });
		expect(buildForest(result.data).nodes.get("A")?.children).toEqual(["A1", "n1", "A2", "A3"]);
		expect(nodeById(result.data, "A3").mindmap?.order).toBe(3);
		expectClean(result.data);
	});

	it("places the new node beside its parent, or below the last child", () => {
		const leaf = addChild(frozen(MAP), "C", ids()).data;
		const c = nodeById(leaf, "C");
		expect(nodeById(leaf, "n1")).toMatchObject({ x: c.x + c.width + DEFAULTS.levelGap, y: c.y + (c.height - DEFAULTS.nodeHeight) / 2 });
		const after = addChild(frozen(MAP), "A", ids()).data;
		const a3 = nodeById(after, "A3");
		expect(nodeById(after, "n1")).toMatchObject({ x: a3.x, y: a3.y + a3.height + DEFAULTS.siblingGap });
	});

	it("grows a left branch to the left", () => {
		const result = addChild(frozen(MAP), "B1", ids());
		const b1 = nodeById(result.data, "B1");
		expect(nodeById(result.data, "n1").x).toBe(b1.x - DEFAULTS.levelGap - DEFAULTS.nodeWidth);
		expect(treeEdgeInto(result.data, "n1")).toMatchObject({ fromSide: "left", toSide: "right" });
		expect(nodeById(result.data, "n1").mindmap?.side).toBeUndefined();
	});

	it("puts a new first-level branch on the lighter side, ties going right", () => {
		// Right: A (5 nodes) + C (1). Left: B (2).
		const left = addChild(frozen(MAP), "Root", ids());
		expect(nodeById(left.data, "n1").mindmap).toEqual({ order: 3, side: "left" });
		expect(treeEdgeInto(left.data, "n1")).toMatchObject({ fromSide: "left", toSide: "right" });

		let data: CanvasData = deepFreeze(mindmap("Root"));
		const newId = sequentialIds("n");
		const sides: string[] = [];
		for (let i = 0; i < 4; i++) {
			const r = addChild(data, "Root", { newId });
			sides.push(nodeById(r.data, r.focus as string).mindmap?.side as string);
			data = r.data;
		}
		expect(sides).toEqual(["right", "left", "right", "left"]);
		expectClean(data);
	});

	it("follows the layout mode for sides", () => {
		const right = addChild(frozen("Root\n  A", { layout: "right" }), "Root", ids());
		expect(nodeById(right.data, "n1").mindmap).toEqual({ order: 1 });
		expect(treeEdgeInto(right.data, "n1")).toMatchObject({ fromSide: "right", toSide: "left" });

		const left = addChild(frozen("Root\n  A", { layout: "left" }), "A", ids());
		expect(treeEdgeInto(left.data, "n1")).toMatchObject({ fromSide: "left", toSide: "right" });

		const down = addChild(frozen("Root\n  A", { layout: "down" }), "Root", ids());
		const a = nodeById(down.data, "A");
		expect(nodeById(down.data, "n1")).toMatchObject({ x: a.x + a.width + DEFAULTS.siblingGap, y: a.y });
		expect(treeEdgeInto(down.data, "n1")).toMatchObject({ fromSide: "bottom", toSide: "top" });
		expectClean(down.data);
	});

	it("expands a collapsed parent", () => {
		const result = addChild(frozen("Root\n  A [-]\n    A1"), "A", ids());
		expect(nodeById(result.data, "A").mindmap?.collapsed).toBeUndefined();
		expect(buildForest(result.data).nodes.get("A1")?.hidden).toBe(false);
	});

	it("can start the node with text", () => {
		const result = addChild(frozen(MAP), "C", { ...ids(), text: "Idea" });
		expect(nodeById(result.data, "n1").text).toBe("Idea");
	});

	it("never reuses an id that is already taken", () => {
		const result = addChild(frozen("Root\n  n1\n  n2"), "Root", ids());
		expect(result.focus).toBe("n3");
		expect(treeEdgeInto(result.data, "n3").id).toBe("n4");
	});

	it("gives random 16-hex ids by default", () => {
		const result = addChild(frozen(MAP), "C");
		expect(result.focus).toMatch(/^[0-9a-f]{16}$/);
	});

	it("throws for a node that isn't in the mind map", () => {
		expect(() => addChild(frozen(MAP), "nope")).toThrow(/not part of the mind map/);
		const withGroup = mindmap("Root");
		withGroup.nodes.push({ id: "G", type: "group", x: 0, y: 0, width: 10, height: 10 });
		expect(() => addChild(withGroup, "G")).toThrow(/not part of the mind map/);
	});
});

describe("addSibling", () => {
	it("adds after the node, on the same side", () => {
		const result = addSibling(frozen(MAP), "A1", ids());
		expect(buildForest(result.data).nodes.get("A")?.children).toEqual(["A1", "n1", "A2", "A3"]);
		expect(result.focus).toBe("n1");
		expectClean(result.data);
	});

	it("adds before the node", () => {
		const result = addSibling(frozen(MAP), "A1", { ...ids(), before: true });
		expect(buildForest(result.data).nodes.get("A")?.children).toEqual(["n1", "A1", "A2", "A3"]);
		const a1 = nodeById(result.data, "A1");
		expect(nodeById(result.data, "n1").y).toBe(a1.y - DEFAULTS.siblingGap - DEFAULTS.nodeHeight);
		expectClean(result.data);
	});

	it("keeps a first-level sibling on its node's side, not the lighter one", () => {
		const result = addSibling(frozen(MAP), "A", ids());
		expect(nodeById(result.data, "n1").mindmap?.side).toBe("right");
		expect(buildForest(result.data).nodes.get("Root")?.children).toEqual(["A", "n1", "B", "C"]);
		const left = addSibling(frozen(MAP), "B", ids());
		expect(nodeById(left.data, "n1").mindmap?.side).toBe("left");
		expectClean(left.data);
	});

	it("adds a child when the node is a root", () => {
		const after = addSibling(frozen(MAP), "Root", ids());
		expect(buildForest(after.data).nodes.get("Root")?.children.at(-1)).toBe("n1");
		const before = addSibling(frozen(MAP), "Root", { ...ids(), before: true });
		expect(buildForest(before.data).nodes.get("Root")?.children[0]).toBe("n1");
		expectClean(before.data);
	});
});

describe("deleteSubtree", () => {
	it("removes the node, its descendants and every edge touching them", () => {
		const data = mindmap(dedent(MAP));
		data.edges.push({ id: "rel", fromNode: "B1", toNode: "A2a", mindmap: { tree: false } });
		const result = deleteSubtree(deepFreeze(data), "A2");
		expect(outline(result.data)).toBe(dedent(`
			Root
			  A
			    A1
			    A3
			  B <
			    B1
			  C
		`));
		expect(result.data.nodes.map((n) => n.id)).not.toContain("A2a");
		expect(result.data.edges.map((e) => e.id)).not.toContain("rel");
		expect(nodeById(result.data, "A3").mindmap?.order).toBe(1);
		expectClean(result.data);
	});

	it("selects the previous sibling on the same side", () => {
		expect(deleteSubtree(frozen(MAP), "A3").focus).toBe("A2");
		expect(deleteSubtree(frozen(MAP), "C").focus).toBe("A");
	});

	it("selects the parent when there is no previous sibling", () => {
		expect(deleteSubtree(frozen(MAP), "A1").focus).toBe("A");
		expect(deleteSubtree(frozen(MAP), "B").focus).toBe("Root");
	});

	it("deletes a whole tree from its root and selects nothing", () => {
		const result = deleteSubtree(frozen("One\n  One-a\nTwo\n  Two-a"), "One");
		expect(outline(result.data)).toBe("Two\n  Two-a");
		expect(result.data.edges).toHaveLength(1);
		expect(result.focus).toBeNull();
	});

	it("clears collapsed on a parent left with no children", () => {
		const result = deleteSubtree(frozen("Root\n  A [-]\n    A1"), "A1");
		expect(nodeById(result.data, "A").mindmap).toEqual({ order: 0, side: "right" });
		expectClean(result.data);
	});
});

describe("promote", () => {
	it("moves the node and its subtree to just after its parent", () => {
		const result = promote(frozen(MAP), "A2");
		expect(outline(result.data)).toBe(dedent(`
			Root
			  A
			    A1
			    A3
			  A2
			    A2a
			  B <
			    B1
			  C
		`));
		expect(result.focus).toBe("A2");
		expect(treeEdgeInto(result.data, "A2").id).toBe("A->A2");
		expectClean(result.data);
	});

	it("gives a node promoted to the first level its old branch's side", () => {
		const result = promote(frozen(MAP), "B1");
		expect(nodeById(result.data, "B1").mindmap).toEqual({ order: 2, side: "left" });
		expectClean(result.data);
	});

	it("does nothing to a first-level node or a root", () => {
		const before = frozen(MAP);
		for (const id of ["A", "Root"]) {
			const result = promote(before, id);
			expect(result).toEqual({ data: before, focus: id, changed: false });
			expect(result.data).toBe(before);
		}
	});

	it("clears collapsed on a parent left with no children", () => {
		const result = promote(frozen("Root\n  A\n    A1 [-]\n      A1a"), "A1a");
		expect(nodeById(result.data, "A1").mindmap?.collapsed).toBeUndefined();
		expectClean(result.data);
	});
});

describe("demote", () => {
	it("makes the node the last child of its previous sibling", () => {
		const result = demote(frozen(MAP), "A3");
		expect(outline(result.data)).toContain("    A2\n      A2a\n      A3");
		expect(nodeById(result.data, "A3").mindmap?.order).toBe(1);
		expectClean(result.data);
	});

	it("clears the stored side of a first-level node it demotes", () => {
		const result = demote(frozen(MAP), "C");
		expect(outline(result.data)).toContain("  A\n    A1\n    A2\n      A2a\n    A3\n    C\n  B <");
		expect(nodeById(result.data, "C").mindmap).toEqual({ order: 3 });
		expectClean(result.data);
	});

	it("uses the previous sibling on the same side", () => {
		// Under the root, B (left) sits between A and C in order, but C's same-side neighbour is A.
		const result = demote(frozen(MAP), "C");
		expect(buildForest(result.data).nodes.get("C")?.parent).toBe("A");
		const leftOnly = demote(frozen(MAP), "B");
		expect(leftOnly.changed).toBe(false);
	});

	it("moves a left branch's edge sides with it", () => {
		const result = demote(frozen("Root\n  L1 <\n  L2 <"), "L2");
		expect(treeEdgeInto(result.data, "L2")).toMatchObject({ fromNode: "L1", fromSide: "left", toSide: "right" });
		expectClean(result.data);
	});

	it("expands a collapsed new parent", () => {
		const result = demote(frozen("Root\n  A [-]\n    A1\n  B"), "B");
		expect(nodeById(result.data, "A").mindmap?.collapsed).toBeUndefined();
	});

	it("does nothing to a first sibling or a root", () => {
		const before = frozen(MAP);
		expect(demote(before, "A1").data).toBe(before);
		expect(demote(before, "Root").data).toBe(before);
	});
});

describe("moveUp / moveDown", () => {
	it("swaps with the neighbouring sibling", () => {
		const up = moveUp(frozen(MAP), "A3");
		expect(buildForest(up.data).nodes.get("A")?.children).toEqual(["A1", "A3", "A2"]);
		const down = moveDown(frozen(MAP), "A1");
		expect(buildForest(down.data).nodes.get("A")?.children).toEqual(["A2", "A1", "A3"]);
		expect(down.focus).toBe("A1");
		expectClean(down.data);
	});

	it("only touches the orders that change", () => {
		const before = frozen(MAP);
		const result = moveUp(before, "A3");
		const changed = result.data.nodes.filter((n, i) => JSON.stringify(n) !== JSON.stringify(before.nodes[i])).map((n) => n.id);
		expect(changed).toEqual(["A2", "A3"]);
	});

	it("moves among same-side siblings under a root", () => {
		// Root's children are A (right), B (left), C (right): C moving up swaps with A, skipping B.
		const result = moveUp(frozen(MAP), "C");
		expect(buildForest(result.data).nodes.get("Root")?.children).toEqual(["C", "B", "A"]);
		expectClean(result.data);
	});

	it("does nothing at either end, or on a root", () => {
		const before = frozen(MAP);
		expect(moveUp(before, "A1").changed).toBe(false);
		expect(moveDown(before, "A3").changed).toBe(false);
		expect(moveUp(before, "B").changed).toBe(false);
		expect(moveDown(before, "Root").changed).toBe(false);
	});
});

describe("reparent", () => {
	it("moves a subtree under another node, last by default", () => {
		const result = reparent(frozen(MAP), "A2", "B1");
		expect(outline(result.data)).toBe(dedent(`
			Root
			  A
			    A1
			    A3
			  B <
			    B1
			      A2
			        A2a
			  C
		`));
		expect(treeEdgeInto(result.data, "A2")).toMatchObject({ id: "A->A2", fromNode: "B1", fromSide: "left", toSide: "right" });
		expect(treeEdgeInto(result.data, "A2a")).toMatchObject({ fromSide: "left", toSide: "right" });
		expectClean(result.data);
	});

	it("inserts at an index", () => {
		const result = reparent(frozen(MAP), "C", "A", { index: 0 });
		expect(buildForest(result.data).nodes.get("A")?.children).toEqual(["C", "A1", "A2", "A3"]);
		expectClean(result.data);
	});

	it("reorders within the same parent", () => {
		const result = reparent(frozen(MAP), "A1", "A", { index: 2 });
		expect(buildForest(result.data).nodes.get("A")?.children).toEqual(["A2", "A3", "A1"]);
		expectClean(result.data);
	});

	it("does nothing when the node is already there", () => {
		const before = frozen(MAP);
		expect(reparent(before, "A2", "A", { index: 1 }).data).toBe(before);
	});

	it("refuses to move a node into its own subtree", () => {
		const before = frozen(MAP);
		expect(reparent(before, "A", "A2a").data).toBe(before);
		expect(reparent(before, "A", "A").data).toBe(before);
		expect(canReparent(before, "A", "A2a")).toBe(false);
		expect(canReparent(before, "A2a", "B")).toBe(true);
		expect(canReparent(before, "A2a", "missing")).toBe(false);
	});

	it("switches a first-level branch's side when asked, with its whole subtree", () => {
		const result = reparent(frozen(MAP), "A", "Root", { index: 0, side: "left" });
		expect(nodeById(result.data, "A").mindmap?.side).toBe("left");
		expect(treeEdgeInto(result.data, "A2a")).toMatchObject({ fromSide: "left", toSide: "right" });
		expectClean(result.data);
	});

	it("gives a node moved to the first level a side, and clears it when moved deeper", () => {
		const up = reparent(frozen(MAP), "A2a", "Root");
		expect(nodeById(up.data, "A2a").mindmap?.side).toBe("left");
		const down = reparent(frozen(MAP), "B", "C");
		expect(nodeById(down.data, "B").mindmap).toEqual({ order: 0 });
		expect(treeEdgeInto(down.data, "B1")).toMatchObject({ fromSide: "right", toSide: "left" });
		expectClean(down.data);
	});

	it("moves a whole tree under another, dropping its root mark", () => {
		const result = reparent(frozen("One\n  One-a\nTwo\n  Two-a"), "Two", "One-a", ids());
		expect(outline(result.data)).toBe("One\n  One-a\n    Two\n      Two-a");
		expect(nodeById(result.data, "Two").mindmap).toEqual({ order: 0 });
		expect(treeEdgeInto(result.data, "Two")).toEqual({ id: "n1", fromNode: "One-a", toNode: "Two", fromSide: "right", toSide: "left", toEnd: "none", mindmap: { tree: true } });
		expectClean(result.data);
	});

	it("turns an inferred parent edge into an explicit one", () => {
		const data = deepFreeze(mindmap("Root\n  A\n  B", { marks: false }));
		const result = reparent(data, "B", "A");
		expect(treeEdgeInto(result.data, "B").mindmap).toEqual({ tree: true });
	});

	it("expands a collapsed new parent and tidies the old one", () => {
		const result = reparent(frozen("Root\n  A [-]\n    A1\n  B [-]\n    B1"), "B1", "A");
		expect(nodeById(result.data, "A").mindmap?.collapsed).toBeUndefined();
		expect(nodeById(result.data, "B").mindmap?.collapsed).toBeUndefined();
		expectClean(result.data);
	});
});

describe("toggleCollapse", () => {
	it("folds and unfolds", () => {
		const folded = toggleCollapse(frozen(MAP), "A");
		expect(nodeById(folded.data, "A").mindmap?.collapsed).toBe(true);
		expect(buildForest(folded.data).nodes.get("A2a")?.hidden).toBe(true);
		const unfolded = toggleCollapse(deepFreeze(folded.data), "A");
		expect(unfolded.data).toEqual(mindmap(dedent(MAP)));
		expect(unfolded.focus).toBe("A");
	});

	it("does nothing on a leaf", () => {
		const before = frozen(MAP);
		expect(toggleCollapse(before, "A1").changed).toBe(false);
	});
});

describe("togglePin", () => {
	it("pins and unpins a node, but never a root", () => {
		const pinned = togglePin(frozen("Root\n  A"), "A");
		expect(nodeById(pinned.data, "A").mindmap?.pinned).toBe(true);
		expect(nodeById(togglePin(pinned.data, "A").data, "A").mindmap?.pinned).toBeUndefined();
		expect(togglePin(frozen("Root\n  A"), "Root").changed).toBe(false);
	});
});

describe("unpinAll", () => {
	const pinned = (text: string, pins: string[]) => deepFreeze(pins.reduce((d, id) => togglePin(d, id).data, mindmap(dedent(text))));

	it("unpins every node on the canvas", () => {
		const data = pinned(MAP, ["A2", "B1"]);
		const result = unpinAll(data);
		expect(result.changed).toBe(true);
		expect(result.data.nodes.some((n) => n.mindmap?.pinned)).toBe(false);
		expectClean(result.data);
	});

	it("changes nothing when no node is pinned", () => {
		const data = frozen(MAP);
		expect(unpinAll(data)).toMatchObject({ data, changed: false });
	});

	it("unpins only the given tree", () => {
		const data = pinned("Root\n  A\nOther\n  B", ["A", "B"]);
		const result = unpinAll(data, { root: "Root" });
		expect(nodeById(result.data, "A").mindmap?.pinned).toBeUndefined();
		expect(nodeById(result.data, "B").mindmap?.pinned).toBe(true);
	});
});

describe("setLayout", () => {
	it("changes the canvas's layout and the tree edge sides", () => {
		const result = setLayout(frozen("Root\n  A\n    A1\n  B <"), "down");
		expect(result.data.mindmap?.layout).toBe("down");
		expect(treeEdgeInto(result.data, "A1")).toMatchObject({ fromSide: "bottom", toSide: "top" });
		expect(invariantViolations(result.data)).toEqual([]);
	});

	it("keeps stored sides when leaving balanced, so coming back restores them", () => {
		const right = setLayout(frozen("Root\n  A\n  B <"), "right");
		expect(nodeById(right.data, "B").mindmap?.side).toBe("left");
		expect(treeEdgeInto(right.data, "B")).toMatchObject({ fromSide: "right", toSide: "left" });
		const back = setLayout(right.data, "balanced");
		expect(outline(back.data)).toBe("Root\n  A\n  B <");
		expect(invariantViolations(back.data)).toEqual([]);
	});

	it("gives branches without a stored side one when entering balanced, filling the lighter side", () => {
		const right = mindmap("Root\n  A\n    A1\n    A2\n  B\n  C", { layout: "right" });
		const result = setLayout(deepFreeze(right), "balanced");
		expect(outline(result.data)).toBe("Root\n  A\n    A1\n    A2\n  B <\n  C <");
		expect(invariantViolations(result.data)).toEqual([]);
	});

	it("sets one tree's layout, and clears it when it matches the canvas's", () => {
		const data = frozen("R1\n  A\nR2\n  B");
		const result = setLayout(data, "down", { root: "R2" });
		expect(nodeById(result.data, "R2").mindmap?.layout).toBe("down");
		expect(result.data.mindmap?.layout).toBe("balanced");
		expect(treeEdgeInto(result.data, "B")).toMatchObject({ fromSide: "bottom", toSide: "top" });
		expect(treeEdgeInto(result.data, "A")).toMatchObject({ fromSide: "right", toSide: "left" });
		expect(nodeById(setLayout(result.data, "balanced", { root: "R2" }).data, "R2").mindmap?.layout).toBeUndefined();
		// Setting the canvas to the tree's layout clears the tree's own.
		expect(nodeById(setLayout(result.data, "down").data, "R2").mindmap?.layout).toBeUndefined();
	});

	it("does nothing for a node that isn't a root", () => {
		expect(setLayout(frozen("Root\n  A"), "down", { root: "A" }).changed).toBe(false);
	});
});

describe("per-tree layout", () => {
	it("new nodes follow their own tree's layout", () => {
		const data = mindmap("R1\n  A\nR2\n  B");
		nodeById(data, "R2").mindmap = { role: "root", layout: "down" };
		const result = addChild(deepFreeze(data), "R2", ids());
		expect(treeEdgeInto(result.data, "n1")).toMatchObject({ fromSide: "bottom", toSide: "top" });
		expect(nodeById(result.data, "n1").mindmap?.side).toBeUndefined();
	});

	it("a root moved into another tree loses its own layout", () => {
		const data = mindmap("R1\n  A\nR2\n  B");
		nodeById(data, "R2").mindmap = { role: "root", layout: "down" };
		const result = reparent(deepFreeze(data), "R2", "A");
		expect(nodeById(result.data, "R2").mindmap?.layout).toBeUndefined();
		expect(treeEdgeInto(result.data, "B")).toMatchObject({ fromSide: "right", toSide: "left" });
	});
});

describe("duplicateSubtree", () => {
	it("copies the subtree as the next sibling, with new ids", () => {
		const result = duplicateSubtree(frozen(MAP), "A2", ids());
		expect(outline(result.data)).toContain("    A2\n      A2a\n    A2\n      A2a\n    A3");
		expect(result.focus).toBe("n1");
		const children = buildForest(result.data).nodes.get("A")?.children;
		expect(children).toEqual(["A1", "A2", "n1", "A3"]);
		expect(buildForest(result.data).nodes.get("n1")?.children).toEqual(["n2"]);
		expectClean(result.data);
	});

	it("offsets the copy below the original subtree", () => {
		const result = duplicateSubtree(frozen(MAP), "A2", ids());
		const a2 = nodeById(result.data, "A2");
		const a2a = nodeById(result.data, "A2a");
		const height = Math.max(a2.y + a2.height, a2a.y + a2a.height) - Math.min(a2.y, a2a.y);
		expect(nodeById(result.data, "n1")).toMatchObject({ x: a2.x, y: a2.y + height + DEFAULTS.siblingGap });
	});

	it("copies relations inside the subtree but not ones leaving it", () => {
		const data = mindmap(dedent(MAP));
		data.edges.push({ id: "inside", fromNode: "A1", toNode: "A3", mindmap: { tree: false } });
		data.edges.push({ id: "leaving", fromNode: "A1", toNode: "B1", mindmap: { tree: false } });
		const result = duplicateSubtree(deepFreeze(data), "A", ids());
		const copies = result.data.edges.filter((e) => e.mindmap?.tree === false);
		expect(copies.map((e) => `${e.fromNode}->${e.toNode}`)).toEqual(["A1->A3", "A1->B1", "n2->n5"]);
		expectClean(result.data);
	});

	it("duplicates a whole tree as a new root", () => {
		const result = duplicateSubtree(frozen("One\n  One-a"), "One", ids());
		expect(outline(result.data)).toBe("One\n  One-a\nOne\n  One-a");
		expect(buildForest(result.data).roots).toEqual(["One", "n1"]);
		expectClean(result.data);
	});
});

describe("normalize", () => {
	it("writes down what was inferred", () => {
		const plain = deepFreeze(mindmap(dedent(MAP), { marks: false }));
		const result = normalize(plain);
		expect(result.issues).toEqual([]);
		expect(outline(result.data)).toBe(outline(plain));
		expectClean(result.data);
		expect(normalize(deepFreeze(result.data)).changed).toBe(false);
	});

	it("marks relations, removes dangling edges and tidies stray keys", () => {
		const data = mindmap("Root\n  A\n    A1\n  B");
		data.edges.push({ id: "rel", fromNode: "A1", toNode: "B" });
		data.edges.push({ id: "dangling", fromNode: "A1", toNode: "gone" });
		nodeById(data, "A1").mindmap = { order: 0, side: "left", collapsed: true };
		const result = normalize(deepFreeze(data));
		expect(result.data.edges.find((e) => e.id === "rel")?.mindmap).toEqual({ tree: false });
		expect(result.data.edges.map((e) => e.id)).not.toContain("dangling");
		expect(nodeById(result.data, "A1").mindmap).toEqual({ order: 0 });
		expect(result.issues.map((i) => i.kind)).toEqual(["dangling-edge", "multiple-parents"]);
		expectClean(result.data);
	});

	it("cleans up the canvas Obsidian saved in the spike", () => {
		const result = normalize(deepFreeze(loadFixture("spike.canvas")));
		expectClean(result.data);
		// The spike stored `side` on second-level nodes; only first-level nodes keep it.
		expect(nodeById(result.data, "c8bcb2cb1993981f").mindmap).toEqual({ order: 0 });
		expect(nodeById(result.data, "a").mindmap).toEqual({ order: 0, side: "right" });
	});
});

describe("convertToMindmap", () => {
	it("converts a canvas that is already a forest", () => {
		const plain = deepFreeze(mindmap(dedent(MAP), { marks: false, plain: true }));
		const result = convertToMindmap(plain);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.data.mindmap).toEqual({ version: 1, layout: "balanced" });
		expect(outline(result.data)).toBe(outline(plain));
		expectClean(result.data);
	});

	it("takes a layout", () => {
		const result = convertToMindmap(mindmap("Root\n  A", { marks: false, plain: true }), { layout: "down" });
		expect(result.ok && result.data.mindmap?.layout).toBe("down");
		expect(result.ok && result.data.edges[0]).toMatchObject({ fromSide: "bottom", toSide: "top" });
	});

	it("refuses a canvas with groups, and reports why", () => {
		const result = convertToMindmap(loadFixture("sample.canvas"));
		expect(result).toMatchObject({ ok: false, issues: [{ kind: "group" }] });
	});

	it("refuses a canvas with cycles or several parents", () => {
		const data: CanvasData = {
			nodes: ["A", "B", "C"].map((id) => ({ id, type: "text", text: id, x: 0, y: 0, width: 10, height: 10 })),
			edges: [
				{ id: "ab", fromNode: "A", toNode: "B" },
				{ id: "bc", fromNode: "B", toNode: "C" },
				{ id: "ca", fromNode: "C", toNode: "A" },
				{ id: "ac", fromNode: "A", toNode: "C" },
			],
		};
		const result = convertToMindmap(data);
		expect(result.ok).toBe(false);
		expect(result.issues.map((i) => i.kind).sort()).toEqual(["cycle", "multiple-parents"]);
	});
});

describe("newMindmap", () => {
	it("creates a mind map with one selected root", () => {
		const result = newMindmap({ ...ids(), text: "Plan" });
		expect(result).toEqual({
			changed: true,
			focus: "n1",
			data: {
				mindmap: { version: 1, layout: "balanced" },
				nodes: [{ id: "n1", type: "text", text: "Plan", x: 0, y: 0, width: DEFAULTS.rootWidth, height: DEFAULTS.rootHeight, mindmap: { role: "root" } }],
				edges: [],
			},
		});
		expectClean(result.data);
	});
});

describe("unknown data", () => {
	it("survives every operation", () => {
		const data = mindmap(dedent(MAP));
		data.extra = { keep: true };
		data.mindmap = { version: 1, layout: "balanced", theme: "classic", custom: 1 };
		nodeById(data, "A2").styleAttributes = { shape: "pill" };
		nodeById(data, "A2").mindmap = { ...nodeById(data, "A2").mindmap, style: { fontSize: 20 }, pinned: true };
		data.edges[0] = { ...data.edges[0], label: "hi", fromEnd: "arrow", other: [1, 2] } as CanvasData["edges"][number];
		const frozenData = deepFreeze(data);
		const ops = [
			(d: CanvasData) => promote(d, "A2"),
			(d: CanvasData) => demote(d, "A3"),
			(d: CanvasData) => reparent(d, "A2", "C"),
			(d: CanvasData) => moveDown(d, "A2"),
			(d: CanvasData) => toggleCollapse(d, "A2"),
			(d: CanvasData) => addChild(d, "A2", ids()),
			(d: CanvasData) => normalize(d),
		];
		for (const op of ops) {
			const out = op(frozenData).data;
			expect(out.extra).toEqual({ keep: true });
			expect(out.mindmap).toMatchObject({ theme: "classic", custom: 1 });
			expect(nodeById(out, "A2")).toMatchObject({ styleAttributes: { shape: "pill" }, mindmap: { style: { fontSize: 20 }, pinned: true } });
			expect(out.edges.find((e) => e.id === "Root->A")).toMatchObject({ label: "hi", fromEnd: "arrow", other: [1, 2] });
		}
	});
});
