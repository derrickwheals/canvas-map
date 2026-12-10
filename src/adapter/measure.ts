/**
 * Auto-fit for text nodes (proposal section 5, "Node sizing"): the smallest width up to a maximum
 * at which the rendered text wraps no more than it would at the maximum, and the height that shows
 * all of it. The approach is the one Obsidian's own double-click-to-fit uses, observed in 1.16:
 * collapse the rendered Markdown to 1px high and read its `scrollHeight` while trying widths.
 *
 * Widths are tried by setting the node element's inline size directly and restoring it straight
 * after, all within one task, so nothing is painted in between and the node itself isn't changed.
 * Layout reads use offset and scroll sizes, which ignore the canvas zoom.
 *
 * Obsidian pads the text above and below by an amount that grows with the node's height (observed
 * in 1.16: `min(--canvas-node-height * 0.1 - 3px, 16px)`). So the variable is set to the height
 * being tried, not left at the node's current one: the result then depends only on the text and its
 * style, and a tall node has room for its padding as well as its text.
 */

import { EMPTY_WIDTH } from "../core/estimate";
import { hasEmbed } from "../core/media";
import type { Size } from "../core/layout";
import { renderedText, type InternalCanvas, type InternalNode } from "./canvas-bridge";

export interface FitLimits {
	minWidth: number;
	maxWidth: number;
}

export function measureTextNode(node: InternalNode, limits: FitLimits): Size | null {
	const preview = renderedText(node);
	const el = node.nodeEl;
	if (!preview || !el) return null;
	const style = el.style;
	// The renderer pins the text's min-height to its last render, which would hide any rewrapping.
	const sizers = [...preview.querySelectorAll<HTMLElement>(".markdown-preview-sizer")];
	// Empty text renders no lines at all, which would measure as a node with no height. Measure
	// one blank line instead, in the renderer's own markup, so it is as high as a one-line node.
	const empty = (node.text ?? "").trim() === "";
	let placeholder: HTMLElement | null = null;
	if (empty && sizers[0]) {
		placeholder = sizers[0].createDiv({ cls: "el-p" });
		placeholder.createEl("p", { text: "\u00a0" });
	}
	const sizerMinHeights = sizers.map((s) => s.style.minHeight);
	const saved = {
		width: style.width,
		height: style.height,
		varWidth: style.getPropertyValue("--canvas-node-width"),
		varHeight: style.getPropertyValue("--canvas-node-height"),
		previewHeight: preview.style.height,
	};
	const setWidth = (w: number) => {
		style.width = `${w}px`;
		style.setProperty("--canvas-node-width", `${w}px`);
	};
	const setHeightVar = (h: number) => style.setProperty("--canvas-node-height", `${h}px`);
	try {
		// Border and padding around the text, top and bottom.
		const chrome = el.offsetHeight - preview.clientHeight;
		preview.style.height = "1px";
		for (const s of sizers) s.style.minHeight = "0px";
		setHeightVar(0);
		const fits = (target: number) => preview.scrollHeight <= target && preview.scrollWidth <= preview.clientWidth + 0.5;

		setWidth(limits.maxWidth);
		const target = preview.scrollHeight + 0.1;
		let lo = limits.minWidth;
		let hi = limits.maxWidth;
		setWidth(lo);
		if (fits(target)) {
			hi = lo;
		} else {
			while (hi - lo > 1) {
				const mid = Math.floor((lo + hi) / 2);
				setWidth(mid);
				if (fits(target)) hi = mid;
				else lo = mid;
			}
		}
		setWidth(hi);
		// +1, as Obsidian does, so rounding never leaves a scrollbar.
		let height = preview.scrollHeight + chrome + 1;
		// More height means more padding, which needs more height: it settles within a few rounds.
		for (let round = 0; round < 8; round++) {
			setHeightVar(height);
			const needed = preview.scrollHeight + chrome + 1;
			if (needed <= height) break;
			height = needed;
		}
		const width = empty ? Math.min(limits.maxWidth, Math.max(hi, EMPTY_WIDTH)) : hi;
		return { width, height: Math.ceil(height) };
	} finally {
		placeholder?.remove();
		style.width = saved.width;
		style.height = saved.height;
		if (saved.varWidth) style.setProperty("--canvas-node-width", saved.varWidth);
		else style.removeProperty("--canvas-node-width");
		if (saved.varHeight) style.setProperty("--canvas-node-height", saved.varHeight);
		else style.removeProperty("--canvas-node-height");
		preview.style.height = saved.previewHeight;
		sizers.forEach((s, i) => {
			s.style.minHeight = sizerMinHeights[i] ?? "";
		});
	}
}

/**
 * Measured sizes, remembered by text, style and limits so that unchanged nodes aren't measured again.
 * The text is what was rendered, so a node is never cached against text it isn't showing yet.
 */
export class Sizer {
	private cache = new Map<string, Size>();
	/** Nodes whose editing just ended: their rendered text is out of date until the next frame. */
	readonly stale = new WeakSet<InternalNode>();

	constructor(private readonly limits: () => FitLimits | null) {}

	clear(): void {
		this.cache.clear();
	}

	/** Measured sizes for the rendered text nodes among `ids`. Empty when auto-fit is off. */
	sizes(canvas: InternalCanvas, ids: Iterable<string>): Map<string, Size> {
		const out = new Map<string, Size>();
		const limits = this.limits();
		if (!limits) return out;
		for (const id of ids) {
			const node = canvas.nodes.get(id);
			if (!node || this.stale.has(node) || typeof node.text !== "string") continue;
			// Leave a node that embeds an image or PDF the size it has (see `hasEmbed`).
			if (hasEmbed(node.text)) continue;
			// The decorator's fingerprint of the styles that change the text's size (font, border).
			const metrics = node.nodeEl?.dataset.mmMetrics ?? "";
			const key = `${limits.minWidth}|${limits.maxWidth}|${metrics}|${node.text}`;
			let size = this.cache.get(key);
			if (!size) {
				const measured = measureTextNode(node, limits);
				if (!measured) continue;
				size = measured;
				if (this.cache.size > 5000) this.cache.clear();
				this.cache.set(key, size);
			}
			out.set(id, size);
		}
		return out;
	}
}
