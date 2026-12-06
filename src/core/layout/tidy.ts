/**
 * A tidy tree for nodes of different sizes, without layers (proposal section 5).
 *
 * Works in abstract axes so one routine serves every direction: `main` is the axis the tree grows
 * along (x in a sideways layout, y in `down`), and `cross` is the axis siblings are stacked on.
 * A child starts `levelGap` after the end of its own parent, not after the longest node of its
 * level, so short parents keep their children close (as in MindNode).
 *
 * Each subtree is summarised by its contour: for every stretch of the main axis it covers, the
 * lowest and highest cross coordinate used there. Siblings are placed one after another, each as
 * close to the ones before as their contours allow, and the parent is centred on its first and
 * last child. The contour includes the parent's "fan", the gap its edges cross on the way to the
 * children, so a neighbouring subtree can't be tucked in among those edges.
 *
 * Positions are relative to the root: main 0 is the start of the root, cross 0 is its centre.
 */

export interface TidyNode {
	id: string;
	/** Size along the cross axis. */
	breadth: number;
	/** Size along the main axis. */
	length: number;
	children: TidyNode[];
}

export interface TidyPlacement {
	/** Where the node starts on the main axis. */
	main: number;
	/** Where the node's centre is on the cross axis. */
	cross: number;
}

export interface TidySpacing {
	/** Main-axis gap between a parent and its children. */
	levelGap: number;
	/** Minimum cross-axis gap between neighbouring subtrees. */
	siblingGap: number;
}

/** One stretch of a contour: from `start` to `end` on the main axis, at cross coordinate `value`. */
interface Segment {
	start: number;
	end: number;
	value: number;
}

/**
 * A subtree's outline, relative to its root's cross centre. Both lists cover the same single
 * stretch of the main axis without gaps, sorted by `start`.
 */
interface Contour {
	lo: Segment[];
	hi: Segment[];
}


function shifted(segments: Segment[], by: number): Segment[] {
	return by === 0 ? segments : segments.map((s) => ({ start: s.start, end: s.end, value: s.value + by }));
}

/**
 * The smallest shift for `lower` so that, wherever the two overlap on the main axis, it sits at
 * least `gap` beyond `upper`. Returns -Infinity when they don't overlap at all.
 */
function separation(upper: Segment[], lower: Segment[], gap: number): number {
	let best = Number.NEGATIVE_INFINITY;
	let i = 0;
	let j = 0;
	while (i < upper.length && j < lower.length) {
		const a = upper[i] as Segment;
		const b = lower[j] as Segment;
		if (a.start < b.end && b.start < a.end) best = Math.max(best, a.value - b.value + gap);
		if (a.end <= b.end) i++;
		else j++;
	}
	return best;
}

/** `primary` where it is defined, then whatever of `rest` reaches beyond it. Both start at the same point. */
function extend(primary: Segment[], rest: Segment[]): Segment[] {
	const end = primary.at(-1)?.end ?? Number.NEGATIVE_INFINITY;
	const out = [...primary];
	for (const s of rest) {
		if (s.end <= end) continue;
		out.push(s.start < end ? { start: end, end: s.end, value: s.value } : s);
	}
	return out;
}

/**
 * Lay out a subtree that starts at `main`, recording each parent's child offsets (cross offset of
 * each child's centre from the parent's centre) in `offsets`. Returns the subtree's contour.
 */
function laySubtree(node: TidyNode, main: number, spacing: TidySpacing, offsets: Map<string, number[]>): Contour {
	const half = node.breadth / 2;
	const ownEnd = main + node.length;
	const own = { lo: [{ start: main, end: ownEnd, value: -half }], hi: [{ start: main, end: ownEnd, value: half }] };
	if (node.children.length === 0) return own;

	const childMain = ownEnd + spacing.levelGap;
	const laid = node.children.map((child) => laySubtree(child, childMain, spacing, offsets));

	// Stack the children, each as close to the ones before as the contours allow.
	const placed: number[] = [0];
	const first = laid[0] as Contour;
	let lo = first.lo;
	let hi = first.hi;
	for (let k = 1; k < laid.length; k++) {
		const next = laid[k] as Contour;
		const offset = Math.max(separation(hi, next.lo, spacing.siblingGap), placed[k - 1] as number);
		placed.push(offset);
		// The new child is beyond everything so far, wherever they overlap.
		lo = extend(lo, shifted(next.lo, offset));
		hi = extend(shifted(next.hi, offset), hi);
	}

	// Centre the parent on its first and last child.
	const centre = ((placed[0] as number) + (placed.at(-1) as number)) / 2;
	const relative = placed.map((o) => o - centre);
	offsets.set(node.id, relative);
	lo = shifted(lo, -centre);
	hi = shifted(hi, -centre);

	// The fan: the stretch between parent and children that the edges cross.
	const fanLo = Math.min(-half, relative[0] as number);
	const fanHi = Math.max(half, relative.at(-1) as number);
	const fan = spacing.levelGap > 0 ? [{ start: ownEnd, end: childMain }] : [];
	return {
		lo: [...own.lo, ...fan.map((f) => ({ ...f, value: fanLo })), ...lo],
		hi: [...own.hi, ...fan.map((f) => ({ ...f, value: fanHi })), ...hi],
	};
}

/** Lay out a tree. Returns a placement for every node in it, keyed by id. */
export function tidyLayout(root: TidyNode, spacing: TidySpacing): Map<string, TidyPlacement> {
	const offsets = new Map<string, number[]>();
	laySubtree(root, 0, spacing, offsets);
	const out = new Map<string, TidyPlacement>();
	const place = (node: TidyNode, main: number, cross: number) => {
		out.set(node.id, { main, cross });
		const childMain = main + node.length + spacing.levelGap;
		const own = offsets.get(node.id) ?? [];
		node.children.forEach((child, k) => place(child, childMain, cross + (own[k] as number)));
	};
	place(root, 0, 0);
	return out;
}
