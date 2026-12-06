import { describe, expect, it } from "vitest";
import { applyPatch, diffCanvas, isEmptyPatch } from "../src/core/diff";
import { deepEqual } from "../src/core/equal";
import { sequentialIds } from "../src/core/ids";
import { addChild, deleteSubtree, moveUp, promote, reparent, toggleCollapse } from "../src/core/ops";
import type { CanvasData } from "../src/core/types";
import { dedent, deepFreeze, loadFixture, mindmap } from "./helpers";

const MAP = dedent(`
	Root
	  A
	    A1
	    A2
	  B <
`);

describe("deepEqual", () => {
	it("ignores key order and undefined-valued keys", () => {
		expect(deepEqual({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
		expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
		expect(deepEqual({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
		expect(deepEqual({ a: 1 }, { a: "1" })).toBe(false);
		expect(deepEqual([], {})).toBe(false);
		expect(deepEqual(null, {})).toBe(false);
	});
});

describe("diffCanvas", () => {
	it("is empty for identical data, even with keys reordered", () => {
		const reverseKeys = (value: unknown): unknown => {
			if (Array.isArray(value)) return value.map(reverseKeys);
			if (typeof value !== "object" || value === null) return value;
			return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)]));
		};
		const a = loadFixture("spike.canvas");
		const b = reverseKeys(a) as CanvasData;
		expect(JSON.stringify(b)).not.toBe(JSON.stringify(a));
		expect(isEmptyPatch(diffCanvas(a, b))).toBe(true);
	});

	it("lists added, updated and removed nodes and edges", () => {
		const before = deepFreeze(mindmap(MAP));
		const after = deleteSubtree(addChild(before, "B", { newId: sequentialIds("n") }).data, "A2").data;
		const patch = diffCanvas(before, after);
		expect(patch.nodes.added.map((n) => n.id)).toEqual(["n1"]);
		expect(patch.edges.added.map((e) => e.id)).toEqual(["n2"]);
		expect(patch.nodes.removed).toEqual(["A2"]);
		expect(patch.edges.removed).toEqual(["A->A2"]);
		expect(patch.nodes.updated).toEqual([]);
		expect(patch.mindmap).toBeUndefined();
	});

	it("carries whole updated objects", () => {
		const before = deepFreeze(mindmap(MAP));
		const patch = diffCanvas(before, toggleCollapse(before, "A").data);
		expect(patch.nodes.updated).toEqual([{ ...before.nodes[1], mindmap: { order: 0, side: "right", collapsed: true } }]);
	});

	it("includes a top-level mindmap change, and its removal", () => {
		const before = mindmap(MAP);
		const themed = { ...before, mindmap: { version: 1 as const, layout: "right" } };
		expect(diffCanvas(before, themed).mindmap).toEqual({ value: { version: 1, layout: "right" } });
		const { mindmap: _, ...plain } = before;
		const removal = diffCanvas(before, plain as CanvasData);
		expect(removal.mindmap).toEqual({ value: undefined });
		expect(applyPatch(before, removal).mindmap).toBeUndefined();
	});

	it("round-trips: applying the diff reproduces the result of each op", () => {
		const before = deepFreeze(mindmap(MAP));
		const results = [
			addChild(before, "A1", { newId: sequentialIds("n") }).data,
			deleteSubtree(before, "A").data,
			promote(before, "A2").data,
			reparent(before, "A", "B").data,
			moveUp(before, "A2").data,
			toggleCollapse(before, "A").data,
		];
		for (const after of results) {
			const patch = diffCanvas(before, after);
			expect(isEmptyPatch(patch)).toBe(false);
			expect(deepEqual(applyPatch(before, patch), after)).toBe(true);
		}
	});

	it("only lists what an op touched", () => {
		const before = deepFreeze(mindmap(MAP));
		const patch = diffCanvas(before, promote(before, "A2").data);
		// A2 moves to just after A under the root, so B's order goes from 1 to 2.
		expect(patch.nodes.updated.map((n) => n.id)).toEqual(["A2", "B"]);
		expect(patch.edges.updated.map((e) => e.id)).toEqual(["A->A2"]);
	});
});
