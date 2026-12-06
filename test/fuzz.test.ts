/**
 * Random sequences of operations on random mind maps, checking after every step that:
 * - the input was not mutated (it is deep-frozen),
 * - the result keeps every invariant (no issues, contiguous orders, sides and edge sides right),
 * - `changed` is true exactly when the data differs, and a no-op returns the input itself,
 * - the focus is a node in the result,
 * - the node count changes by the expected amount,
 * - applying `diffCanvas(before, after)` to `before` reproduces `after`.
 * Each run also checks that every operation made at least one real change.
 */
import { describe, expect, it } from "vitest";
import { applyPatch, diffCanvas } from "../src/core/diff";
import { deepEqual } from "../src/core/equal";
import { sequentialIds } from "../src/core/ids";
import { buildForest, subtreeIds } from "../src/core/model";
import {
	addChild,
	addSibling,
	deleteSubtree,
	demote,
	duplicateSubtree,
	moveDown,
	moveUp,
	promote,
	reparent,
	toggleCollapse,
	type OpResult,
} from "../src/core/ops";
import type { CanvasData } from "../src/core/types";
import { deepFreeze, invariantViolations, mindmap } from "./helpers";

/** mulberry32: a small seeded PRNG, so a failure can be replayed. */
function rng(seed: number) {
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

function randomOutline(r: ReturnType<typeof rng>, roots: number, size: number): string {
	const lines: string[] = [];
	let n = 0;
	for (let t = 0; t < roots; t++) {
		lines.push(`T${t}`);
		let depth = 0;
		for (let i = 0; i < size; i++) {
			depth = Math.max(1, Math.min(depth + r.int(3) - 1, 5));
			const side = depth === 1 && r.next() < 0.4 ? " <" : "";
			lines.push(`${"  ".repeat(depth)}N${n++}${side}`);
		}
	}
	return lines.join("\n");
}

type Step = { name: string; run: (data: CanvasData, id: string, other: string) => OpResult; delta: (data: CanvasData, id: string) => number | null };

const newId = sequentialIds("x");
const size = (data: CanvasData, id: string) => subtreeIds(buildForest(data), id).length;
const STEPS: Step[] = [
	{ name: "addChild", run: (d, id) => addChild(d, id, { newId }), delta: () => 1 },
	{ name: "addSibling", run: (d, id) => addSibling(d, id, { newId }), delta: () => 1 },
	{ name: "addSibling before", run: (d, id) => addSibling(d, id, { newId, before: true }), delta: () => 1 },
	{ name: "deleteSubtree", run: (d, id) => deleteSubtree(d, id), delta: (d, id) => -size(d, id) },
	{ name: "duplicateSubtree", run: (d, id) => duplicateSubtree(d, id, { newId }), delta: (d, id) => size(d, id) },
	{ name: "promote", run: (d, id) => promote(d, id), delta: () => 0 },
	{ name: "demote", run: (d, id) => demote(d, id), delta: () => 0 },
	{ name: "moveUp", run: (d, id) => moveUp(d, id), delta: () => 0 },
	{ name: "moveDown", run: (d, id) => moveDown(d, id), delta: () => 0 },
	{ name: "toggleCollapse", run: (d, id) => toggleCollapse(d, id), delta: () => 0 },
	{ name: "reparent", run: (d, id, other) => reparent(d, id, other, { newId }), delta: () => 0 },
	{ name: "reparent at 0", run: (d, id, other) => reparent(d, id, other, { newId, index: 0 }), delta: () => 0 },
	{ name: "reparent left", run: (d, id, other) => reparent(d, id, other, { newId, side: "left" }), delta: () => 0 },
];

describe("fuzz: random operation sequences keep every invariant", () => {
	for (const layout of ["balanced", "right", "left", "down"]) {
		for (const seed of [1, 2, 3, 4, 5]) {
			it(`${layout}, seed ${seed}`, () => {
				const r = rng(seed * 7919 + layout.length);
				const fresh = () => mindmap(randomOutline(r, 1 + r.int(3), 10 + r.int(20)), { layout });
				let data = fresh();
				expect(invariantViolations(data)).toEqual([]);
				const applied = new Set<string>();
				for (let step = 0; step < 300; step++) {
					// Deleting the last tree empties the canvas; start again on a new map.
					if (data.nodes.length === 0) data = fresh();
					const ids = data.nodes.map((n) => n.id);
					// Keep the map from shrinking away: favour adding when it gets small.
					const op = ids.length < 6 ? r.pick(STEPS.slice(0, 3)) : r.pick(STEPS);
					const id = r.pick(ids);
					const other = r.pick(ids);
					const before = deepFreeze(data);
					const expectedDelta = op.delta(before, id);
					const context = `${layout} seed ${seed} step ${step}: ${op.name}(${id}, ${other})`;

					const result = op.run(before, id, other);

					expect(invariantViolations(result.data), context).toEqual([]);
					expect(result.changed, context).toBe(!deepEqual(before, result.data));
					if (!result.changed) expect(result.data, context).toBe(before);
					if (result.focus !== null) expect(result.data.nodes.some((n) => n.id === result.focus), context).toBe(true);
					if (result.changed && expectedDelta !== null) {
						expect(result.data.nodes.length - before.nodes.length, context).toBe(expectedDelta);
					}
					expect(deepEqual(applyPatch(before, diffCanvas(before, result.data)), result.data), context).toBe(true);
					if (result.changed) applied.add(op.name);
					data = result.data;
				}
				// Every operation made at least one real change, so none was only tested as a no-op.
				expect([...applied].sort()).toEqual(STEPS.map((s) => s.name).sort());
			});
		}
	}
});
