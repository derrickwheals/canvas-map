/**
 * Key handling for mind-map canvases (proposal section 4).
 *
 * Listens on `window` in the capture phase, which runs before Obsidian's own handling (spike
 * finding 2). It acts only when the active view is a mind-map canvas with exactly one tree node
 * selected; every other key, and every key elsewhere, passes through untouched.
 *
 * While a node is being edited, keys come from the editor and Obsidian forwards them to the window
 * as untrusted events. Those must be handled too, so `isTrusted` is never checked.
 */

import type { App } from "obsidian";
import { actionInfo, resolveAction, type Bindings, type KeyInput } from "../core/keymap";
import { activeCanvas, isMindmapCanvas, selectedNode, type InternalCanvas } from "./canvas-bridge";
import type { Controller } from "./controller";

export interface KeyboardOptions {
	app: App;
	controller: Controller;
	bindings: () => Bindings;
	isMac: boolean;
}

// Duck-typed rather than `instanceof`: popout windows have their own HTMLElement class.
function asElement(target: EventTarget | null): HTMLElement | null {
	return target && (target as Node).nodeType === 1 ? (target as HTMLElement) : null;
}

function isTextInput(target: EventTarget | null): boolean {
	const el = asElement(target);
	if (!el) return false;
	return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

/** Is the key aimed at this canvas, rather than at a modal, a sidebar or another pane? */
function isAimedAt(canvas: InternalCanvas, target: EventTarget | null): boolean {
	const el = asElement(target);
	if (!el) return false;
	const doc = canvas.wrapperEl.ownerDocument;
	return canvas.view.containerEl.contains(el) || el === doc.body || el === doc.documentElement;
}

export class KeyboardHandler {
	/**
	 * Space edits the selected node, but holding Space and dragging pans the canvas. So Space is
	 * passed through on keydown and acted on at keyup, unless the pointer was pressed meanwhile.
	 */
	private pendingSpace: { canvas: InternalCanvas; nodeId: string } | null = null;

	constructor(private readonly options: KeyboardOptions) {}

	/**
	 * Handle a keydown if it is a mind-map key. Returns true when it was handled, after cancelling
	 * the event. Called first from the keymap scopes (see `interceptScope`), and again from a window
	 * listener as a fallback, which skips events already cancelled.
	 */
	readonly handle = (event: KeyboardEvent): boolean => {
		if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
		const { app, controller } = this.options;
		const canvas = activeCanvas(app);
		if (!canvas || canvas.readonly || !isMindmapCanvas(canvas)) return false;
		const node = selectedNode(canvas);
		if (!node) return false;
		const editing = !!node.isEditing;
		if (!editing && (isTextInput(event.target) || !isAimedAt(canvas, event.target))) return false;

		// Cheap checks first: this runs for every key typed into a node.
		const action = resolveAction(event as KeyInput, editing ? "editing" : "node", this.options.bindings(), this.options.isMac);
		if (!action || !controller.canAct(canvas, node)) return false;

		if (action === "edit" && event.key === " ") {
			if (!event.repeat) this.pendingSpace = { canvas, nodeId: node.id };
			return false;
		}

		event.preventDefault();
		event.stopImmediatePropagation();
		if (event.repeat && !actionInfo(action).repeats) return true;
		controller.perform(canvas, node, action);
		return true;
	};

	readonly onKeyDown = (event: KeyboardEvent): void => {
		this.handle(event);
	};

	readonly onKeyUp = (event: KeyboardEvent): void => {
		if (event.key !== " " || !this.pendingSpace) return;
		const { canvas, nodeId } = this.pendingSpace;
		this.pendingSpace = null;
		const node = this.options.controller.target(canvas);
		if (!node || node.id !== nodeId || node.isEditing || activeCanvas(this.options.app) !== canvas) return;
		event.preventDefault();
		this.options.controller.perform(canvas, node, "edit");
	};

	readonly onPointerDown = (): void => {
		this.pendingSpace = null;
	};
}
