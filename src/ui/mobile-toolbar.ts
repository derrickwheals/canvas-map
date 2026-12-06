/**
 * The touch toolbar (proposal section 7, "Mobile"): there is no Tab key on iOS, so while a single
 * mind-map node is selected, a row of buttons at the bottom of the canvas runs the main actions.
 * Each button runs the same action as its key, through the controller, so it is one undo step.
 *
 * The toolbar lives inside the canvas's wrapper. Its pointer events are kept from the canvas, which
 * would otherwise take a tap on it as a tap on the background and clear the selection.
 */

import { setIcon } from "obsidian";
import type { InternalCanvas, InternalNode } from "../adapter/canvas-bridge";
import type { ActionId } from "../core/keymap";

export type ToolbarMode = "mobile" | "always" | "never";

export interface ToolbarHost {
	/** Show the toolbar on this device at all? */
	enabled(): boolean;
	/** The selected node the actions would apply to, or null (not a mind map, read-only, no single node). */
	target(canvas: InternalCanvas): InternalNode | null;
	perform(canvas: InternalCanvas, node: InternalNode, action: ActionId): void;
}

const BUTTONS: { action: ActionId; icon: string; label: string }[] = [
	{ action: "addChild", icon: "corner-down-right", label: "Add child" },
	{ action: "addSibling", icon: "plus", label: "Add sibling" },
	{ action: "edit", icon: "pencil", label: "Edit text" },
	{ action: "promote", icon: "outdent", label: "Move up a level" },
	{ action: "toggleCollapse", icon: "chevrons-down-up", label: "Fold or unfold" },
	{ action: "deleteSubtree", icon: "trash-2", label: "Delete with its subtree" },
];

const STOP = ["pointerdown", "mousedown", "touchstart", "dblclick", "click", "wheel"] as const;

export class MobileToolbars {
	private bars = new Map<InternalCanvas, HTMLElement>();

	constructor(private readonly host: ToolbarHost) {}

	/** Show, hide or create each canvas's toolbar to match its selection. */
	update(canvases: Iterable<InternalCanvas>): void {
		const live = new Set<InternalCanvas>();
		for (const canvas of canvases) {
			live.add(canvas);
			const show = this.host.enabled() && this.host.target(canvas) !== null;
			const bar = this.bars.get(canvas) ?? (show ? this.create(canvas) : undefined);
			bar?.toggleClass("is-hidden", !show);
		}
		for (const [canvas, bar] of this.bars) {
			if (live.has(canvas)) continue;
			bar.remove();
			this.bars.delete(canvas);
		}
	}

	/** Remove every toolbar (when the plugin unloads). */
	destroy(): void {
		for (const bar of this.bars.values()) bar.remove();
		this.bars.clear();
	}

	private create(canvas: InternalCanvas): HTMLElement {
		const bar = canvas.wrapperEl.createDiv({ cls: "mm-toolbar is-hidden" });
		bar.setAttribute("role", "toolbar");
		bar.setAttribute("aria-label", "Mind map");
		for (const type of STOP) bar.addEventListener(type, (e) => e.stopPropagation());
		// Keep focus (and any text being edited) where it is when a button is pressed.
		bar.addEventListener("pointerdown", (e) => e.preventDefault());
		for (const { action, icon, label } of BUTTONS) {
			const button = bar.createEl("button", { cls: "clickable-icon mm-toolbar-button", attr: { "aria-label": label, "data-mm-action": action } });
			setIcon(button, icon);
			button.addEventListener("click", () => {
				const node = this.host.target(canvas);
				if (node) this.host.perform(canvas, node, action);
			});
		}
		this.bars.set(canvas, bar);
		return bar;
	}
}
