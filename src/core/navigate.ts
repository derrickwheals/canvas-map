/**
 * Arrow-key navigation (proposal section 4.1).
 *
 * In a sideways layout, the arrow pointing towards the root goes to the parent, the arrow pointing
 * away goes to a child, and up/down go to the previous/next sibling on the same side. Which arrow
 * points away depends on the branch's side: Right on the right, Left on the left. On a root in
 * balanced layout, Left and Right go to the children on that side. In `down` layout, Up is the
 * parent, Down a child, and Left/Right the siblings.
 *
 * Going away from the root picks the child last visited under that parent (on that side), or the
 * first one. Children of a collapsed node aren't reachable.
 */

import { sameSideSiblings, type Forest, type TreeNode } from "./model";
import type { BranchSide } from "./types";

export type Direction = "up" | "down" | "left" | "right";

/** Last-visited child per parent and side. Owned by the caller, updated by `rememberVisit`. */
export type NavMemory = Map<string, string>;

function memoryKey(parent: string, side: BranchSide | null): string {
	return `${parent}|${side ?? ""}`;
}

/** Record that `id` was selected, so going back down from its parent returns to it. */
export function rememberVisit(memory: NavMemory, forest: Forest, id: string): void {
	const tree = forest.nodes.get(id);
	if (!tree || tree.parent === null) return;
	memory.set(memoryKey(tree.parent, tree.side), id);
}

type Move = "parent" | "child" | "previous" | "next";

function moveFor(forest: Forest, tree: TreeNode, direction: Direction): { move: Move; side: BranchSide | null } | null {
	if (forest.layout === "down") {
		const move = ({ up: "parent", down: "child", left: "previous", right: "next" } as const)[direction];
		return { move, side: null };
	}
	if (tree.parent === null) {
		// A root: left and right reach the children on that side.
		if (direction === "left" || direction === "right") {
			const side = forest.layout === "balanced" ? direction : null;
			if (forest.layout === "right" && direction === "left") return null;
			if (forest.layout === "left" && direction === "right") return null;
			return { move: "child", side };
		}
		return null;
	}
	if (direction === "up") return { move: "previous", side: tree.side };
	if (direction === "down") return { move: "next", side: tree.side };
	const away: Direction = tree.side === "left" ? "left" : "right";
	return { move: direction === away ? "child" : "parent", side: tree.side };
}

/** The node an arrow key moves the selection to, or null if there is nowhere to go. */
export function navigate(forest: Forest, id: string, direction: Direction, memory?: NavMemory): string | null {
	const tree = forest.nodes.get(id);
	if (!tree) return null;
	const step = moveFor(forest, tree, direction);
	if (!step) return null;

	switch (step.move) {
		case "parent":
			return tree.parent;
		case "previous":
		case "next": {
			if (tree.parent === null) return null;
			const siblings = sameSideSiblings(forest, id);
			const i = siblings.indexOf(id) + (step.move === "next" ? 1 : -1);
			return siblings[i] ?? null;
		}
		case "child": {
			if (tree.collapsed) return null;
			// Under a root in balanced layout, only the children on the chosen side.
			const filterSide = tree.parent === null && forest.layout === "balanced";
			const children = tree.children.filter((c) => !filterSide || forest.nodes.get(c)?.side === step.side);
			if (children.length === 0) return null;
			const remembered = memory?.get(memoryKey(id, filterSide ? step.side : (forest.nodes.get(children[0] as string)?.side ?? null)));
			return remembered !== undefined && children.includes(remembered) ? remembered : (children[0] as string);
		}
	}
}
