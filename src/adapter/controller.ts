/**
 * Runs one action against a live canvas: the loop from proposal section 3. Read the data, run the
 * pure action, diff, apply the patch as one undo step, then select (and maybe edit) the result.
 */

import { canActOn, runAction } from "../core/actions";
import { diffCanvas, isEmptyPatch } from "../core/diff";
import type { ActionId } from "../core/keymap";
import type { Spacing } from "../core/layout";
import { buildForest, subtreeIds } from "../core/model";
import { rememberVisit, type NavMemory } from "../core/navigate";
import {
	applyPatch,
	focusNode,
	readData,
	selectedNode,
	settleHistory,
	stopEditing,
	type InternalCanvas,
	type InternalNode,
} from "./canvas-bridge";
import type { StyleOptions } from "../core/style";
import type { Sizer } from "./measure";

export interface ControllerOptions {
	sizer: Sizer;
	spacing: () => Partial<Spacing>;
	style: () => StyleOptions;
}

export class Controller {
	constructor(private readonly options: ControllerOptions) {}

	/** Last-visited children, per canvas. Weak, so closed canvases are forgotten. */
	private memories = new WeakMap<InternalCanvas, NavMemory>();

	private memoryFor(canvas: InternalCanvas): NavMemory {
		let memory = this.memories.get(canvas);
		if (!memory) {
			memory = new Map();
			this.memories.set(canvas, memory);
		}
		return memory;
	}

	/** Can actions apply to this node? Only to nodes in a tree: not to groups. */
	canAct(canvas: InternalCanvas, node: InternalNode): boolean {
		return canActOn(readData(canvas), node.id);
	}

	/** The selected node, if actions can apply to it. */
	target(canvas: InternalCanvas): InternalNode | null {
		const node = selectedNode(canvas);
		return node && this.canAct(canvas, node) ? node : null;
	}

	/**
	 * Run an action on the node. Returns false if the action didn't apply, in which case nothing
	 * changed. Text being edited is committed first, as its own undo step.
	 */
	perform(canvas: InternalCanvas, node: InternalNode, action: ActionId): boolean {
		const wasEditing = !!node.isEditing;
		stopEditing(node);
		const data = readData(canvas);
		const memory = this.memoryFor(canvas);
		// Selection may have come from a click: remember it, so the way back down leads here.
		rememberVisit(memory, buildForest(data), node.id);

		const forest = buildForest(data);
		const root = forest.nodes.get(node.id)?.root;
		const sizes = root === undefined ? undefined : this.options.sizer.sizes(canvas, subtreeIds(forest, root));
		const outcome = runAction(action, data, node.id, { memory, sizes, spacing: this.options.spacing(), style: this.options.style() });
		if (!outcome) return false;
		// Record committed text (or any other pending change) as its own undo step first.
		// This changes only the history, not the data, so `data` is still current.
		if (wasEditing || outcome.changed) settleHistory(canvas);
		if (outcome.changed) {
			const patch = diffCanvas(data, outcome.data);
			if (!isEmptyPatch(patch)) applyPatch(canvas, patch);
		}
		if (outcome.focus !== null) {
			if (focusNode(canvas, outcome.focus, outcome.edit)) rememberVisit(memory, buildForest(outcome.data), outcome.focus);
		} else if (!canvas.nodes.has(node.id)) {
			canvas.deselectAll();
		}
		return true;
	}
}
