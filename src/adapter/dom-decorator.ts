/**
 * The rich styling layer (proposal section 6.1): tags each mind-map node and edge element with
 * `data-mm-*` attributes and sets the CSS custom properties resolved for it. `styles.css` turns
 * those into the visible look, and a CSS snippet can target the same attributes.
 *
 * Decorating is cheap and idempotent: every node and edge of a canvas is re-tagged from its data
 * on each change, batched into one animation frame. Elements of an ordinary canvas are cleared.
 */

import { buildForest } from "../core/model";
import { resolveStyles, type NodeStyleInfo, type StyleOptions } from "../core/style";
import type { ResolvedStyle } from "../core/style/types";
import type { CanvasData } from "../core/types";
import { isMindmapCanvas, readData, type InternalCanvas, type InternalEdge } from "./canvas-bridge";

const NODE_VARS: [keyof ResolvedStyle, string, (v: never) => string][] = [
	["fill", "--mm-fill", String],
	["color", "--mm-stroke", String],
	["textColor", "--mm-text", String],
	["fontSize", "--mm-font-size", (v: number) => `${v}px`],
	["fontWeight", "--mm-font-weight", String],
	["borderWidth", "--mm-border-width", (v: number) => `${v}px`],
	["branchColor", "--mm-branch", String],
];
const EDGE_VARS: [keyof ResolvedStyle, string, (v: never) => string][] = [
	["edgeColor", "--mm-edge-color", String],
	["edgeWidth", "--mm-edge-width", (v: number) => `${v}px`],
];
const ALL_VARS = [...NODE_VARS, ...EDGE_VARS].map(([, name]) => name);
const ATTRS = ["mmDepth", "mmRole", "mmBranch", "mmCollapsed", "mmShape", "mmFill", "mmMetrics", "mmEdgeStyle"];

function clear(el: HTMLElement | SVGElement | undefined, cls: string): void {
	if (!el || !el.classList.contains(cls)) return;
	el.classList.remove(cls);
	for (const a of ATTRS) delete el.dataset[a];
	for (const v of ALL_VARS) el.style.removeProperty(v);
}

function setVars(el: HTMLElement | SVGElement, style: ResolvedStyle, vars: typeof NODE_VARS): void {
	for (const [key, name, format] of vars) {
		const value = style[key];
		if (value === undefined) el.style.removeProperty(name);
		else el.style.setProperty(name, format(value as never));
	}
}

function setAttr(el: HTMLElement | SVGElement, name: string, value: string | undefined): void {
	if (value === undefined) delete el.dataset[name];
	else if (el.dataset[name] !== value) el.dataset[name] = value;
}

function tag(el: HTMLElement | SVGElement, info: NodeStyleInfo): void {
	setAttr(el, "mmDepth", String(info.depth));
	setAttr(el, "mmRole", info.role);
	setAttr(el, "mmBranch", info.branch ?? undefined);
	setAttr(el, "mmCollapsed", info.collapsed ? "" : undefined);
}

/** The styles that change how big a node's text renders, so measured sizes can be cached by them. */
function metrics(style: ResolvedStyle): string {
	return [style.fontSize, style.fontWeight, style.borderWidth, style.shape].map((v) => v ?? "").join(",");
}

export class Decorator {
	private scheduled = new Set<InternalCanvas>();

	constructor(private readonly options: () => StyleOptions) {}

	/** Decorate on the next animation frame (several changes in one frame decorate once). */
	readonly schedule = (canvas: InternalCanvas): void => {
		if (this.scheduled.has(canvas)) return;
		this.scheduled.add(canvas);
		const win = canvas.wrapperEl.ownerDocument.defaultView ?? window;
		win.requestAnimationFrame(() => {
			this.scheduled.delete(canvas);
			try {
				this.decorate(canvas);
			} catch (e) {
				console.error("canvas-mindmap: decorate", e);
			}
		});
	};

	/** Remove every decoration from a canvas (when the plugin unloads, or it isn't a mind map). */
	undecorate(canvas: InternalCanvas): void {
		canvas.wrapperEl.removeClass("mm-canvas");
		for (const node of canvas.nodes.values()) clear(node.nodeEl, "mm-node");
		for (const edge of canvas.edges.values()) {
			const restyled = edge.lineGroupEl?.dataset.mmEdgeStyle !== undefined;
			clear(edge.lineGroupEl, "mm-edge");
			clear(edge.lineEndGroupEl, "mm-edge");
			if (restyled) edge.updatePath();
		}
	}

	/** Decorate every node and edge of a canvas now, from its data (or from `data`, if given). */
	decorate(canvas: InternalCanvas, data: CanvasData = readData(canvas)): void {
		const mindmap = isMindmapCanvas(canvas);
		canvas.wrapperEl.toggleClass("mm-canvas", mindmap);
		if (!mindmap) {
			this.undecorate(canvas);
			return;
		}
		const forest = buildForest(data);
		const styles = resolveStyles(data, this.options(), forest);
		const targets = new Map(data.edges.map((e) => [e.id, e.toNode]));
		for (const node of canvas.nodes.values()) {
			const el = node.nodeEl;
			const info = styles.get(node.id);
			if (!el) continue;
			if (!info) {
				clear(el, "mm-node");
				continue;
			}
			el.classList.add("mm-node");
			tag(el, info);
			setAttr(el, "mmShape", info.style.shape);
			setAttr(el, "mmFill", info.style.fill === undefined ? undefined : "");
			setAttr(el, "mmMetrics", metrics(info.style));
			setVars(el, info.style, NODE_VARS);
		}
		for (const edge of canvas.edges.values()) {
			const child = forest.nodes.get(targets.get(edge.id) ?? "");
			const info = child && child.parentEdge === edge.id ? styles.get(child.id) : undefined;
			for (const el of [edge.lineGroupEl, edge.lineEndGroupEl]) {
				if (!el) continue;
				if (!info) {
					clear(el, "mm-edge");
					continue;
				}
				el.classList.add("mm-edge");
				tag(el, info);
				setVars(el, info.style, EDGE_VARS);
			}
			const style = info?.style.edgeStyle;
			if (edge.lineGroupEl && edge.lineGroupEl.dataset.mmEdgeStyle !== style) {
				setAttr(edge.lineGroupEl, "mmEdgeStyle", style);
				edge.updatePath();
			}
		}
	}
}

/**
 * Redraw an edge as a straight line or an elbow, after Obsidian has drawn its curve. The curve's
 * ends (`bezier.from` and `bezier.to`) stay; only the part between them changes. Edges without a
 * style keep Obsidian's curve.
 */
export function reshapeEdge(edge: InternalEdge): void {
	const style = edge.lineGroupEl?.dataset.mmEdgeStyle;
	if ((style !== "straight" && style !== "elbow") || !edge.bezier || !edge.path) return;
	const { from, to, path } = edge.bezier;
	let middle: string;
	if (style === "straight") {
		middle = `M${from.x},${from.y} L${to.x},${to.y}`;
	} else {
		// Bend halfway along the curve's main direction, which the control points point along.
		const horizontal = Math.abs(edge.bezier.cp1.x - from.x) >= Math.abs(edge.bezier.cp1.y - from.y);
		const mid = horizontal ? (from.x + to.x) / 2 : (from.y + to.y) / 2;
		middle = horizontal
			? `M${from.x},${from.y} L${mid},${from.y} L${mid},${to.y} L${to.x},${to.y}`
			: `M${from.x},${from.y} L${from.x},${mid} L${to.x},${mid} L${to.x},${to.y}`;
	}
	for (const el of [edge.path.display, edge.path.interaction]) {
		const d = el.getAttribute("d");
		if (d?.includes(path)) el.setAttribute("d", d.replace(path, middle));
	}
}
