/**
 * The minimal change between two canvas states, for the bridge to apply as one undo step.
 *
 * The bridge applies `added` and `updated` together with `canvas.importData({ nodes, edges },
 * false)`, which upserts by id, and `removed` with `canvas.removeNode` / `canvas.removeEdge`
 * (see docs/spike-findings.md). Updated entries carry the whole new object, not a field delta,
 * because that is what `importData` takes.
 */

import { deepEqual } from "./equal";
import type { CanvasData, CanvasEdge, CanvasMindmap, CanvasNode } from "./types";

export interface EntityPatch<T> {
	added: T[];
	updated: T[];
	removed: string[];
}

export interface CanvasPatch {
	nodes: EntityPatch<CanvasNode>;
	edges: EntityPatch<CanvasEdge>;
	/** Present only when the top-level `mindmap` key changed; `value` undefined means removed. */
	mindmap?: { value: CanvasMindmap | undefined };
}

function diffEntities<T extends { id: string }>(before: T[], after: T[]): EntityPatch<T> {
	const old = new Map<string, T>();
	for (const item of before) if (!old.has(item.id)) old.set(item.id, item);
	const seen = new Set<string>();
	const patch: EntityPatch<T> = { added: [], updated: [], removed: [] };
	for (const item of after) {
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		const previous = old.get(item.id);
		if (previous === undefined) patch.added.push(item);
		else if (!deepEqual(previous, item)) patch.updated.push(item);
	}
	for (const id of old.keys()) if (!seen.has(id)) patch.removed.push(id);
	return patch;
}

export function diffCanvas(before: CanvasData, after: CanvasData): CanvasPatch {
	const patch: CanvasPatch = {
		nodes: diffEntities(before.nodes, after.nodes),
		edges: diffEntities(before.edges, after.edges),
	};
	if (!deepEqual(before.mindmap, after.mindmap)) patch.mindmap = { value: after.mindmap };
	return patch;
}

export function isEmptyPatch(patch: CanvasPatch): boolean {
	const empty = (p: EntityPatch<unknown>) => p.added.length === 0 && p.updated.length === 0 && p.removed.length === 0;
	return empty(patch.nodes) && empty(patch.edges) && patch.mindmap === undefined;
}

function applyEntities<T extends { id: string }>(items: T[], patch: EntityPatch<T>): T[] {
	const removed = new Set(patch.removed);
	const updated = new Map(patch.updated.map((item) => [item.id, item] as const));
	const kept = items.filter((item) => !removed.has(item.id)).map((item) => structuredClone(updated.get(item.id) ?? item));
	return [...kept, ...patch.added.map((item) => structuredClone(item))];
}

/**
 * Apply a patch the way the bridge will: removals, in-place updates, additions appended.
 * Used to check that `applyPatch(a, diffCanvas(a, b))` reproduces `b`.
 */
export function applyPatch(data: CanvasData, patch: CanvasPatch): CanvasData {
	const out: CanvasData = {
		...structuredClone(data),
		nodes: applyEntities(data.nodes, patch.nodes),
		edges: applyEntities(data.edges, patch.edges),
	};
	if (patch.mindmap) {
		if (patch.mindmap.value === undefined) delete out.mindmap;
		else out.mindmap = structuredClone(patch.mindmap.value);
	}
	return out;
}
