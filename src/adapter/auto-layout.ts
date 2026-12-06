/**
 * Re-fit and re-lay out a tree when its text is first on screen to be measured, or has changed:
 *
 * - After a text node stops being edited (proposal section 5: "size changes after editing trigger a
 *   re-layout"), however the editing ended: a mind-map key, Esc, or a click elsewhere. The rendered
 *   text catches up one animation frame after editing ends, so the refit waits for it. It joins the
 *   latest undo step rather than adding one (see `amendLatestStep`), so a single undo still
 *   reverses the whole edit or action.
 * - When a canvas is loaded holding nodes sized without Obsidian (`mindmap.estimated`, written by
 *   the command-line tool). They are measured and their trees laid out once, as an undo step of its
 *   own, so it can be undone on its own.
 */

import { diffCanvas, isEmptyPatch } from "../core/diff";
import { deepEqual } from "../core/equal";
import { estimatedIds } from "../core/estimate";
import { layoutCanvas, type Spacing } from "../core/layout";
import { buildForest, subtreeIds } from "../core/model";
import {
	amendLatestStep,
	applyPatch,
	isCanvasShown,
	isMindmapCanvas,
	readData,
	settleHistory,
	withRendered,
	type InternalCanvas,
	type InternalNode,
} from "./canvas-bridge";
import type { Sizer } from "./measure";

export interface AutoLayoutOptions {
	sizer: Sizer;
	spacing: () => Partial<Spacing>;
	/** Tag the canvas's elements with their styles, which decide how big text renders. */
	decorate: (canvas: InternalCanvas) => void;
	/** Every open canvas. */
	canvases: () => InternalCanvas[];
}

export class AutoLayout {
	private pending = new Map<InternalCanvas, Set<string>>();
	private scheduled = false;
	/** Canvases loaded and not yet checked for estimated sizes. */
	private unchecked = new Set<InternalCanvas>();
	private measuring = new Set<InternalCanvas>();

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

	/**
	 * A canvas has taken in its file. A load that matches another view of the same file, already
	 * dealt with, is Obsidian passing its own save on: leave it, so that an undo there stays undone.
	 */
	loaded(canvas: InternalCanvas): void {
		const path = canvas.view.file?.path;
		const nodes = readData(canvas).nodes;
		const echo = this.options
			.canvases()
			.some((other) => other !== canvas && other.view.file?.path === path && !this.unchecked.has(other) && deepEqual(readData(other).nodes, nodes));
		if (echo) {
			this.unchecked.delete(canvas);
			return;
		}
		this.unchecked.add(canvas);
		this.checkSoon(canvas);
	}

	/** Try again the loaded canvases that couldn't be measured yet (in a background tab, say). */
	retry(): void {
		const open = new Set(this.options.canvases());
		for (const canvas of this.unchecked) {
			if (open.has(canvas)) this.checkSoon(canvas);
			else this.unchecked.delete(canvas);
		}
	}

	private checkSoon(canvas: InternalCanvas): void {
		const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
		// After the canvas has drawn what it loaded.
		win.requestAnimationFrame(() =>
			win.requestAnimationFrame(() => {
				this.fitEstimated(canvas).catch((e) => console.error("canvas-map: fitting estimated nodes", e));
			}),
		);
	}

	/** Measure a loaded canvas's estimated nodes, and lay their trees out again. */
	private async fitEstimated(canvas: InternalCanvas): Promise<void> {
		if (!this.unchecked.has(canvas) || this.measuring.has(canvas)) return;
		const estimated = isMindmapCanvas(canvas) && !canvas.readonly ? estimatedIds(readData(canvas)) : [];
		if (estimated.length === 0) {
			this.unchecked.delete(canvas);
			return;
		}
		// Wait until it can be measured, and don't move things about while someone is typing.
		const typing = () => [...canvas.nodes.values()].some((n) => n.isEditing);
		if (!isCanvasShown(canvas) || typing()) return;
		this.unchecked.delete(canvas);
		this.measuring.add(canvas);
		try {
			this.options.decorate(canvas);
			const sizes = await withRendered(canvas, estimated, (rendered) => this.options.sizer.sizes(canvas, rendered));
			// Loaded again meanwhile: that load gets its own turn.
			if (this.unchecked.has(canvas)) return;
			if (typing()) {
				this.unchecked.add(canvas);
				return;
			}
			if (sizes.size === 0) return;
			settleHistory(canvas);
			const data = readData(canvas);
			const forest = buildForest(data);
			const roots = new Set([...sizes.keys()].map((id) => forest.nodes.get(id)?.root).filter((r): r is string => r !== undefined));
			const result = layoutCanvas(data, { roots, sizes, spacing: this.options.spacing() });
			const patch = diffCanvas(data, result.data);
			if (!isEmptyPatch(patch)) applyPatch(canvas, patch);
		} finally {
			this.measuring.delete(canvas);
			if (this.unchecked.has(canvas) && !typing()) this.checkSoon(canvas);
		}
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
				console.error("canvas-map: refit after editing", e);
			}
		}
		this.retry();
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
