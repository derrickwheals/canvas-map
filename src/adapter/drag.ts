/**
 * Mouse and drag in a mind map (proposal 4.3). Follows Obsidian's own drags through `onDrag`:
 *
 * - Dragging one tree node highlights the drop target under the pointer (`data-mm-drop` on its
 *   element: child, before or after). On release the host reparents, reorders or pins it.
 * - Drawing an edge between two existing nodes hands the new edge to the host, with whether Alt
 *   was held at the end, to become a relation or a tree edge.
 *
 * Obsidian has already moved the node (or added the edge) and saved when `end` runs, but its undo
 * step is still waiting to be recorded, so the host amends it and the whole drag is one undo step.
 * A drag with the duplicate modifier held (Alt on macOS, Ctrl elsewhere) copies nodes: left alone.
 */

import { dropTarget, type DropTarget } from "../core/drop";
import type { Point } from "../core/layout";
import { buildForest } from "../core/model";
import { isMindmapCanvas, readData, selectedNode, type DragHooks, type InternalCanvas } from "./canvas-bridge";

export interface DragHost {
	isMac: boolean;
	/** A node was dropped. `from` is where it was before the drag. */
	drop(canvas: InternalCanvas, nodeId: string, target: DropTarget | null, from: Point): void;
	/** An edge was drawn between two existing nodes. */
	drawnEdge(canvas: InternalCanvas, edgeId: string, alt: boolean): void;
}

export class DragHandler {
	constructor(private readonly host: DragHost) {}

	readonly start = (canvas: InternalCanvas, down: PointerEvent): DragHooks | null => {
		if (canvas.readonly || !isMindmapCanvas(canvas)) return null;
		const el = down.target instanceof Element ? down.target : null;
		if (el?.closest(".canvas-node-connection-point")) return this.connecting(canvas);
		const node = selectedNode(canvas);
		// A selection drag (and a resize) marks the node as dragging before it starts; a pan doesn't.
		if (!node || !node.nodeEl?.classList.contains("is-dragging")) return null;
		return this.dragging(canvas, node.id);
	};

	private duplicating(event: PointerEvent): boolean {
		return this.host.isMac ? event.altKey : event.ctrlKey;
	}

	private dragging(canvas: InternalCanvas, id: string): DragHooks | null {
		const data = readData(canvas);
		const forest = buildForest(data);
		if (!forest.nodes.has(id)) return null;
		const live = canvas.nodes.get(id)!;
		const from = { x: live.x, y: live.y };
		const size = { width: live.width, height: live.height };
		let highlighted: HTMLElement | null = null;
		const highlight = (target: DropTarget | null) => {
			const el = target ? canvas.nodes.get(target.node)?.nodeEl ?? null : null;
			if (highlighted && highlighted !== el) {
				delete highlighted.dataset.mmDrop;
				delete highlighted.dataset.mmAxis;
			}
			highlighted = el;
			if (!el || !target) return;
			if (el.dataset.mmDrop !== target.zone) el.dataset.mmDrop = target.zone;
			const axis = forest.nodes.get(target.node)?.layout === "down" ? "x" : "y";
			if (el.dataset.mmAxis !== axis) el.dataset.mmAxis = axis;
		};
		// Other nodes don't move during the drag, so the data from its start is enough to hit-test.
		const targetAt = (event: PointerEvent) => (this.duplicating(event) ? null : dropTarget(data, id, canvas.posFromEvt(event), forest));
		return {
			move: (event) => highlight(targetAt(event)),
			end: (event) => {
				highlight(null);
				if (this.duplicating(event)) return;
				const node = canvas.nodes.get(id);
				// Resizing marks the node as dragging too; a resize changes the size, a move doesn't.
				if (!node || node.width !== size.width || node.height !== size.height) return;
				if (node.x === from.x && node.y === from.y) return;
				this.host.drop(canvas, id, targetAt(event), from);
			},
			cleanup: () => highlight(null),
		};
	}

	private connecting(canvas: InternalCanvas): DragHooks {
		// Obsidian adds the edge being drawn before the drag starts, ending at a temporary node that
		// isn't in the canvas. Note it (and every other edge), then look for it once it lands on a node.
		const nodes = new Set(canvas.nodes.keys());
		const start = readData(canvas).edges;
		const before = new Set(start.filter((e) => nodes.has(e.fromNode) && nodes.has(e.toNode)).map((e) => e.id));
		return {
			end: (event) => {
				// Dropped on a node: the edge is saved now. Dropped in empty space, Obsidian offers to make
				// a new card, which ends up a child of the source by inference; nothing to do here.
				const drawn = readData(canvas).edges.find((e) => !before.has(e.id) && nodes.has(e.fromNode) && nodes.has(e.toNode));
				if (drawn) this.host.drawnEdge(canvas, drawn.id, event.altKey);
			},
		};
	}
}
