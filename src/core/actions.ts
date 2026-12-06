/**
 * What each key action does to the canvas (proposal section 4): the pure half of the adapter's
 * "read, operate, diff, apply, focus" loop. Given the current data and the selected node, it
 * returns the new data, the node to select and whether to start editing it.
 *
 * Structural actions normalize the canvas first (proposal 2.2: tree flags, orders and sides that
 * were only inferred get written down), so the first edit to a hand-drawn map also writes those
 * marks, in the same undo step. Navigation never changes the data.
 */

import type { ActionId } from "./keymap";
import { buildForest } from "./model";
import { navigate, type Direction, type NavMemory } from "./navigate";
import {
	addChild,
	addSibling,
	deleteSubtree,
	demote,
	duplicateSubtree,
	moveDown,
	moveUp,
	normalize,
	promote,
	toggleCollapse,
	type OpOptions,
	type OpResult,
} from "./ops";
import type { CanvasData } from "./types";

export interface ActionOutcome {
	/** The new data; the input object itself when nothing changed. */
	data: CanvasData;
	changed: boolean;
	/** The node to select afterwards, or null to leave the selection alone. */
	focus: string | null;
	/** Start editing the focused node's text. */
	edit: boolean;
}

export interface ActionContext extends OpOptions {
	memory?: NavMemory;
}

const NAVIGATION: Partial<Record<ActionId, Direction>> = {
	navigateUp: "up",
	navigateDown: "down",
	navigateLeft: "left",
	navigateRight: "right",
};

type Structural = (data: CanvasData, id: string, options: OpOptions) => OpResult;

const STRUCTURAL: Partial<Record<ActionId, { op: Structural; edit: boolean }>> = {
	addChild: { op: (d, id, o) => addChild(d, id, o), edit: true },
	commitAddChild: { op: (d, id, o) => addChild(d, id, o), edit: true },
	addSibling: { op: (d, id, o) => addSibling(d, id, o), edit: true },
	commitAddSibling: { op: (d, id, o) => addSibling(d, id, o), edit: true },
	addSiblingBefore: { op: (d, id, o) => addSibling(d, id, { ...o, before: true }), edit: true },
	promote: { op: promote, edit: false },
	demote: { op: demote, edit: false },
	moveUp: { op: moveUp, edit: false },
	moveDown: { op: moveDown, edit: false },
	toggleCollapse: { op: toggleCollapse, edit: false },
	deleteSubtree: { op: deleteSubtree, edit: false },
	duplicate: { op: duplicateSubtree, edit: false },
};

/** Is this node part of the mind map, so actions can apply to it? Groups are not. */
export function canActOn(data: CanvasData, nodeId: string): boolean {
	return buildForest(data).nodes.has(nodeId);
}

/**
 * Run an action on the selected node. Returns null when the action doesn't apply here (the node
 * isn't part of a tree), so the adapter can let the key through to Obsidian.
 */
export function runAction(action: ActionId, data: CanvasData, nodeId: string, context: ActionContext = {}): ActionOutcome | null {
	const unchanged = (focus: string | null, edit = false): ActionOutcome => ({ data, changed: false, focus, edit });

	if (action === "edit") return canActOn(data, nodeId) ? unchanged(nodeId, true) : null;
	if (action === "commitExit") return unchanged(nodeId);

	const direction = NAVIGATION[action];
	if (direction) {
		const forest = buildForest(data);
		if (!forest.nodes.has(nodeId)) return null;
		// Nowhere to go: keep the selection, but still swallow the key so the canvas doesn't pan.
		return unchanged(navigate(forest, nodeId, direction, context.memory) ?? nodeId);
	}

	const entry = STRUCTURAL[action];
	if (!entry) return null;
	const normalized = normalize(data, context).data;
	if (!buildForest(normalized).nodes.has(nodeId)) return null;
	const result = entry.op(normalized, nodeId, context);
	if (!result.changed) {
		// The op didn't apply (promoting a first-level node, say). Writing only the
		// normalization would be a surprising undo step, so leave the canvas alone.
		return unchanged(result.focus ?? nodeId);
	}
	return { data: result.data, changed: true, focus: result.focus, edit: entry.edit };
}
