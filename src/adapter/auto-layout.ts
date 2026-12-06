/**
 * Re-fit and re-lay out a tree after one of its text nodes stops being edited (proposal section 5:
 * "size changes after editing trigger a re-layout"), however the editing ended: a mind-map key, Esc,
 * or a click elsewhere.
 *
 * The rendered text catches up one animation frame after editing ends, so the refit waits for it.
 * It joins the latest undo step rather than adding one (see `amendLatestStep`), so a single undo
 * still reverses the whole edit or action.
 */

import { diffCanvas, isEmptyPatch } from "../core/diff";
import { layoutCanvas, type Spacing } from "../core/layout";
import { buildForest, subtreeIds } from "../core/model";
import { amendLatestStep, isMindmapCanvas, readData, type InternalCanvas, type InternalNode } from "./canvas-bridge";
import type { Sizer } from "./measure";

export interface AutoLayoutOptions {
	sizer: Sizer;
	spacing: () => Partial<Spacing>;
}

export class AutoLayout {
	private pending = new Map<InternalCanvas, Set<string>>();
	private scheduled = false;

	constructor(private readonly options: AutoLayoutOptions) {}

	/** Called whenever any canvas node stops being edited. */
	readonly onEditingEnd = (node: InternalNode): void => {
		const canvas = node.canvas;
		if (!canvas || canvas.readonly || !isMindmapCanvas(canvas) || typeof node.text !== "string") return;
		this.options.sizer.stale.add(node);
		const ids = this.pending.get(canvas) ?? new Set<string>();
		ids.add(node.id);
		this.pending.set(canvas, ids);
		if (this.scheduled) return;
		this.scheduled = true;
		const win = node.nodeEl?.ownerDocument.defaultView ?? window;
		// Two frames: the first renders the committed text, the second sees it laid out.
		win.requestAnimationFrame(() => win.requestAnimationFrame(() => this.flush()));
	};

	/**
	 * Re-fit the trees holding these nodes once they have rendered, joining the latest undo step:
	 * for nodes an action created with text in them (a pasted outline), which weren't on screen to
	 * be measured when the action ran.
	 */
	refitSoon(canvas: InternalCanvas, ids: Iterable<string>): void {
		const pending = this.pending.get(canvas) ?? new Set<string>();
		for (const id of ids) pending.add(id);
		this.pending.set(canvas, pending);
		if (this.scheduled) return;
		this.scheduled = true;
		const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
		win.requestAnimationFrame(() => win.requestAnimationFrame(() => this.flush()));
	}

	private flush(): void {
		this.scheduled = false;
		const pending = this.pending;
		this.pending = new Map();
		for (const [canvas, ids] of pending) {
			for (const id of ids) {
				const node = canvas.nodes.get(id);
				if (node) this.options.sizer.stale.delete(node);
			}
			try {
				this.refit(canvas, ids);
			} catch (e) {
				console.error("canvas-mindmap: refit after editing", e);
			}
		}
	}

	private refit(canvas: InternalCanvas, ids: Set<string>): void {
		if (!isMindmapCanvas(canvas) || canvas.readonly) return;
		const data = readData(canvas);
		const forest = buildForest(data);
		const roots = new Set<string>();
		for (const id of ids) {
			const root = forest.nodes.get(id)?.root;
			if (root !== undefined) roots.add(root);
		}
		if (roots.size === 0) return;
		const treeIds = [...roots].flatMap((r) => subtreeIds(forest, r));
		const sizes = this.options.sizer.sizes(canvas, treeIds);
		const result = layoutCanvas(data, { roots, sizes, spacing: this.options.spacing() });
		if (!result.changed) return;
		const patch = diffCanvas(data, result.data);
		if (!isEmptyPatch(patch)) amendLatestStep(canvas, patch);
	}
}
