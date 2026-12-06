import { describe, expect, it } from "vitest";
import { ancestorIds, buildForest, foldedCounts, isMindmap, sameSideSiblings, subtreeIds } from "../src/core/model";
import type { CanvasData, CanvasEdge, CanvasNode } from "../src/core/types";
import { dedent, loadFixture, mindmap, outline } from "./helpers";

const text = (id: string, x = 0, y = 0, extra: Partial<CanvasNode> = {}): CanvasNode => ({ id, type: "text", text: id, x, y, width: 100, height: 40, ...extra });
const edge = (from: string, to: string, extra: Partial<CanvasEdge> = {}): CanvasEdge => ({ id: `${from}->${to}`, fromNode: from, toNode: to, ...extra });
const kinds = (data: CanvasData) => buildForest(data).issues.map((i) => i.kind);

describe("buildForest: structure", () => {
	const map = mindmap(dedent(`
		Root
		  A
		    A1
		    A2
		      A2a
		  B <
		    B1
	`));

	it("reproduces the outline it was built from", () => {
		expect(outline(map)).toBe(dedent(`
			Root
			  A
			    A1
			    A2
			      A2a
			  B <
			    B1
		`));
	});

	it("computes depth, root, branch and side", () => {
		const forest = buildForest(map);
		expect(forest.roots).toEqual(["Root"]);
		expect(forest.issues).toEqual([]);
		const a2a = forest.nodes.get("A2a");
		expect(a2a).toMatchObject({ depth: 3, root: "Root", branch: "A", side: "right", parent: "A2", parentEdge: "A2->A2a" });
		expect(forest.nodes.get("B1")).toMatchObject({ depth: 2, branch: "B", side: "left" });
		expect(forest.nodes.get("Root")).toMatchObject({ depth: 0, branch: null, side: null, parent: null, parentEdge: null });
	});

	it("answers subtree, ancestor and sibling queries", () => {
		const forest = buildForest(map);
		expect(subtreeIds(forest, "A")).toEqual(["A", "A1", "A2", "A2a"]);
		expect(ancestorIds(forest, "A2a")).toEqual(["A2", "A", "Root"]);
		expect(sameSideSiblings(forest, "A")).toEqual(["A"]);
		expect(sameSideSiblings(forest, "A1")).toEqual(["A1", "A2"]);
		expect(sameSideSiblings(forest, "Root")).toEqual(["Root"]);
	});

	it("holds several trees, in file order", () => {
		const data = mindmap("One\n  One-a\nTwo\n  Two-a");
		expect(buildForest(data).roots).toEqual(["One", "Two"]);
		expect(buildForest(data).nodes.get("Two-a")?.root).toBe("Two");
	});

	it("treats a node with no edges as its own single-node tree", () => {
		const data: CanvasData = { nodes: [text("solo")], edges: [] };
		const forest = buildForest(data);
		expect(forest.roots).toEqual(["solo"]);
		expect(forest.nodes.get("solo")).toMatchObject({ depth: 0, children: [] });
	});

	it("treats a node that only has relations as a root", () => {
		const data = mindmap("Root\n  A");
		data.nodes.push(text("loose", 500, 500));
		data.edges.push(edge("loose", "A", { mindmap: { tree: false } }));
		const forest = buildForest(data);
		expect(forest.roots).toEqual(["Root", "loose"]);
		expect(forest.relations).toEqual(["loose->A"]);
		expect(forest.nodes.get("A")?.parent).toBe("Root");
	});

	it("marks collapsed nodes and hides their descendants", () => {
		const data = mindmap("Root\n  A [-]\n    A1\n      A1a\n  B");
		const forest = buildForest(data);
		expect(forest.nodes.get("A")).toMatchObject({ collapsed: true, hidden: false });
		expect(forest.nodes.get("A1")?.hidden).toBe(true);
		expect(forest.nodes.get("A1a")?.hidden).toBe(true);
		expect(forest.nodes.get("B")?.hidden).toBe(false);
	});

	it("ignores collapsed on a leaf", () => {
		const data = mindmap("Root\n  A [-]");
		expect(buildForest(data).nodes.get("A")?.collapsed).toBe(false);
	});

	it("knows whether a canvas is a mind map", () => {
		expect(isMindmap(mindmap("Root"))).toBe(true);
		expect(isMindmap(mindmap("Root", { plain: true }))).toBe(false);
	});
});

describe("buildForest: sibling order", () => {
	it("sorts by mindmap.order before position", () => {
		const data: CanvasData = {
			nodes: [text("R"), text("low", 200, 100, { mindmap: { order: 1 } }), text("high", 200, -100, { mindmap: { order: 0 } })],
			edges: [edge("R", "low"), edge("R", "high")],
		};
		expect(buildForest(data).nodes.get("R")?.children).toEqual(["high", "low"]);
		data.nodes[1] = text("low", 200, 100, { mindmap: { order: 0 } });
		data.nodes[2] = text("high", 200, -100, { mindmap: { order: 1 } });
		expect(buildForest(data).nodes.get("R")?.children).toEqual(["low", "high"]);
	});

	it("falls back to y, then file order, without stored order", () => {
		const data: CanvasData = {
			nodes: [text("R"), text("c", 200, 300), text("a", 200, -50), text("b1", 200, 100), text("b2", 200, 100)],
			edges: [edge("R", "c"), edge("R", "b2"), edge("R", "a"), edge("R", "b1")],
		};
		expect(buildForest(data).nodes.get("R")?.children).toEqual(["a", "b1", "b2", "c"]);
	});

	it("falls back to x in a downward layout", () => {
		const data: CanvasData = {
			mindmap: { version: 1, layout: "down" },
			nodes: [text("R"), text("right", 300, 200), text("left", -300, 300)],
			edges: [edge("R", "right"), edge("R", "left")],
		};
		expect(buildForest(data).nodes.get("R")?.children).toEqual(["left", "right"]);
	});

	it("puts ordered children before unordered ones", () => {
		const data: CanvasData = {
			nodes: [text("R"), text("loose", 200, -500), text("kept", 200, 500, { mindmap: { order: 0 } })],
			edges: [edge("R", "loose"), edge("R", "kept")],
		};
		expect(buildForest(data).nodes.get("R")?.children).toEqual(["kept", "loose"]);
	});
});

describe("buildForest: sides", () => {
	it("infers a missing side from position relative to the root", () => {
		const data: CanvasData = {
			mindmap: { version: 1 },
			nodes: [text("R"), text("west", -300, 0), text("east", 300, 0), text("west-child", -500, 0)],
			edges: [edge("R", "west"), edge("R", "east"), edge("west", "west-child")],
		};
		const forest = buildForest(data);
		expect(forest.nodes.get("west")?.side).toBe("left");
		expect(forest.nodes.get("east")?.side).toBe("right");
		expect(forest.nodes.get("west-child")?.side).toBe("left");
	});

	it("lets the layout mode override stored sides", () => {
		const base = mindmap("Root\n  A\n  B <\n    B1");
		const as = (layout: string) => buildForest({ ...base, mindmap: { version: 1, layout } });
		expect(as("right").nodes.get("B1")?.side).toBe("right");
		expect(as("left").nodes.get("A")?.side).toBe("left");
		expect(as("down").nodes.get("B")?.side).toBeNull();
		expect(as("balanced").nodes.get("B1")?.side).toBe("left");
	});

	it("ignores a side stored on a deeper node", () => {
		const data = mindmap("Root\n  A <\n    A1");
		(data.nodes.find((n) => n.id === "A1") as CanvasNode).mindmap = { order: 0, side: "right" };
		expect(buildForest(data).nodes.get("A1")?.side).toBe("left");
	});
});

describe("buildForest: inferring tree edges", () => {
	it("infers a tree from unmarked edges", () => {
		const data = mindmap("Root\n  A\n    A1\n  B", { marks: false });
		const forest = buildForest(data);
		expect(outline(data, forest)).toBe("Root\n  A\n    A1\n  B");
		expect(forest.treeEdges).toHaveLength(3);
		expect(forest.issues).toEqual([]);
	});

	it("treats edges marked tree: false as relations", () => {
		const data = mindmap("Root\n  A\n  B");
		data.edges.push(edge("A", "B", { mindmap: { tree: false } }));
		const forest = buildForest(data);
		expect(forest.relations).toEqual(["A->B"]);
		expect(forest.nodes.get("B")?.parent).toBe("Root");
		expect(forest.issues).toEqual([]);
	});

	it("prefers explicit tree edges over inferred ones, wherever they are in the file", () => {
		const data: CanvasData = {
			nodes: [text("R"), text("P"), text("C")],
			edges: [edge("R", "C"), edge("R", "P"), edge("P", "C", { mindmap: { tree: true } })],
		};
		const forest = buildForest(data);
		expect(forest.nodes.get("C")?.parent).toBe("P");
		expect(forest.relations).toEqual(["R->C"]);
		expect(kinds(data)).toEqual(["multiple-parents"]);
	});
});

describe("buildForest: cycles", () => {
	it("breaks an unmarked cycle at the edge that closes it", () => {
		const data: CanvasData = { nodes: [text("A"), text("B"), text("C")], edges: [edge("A", "B"), edge("B", "C"), edge("C", "A")] };
		const forest = buildForest(data);
		expect(forest.roots).toEqual(["A"]);
		expect(outline(data, forest)).toBe("A\n  B\n    C");
		expect(forest.relations).toEqual(["C->A"]);
		expect(forest.issues).toMatchObject([{ kind: "cycle", edgeId: "C->A" }]);
	});

	it("breaks a cycle of explicit tree edges the same way", () => {
		const tree = { mindmap: { tree: true } };
		const data: CanvasData = { nodes: [text("A"), text("B")], edges: [edge("A", "B", tree), edge("B", "A", tree)] };
		const forest = buildForest(data);
		expect(forest.roots).toEqual(["A"]);
		expect(kinds(data)).toEqual(["cycle"]);
	});

	it("treats a self-loop as a relation", () => {
		const data: CanvasData = { nodes: [text("A")], edges: [edge("A", "A")] };
		const forest = buildForest(data);
		expect(forest.roots).toEqual(["A"]);
		expect(forest.relations).toEqual(["A->A"]);
		expect(kinds(data)).toEqual(["cycle"]);
	});

	it("still places every node when a cycle has no way in", () => {
		const data: CanvasData = { nodes: [text("X"), text("Y"), text("Z")], edges: [edge("Y", "Z"), edge("Z", "Y"), edge("X", "Y")] };
		const forest = buildForest(data);
		expect(forest.nodes.size).toBe(3);
		expect(forest.roots).toEqual(["X"]);
		expect(outline(data, forest)).toBe("X\n  Y\n    Z");
	});
});

describe("buildForest: several parents, roots and orphans", () => {
	it("keeps the first parent and downgrades the rest", () => {
		const data: CanvasData = {
			nodes: [text("R"), text("P1"), text("P2"), text("C")],
			edges: [edge("R", "P1"), edge("R", "P2"), edge("P1", "C"), edge("P2", "C")],
		};
		const forest = buildForest(data);
		expect(forest.nodes.get("C")?.parent).toBe("P1");
		expect(forest.relations).toEqual(["P2->C"]);
		expect(forest.issues).toMatchObject([{ kind: "multiple-parents", nodeId: "C", edgeId: "P2->C" }]);
	});

	it("never gives a marked root a parent", () => {
		const data = mindmap("Root\n  A\nOther");
		data.edges.push(edge("A", "Other", { mindmap: { tree: true } }));
		const forest = buildForest(data);
		expect(forest.roots).toEqual(["Root", "Other"]);
		expect(kinds(data)).toEqual(["parent-of-root"]);
	});

	it("ignores dangling edges, and an orphaned child becomes a root", () => {
		// "Gone" was deleted outside the plugin, leaving its edge and child behind.
		const data = mindmap("Root\n  Gone\n    Orphan\n      Kid\n  Kept");
		data.nodes = data.nodes.filter((n) => n.id !== "Gone");
		const forest = buildForest(data);
		expect(forest.dangling.sort()).toEqual(["Gone->Orphan", "Root->Gone"]);
		expect(forest.roots).toEqual(["Root", "Orphan"]);
		expect(outline(data, forest)).toBe("Root\n  Kept\nOrphan\n  Kid");
		expect(kinds(data)).toEqual(["dangling-edge", "dangling-edge"]);
	});

	it("reports duplicate ids and uses the first", () => {
		const data: CanvasData = {
			nodes: [text("R"), text("A", 200), text("A", 999)],
			edges: [edge("R", "A"), edge("R", "A")],
		};
		const forest = buildForest(data);
		expect(forest.nodes.size).toBe(2);
		expect(kinds(data)).toEqual(["duplicate-node-id", "duplicate-edge-id"]);
	});
});

describe("buildForest: groups", () => {
	it("leaves groups unplaced and treats their edges as relations", () => {
		const group: CanvasNode = { id: "G", type: "group", label: "Box", x: -50, y: -50, width: 500, height: 500 };
		const data: CanvasData = {
			nodes: [group, text("R"), text("A", 200)],
			edges: [edge("R", "A"), edge("G", "R"), edge("R", "G", { mindmap: { tree: true } })],
		};
		const forest = buildForest(data);
		expect(forest.unplaced).toEqual(["G"]);
		expect(forest.nodes.has("G")).toBe(false);
		expect(forest.roots).toEqual(["R"]);
		expect(forest.relations).toEqual(["G->R", "R->G"]);
		expect(kinds(data)).toEqual(["group", "group-edge"]);
	});
});

describe("buildForest: fixtures", () => {
	it("reads the JSON Canvas sample: a group, and one inferred edge", () => {
		const data = loadFixture("sample.canvas");
		const forest = buildForest(data);
		expect(forest.unplaced).toEqual(["754a8ef995f366bc"]);
		expect(forest.treeEdges).toEqual(["6fa11ab87f90b8af"]);
		// readme.md, logo.svg (with "Learn more" as its child) and spec/1.0.md, in file order.
		expect(forest.roots).toEqual(["8132d4d894c80022", "7efdbbe0c4742315", "0ba565e7f30e0652"]);
		expect(forest.nodes.get("7efdbbe0c4742315")?.children).toEqual(["59e896bc8da20699"]);
		expect(forest.nodes.get("59e896bc8da20699")?.side).toBe("right");
		expect(kinds(data)).toEqual(["group"]);
	});

	it("reads the canvas Obsidian saved in the phase 0 spike", () => {
		const data = loadFixture("spike.canvas");
		const forest = buildForest(data);
		expect(forest.issues).toEqual([]);
		expect(outline(data, forest)).toBe("Root\n  Branch A\n    Typed child\n    Line one\nline two\n  Branch B");
		expect(forest.nodes.get("a")).toMatchObject({ depth: 1, side: "right", children: ["c8bcb2cb1993981f", "acd00f1824797216"] });
	});
});

describe("foldedCounts", () => {
	it("counts every descendant a visible folded node hides, and hides them", () => {
		const forest = buildForest(mindmap(dedent(`
			Root
			  A [-]
			    A1
			    A2 [-]
			      A2a
			  B
			    B1 [-]
			      B1a
			      B1b
		`)));
		expect([...foldedCounts(forest)]).toEqual([["A", 3], ["B1", 2]]);
		expect(["A1", "A2", "A2a", "B1a", "B1b"].every((id) => forest.nodes.get(id)?.hidden)).toBe(true);
		expect(["Root", "A", "B", "B1"].some((id) => forest.nodes.get(id)?.hidden)).toBe(false);
	});
});
