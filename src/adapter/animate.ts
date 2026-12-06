/**
 * Animate layout changes (proposal section 5: "transitions are animated with CSS transform").
 *
 * FLIP: the canvas is updated straight to the new positions, so the file, undo history and hit
 * testing never see an in-between state. Once the canvas has drawn them, each node that moved is
 * drawn back at its old place with an additive transform that eases to nothing. Being additive,
 * it doesn't care how Obsidian positions the node, and when it ends the node is exactly where
 * Obsidian put it. Edges are drawn at the new positions straight away, so the edges of moving
 * nodes fade in instead of trailing behind them.
 */

import type { InternalCanvas } from "./canvas-bridge";

export const animation = {
	/** Turned off by the plugin setting. Reduced motion turns it off too. */
	enabled: true,
	duration: 220,
	easing: "cubic-bezier(0.2, 0, 0, 1)",
	/** Past this many moving nodes, jump instead: animating thousands of elements stutters. */
	maxNodes: 400,
};

export type Positions = Map<string, { x: number; y: number }>;

/** Where these nodes are now, to animate from once they have moved. Empty when animation is off. */
export function positionsBefore(canvas: InternalCanvas, ids: Iterable<string>): Positions {
	const before: Positions = new Map();
	if (!animationAllowed(canvas)) return before;
	for (const id of ids) {
		const node = canvas.nodes.get(id);
		if (node) before.set(id, { x: node.x, y: node.y });
	}
	return before;
}

/**
 * Animate the nodes in `before` that have moved, from their old positions. Call it right after
 * the change: it waits for the frame in which the canvas draws the new positions.
 */
export function animateMoves(canvas: InternalCanvas, before: Positions): void {
	if (before.size === 0) return;
	const moved: { el: HTMLElement; dx: number; dy: number; id: string }[] = [];
	for (const [id, old] of before) {
		const node = canvas.nodes.get(id);
		const el = node?.nodeEl;
		if (!node || !el) continue;
		const dx = old.x - node.x;
		const dy = old.y - node.y;
		if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
		moved.push({ el, dx, dy, id });
	}
	if (moved.length === 0 || moved.length > animation.maxNodes) return;
	const options: KeyframeAnimationOptions = { duration: animation.duration, easing: animation.easing };
	const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
	// The canvas draws in an animation frame that the change has already requested, so a frame
	// requested now runs after it, before anything is painted.
	win.requestAnimationFrame(() => {
		for (const { el, dx, dy } of moved) {
			if (typeof el.animate !== "function") continue;
			el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], {
				...options,
				composite: "add",
			});
		}
		const ids = new Set(moved.map((m) => m.id));
		for (const edge of canvas.getData().edges) {
			if (!ids.has(edge.fromNode) && !ids.has(edge.toNode)) continue;
			const live = canvas.edges.get(edge.id);
			for (const el of [live?.lineGroupEl, live?.lineEndGroupEl]) {
				el?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], options);
			}
		}
	});
}

function animationAllowed(canvas: InternalCanvas): boolean {
	if (!animation.enabled) return false;
	const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
	return !win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
