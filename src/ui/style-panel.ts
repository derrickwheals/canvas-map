/**
 * The style panel (proposal section 6.3): a side view that edits the theme of the mind map and the
 * style of the selected node, its level or its branch. It shows what is set on the chosen target,
 * with the resolved value as a placeholder, and each change is one undo step.
 */

import { ItemView, Setting, type WorkspaceLeaf } from "obsidian";
import type { InternalCanvas } from "../adapter/canvas-bridge";
import { readData, selectedNode } from "../adapter/canvas-bridge";
import { buildForest } from "../core/model";
import {
	EDGE_STYLES,
	ownStyle,
	parseColor,
	setStyle,
	toHex as rgbToHex,
	resolveStyles,
	SHAPES,
	themeOf,
	type ResolvedStyle,
	type Style,
	type StyleChange,
	type StyleOptions,
	type StyleTarget,
	type Theme,
} from "../core/style";
import type { CanvasData } from "../core/types";

export const STYLE_PANEL_VIEW = "canvas-mindmap-style";

export interface StylePanelHost {
	/** The mind-map canvas the panel works on: the most recently active one, if it is editable. */
	canvas(): InternalCanvas | null;
	themes(): readonly Theme[];
	styleOptions(): StyleOptions;
	/** Change the canvas with a pure function, styled and laid out, as one undo step. */
	change(canvas: InternalCanvas, edit: (data: CanvasData) => CanvasData): void;
}

type TargetKind = StyleTarget["kind"];

const COLOR_FIELDS: [keyof Style, string][] = [
	["color", "Colour"],
	["fill", "Fill"],
	["textColor", "Text colour"],
	["edgeColor", "Branch line colour"],
];
const NUMBER_FIELDS: [keyof Style, string, number, number][] = [
	["fontSize", "Font size", 6, 96],
	["borderWidth", "Border width", 0, 20],
	["edgeWidth", "Branch line width", 0, 30],
];
const WEIGHTS = [300, 400, 500, 600, 700, 800];

export class StylePanel extends ItemView {
	private targetKind: TargetKind = "node";

	constructor(
		leaf: WorkspaceLeaf,
		private readonly host: StylePanelHost,
	) {
		super(leaf);
	}

	getViewType(): string {
		return STYLE_PANEL_VIEW;
	}

	getDisplayText(): string {
		return "Mind map style";
	}

	override getIcon(): string {
		return "palette";
	}

	override async onOpen(): Promise<void> {
		this.refresh();
	}

	/** Redraw from the current canvas and selection. Skipped while an input in the panel has focus. */
	refresh(force = false): void {
		const el = this.contentEl;
		if (!force && el.contains(el.ownerDocument.activeElement) && el.ownerDocument.activeElement?.tagName === "INPUT") return;
		el.empty();
		el.addClass("mm-style-panel");
		const canvas = this.host.canvas();
		if (!canvas) {
			el.createEl("p", { text: "Open a mind map to style it.", cls: "mm-muted" });
			return;
		}
		const data = readData(canvas);
		const options = this.host.styleOptions();
		const current = themeOf(data, options);

		new Setting(el).setName("Theme").addDropdown((dropdown) => {
			for (const theme of this.host.themes()) dropdown.addOption(theme.id, theme.name);
			dropdown.setValue(current.id).onChange((id) => this.apply(canvas, (d) => ({ ...d, mindmap: { ...d.mindmap, version: 1, theme: id } })));
		});

		const node = selectedNode(canvas);
		const tree = node ? buildForest(data).nodes.get(node.id) : undefined;
		if (!node || !tree) {
			el.createEl("p", { text: "Select a node to style it, its level or its branch.", cls: "mm-muted" });
			return;
		}
		const target: StyleTarget =
			this.targetKind === "level" ? { kind: "level", depth: tree.depth } : { kind: this.targetKind as "node" | "branch", id: node.id };
		const own = ownStyle(data, target);
		const resolved: ResolvedStyle = resolveStyles(data, options).get(node.id)?.style ?? {};
		const set = (change: StyleChange) => this.apply(canvas, (d) => setStyle(d, target, change));

		new Setting(el)
			.setName("Apply to")
			.setDesc(this.targetKind === "branch" ? "This node and everything below it." : this.targetKind === "level" ? `Every node at level ${tree.depth}.` : "")
			.addDropdown((dropdown) => {
				dropdown.addOption("node", "This node");
				dropdown.addOption("level", `Level ${tree.depth}`);
				dropdown.addOption("branch", "This branch");
				dropdown.setValue(this.targetKind).onChange((value) => {
					this.targetKind = value as TargetKind;
					this.refresh(true);
				});
			});

		for (const [key, name] of COLOR_FIELDS) {
			const value = own[key] as string | undefined;
			const shown = (resolved[key] as string | undefined) ?? "#888888";
			const setting = new Setting(el).setName(name);
			setting.addDropdown((dropdown) => {
				dropdown.addOption("", "Default");
				dropdown.addOption("branch", "Branch colour");
				dropdown.addOption("custom", "Custom");
				dropdown.setValue(value === undefined ? "" : value === "branch" ? "branch" : "custom");
				dropdown.onChange((choice) => set({ [key]: choice === "" ? null : choice === "branch" ? "branch" : toHex(shown) }));
			});
			setting.addColorPicker((picker) => {
				picker.setValue(toHex(value !== undefined && value !== "branch" ? value : shown));
				picker.onChange((hex) => set({ [key]: hex }));
			});
		}

		new Setting(el).setName("Shape").addDropdown((dropdown) => {
			dropdown.addOption("", `Default${resolved.shape ? ` (${resolved.shape})` : ""}`);
			for (const shape of SHAPES) dropdown.addOption(shape, shape);
			dropdown.setValue(own.shape ?? "").onChange((v) => set({ shape: v === "" ? null : (v as Style["shape"]) }));
		});
		new Setting(el).setName("Font weight").addDropdown((dropdown) => {
			dropdown.addOption("", `Default${resolved.fontWeight ? ` (${resolved.fontWeight})` : ""}`);
			for (const w of WEIGHTS) dropdown.addOption(String(w), String(w));
			dropdown.setValue(own.fontWeight === undefined ? "" : String(own.fontWeight)).onChange((v) => set({ fontWeight: v === "" ? null : Number(v) }));
		});
		for (const [key, name, min, max] of NUMBER_FIELDS) {
			new Setting(el).setName(name).addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = String(min);
				text.inputEl.max = String(max);
				text.setPlaceholder(resolved[key] === undefined ? "" : String(resolved[key]));
				text.setValue(own[key] === undefined ? "" : String(own[key]));
				// On change (blur or Enter), not on each keystroke: each change is an undo step.
				text.inputEl.addEventListener("change", () => {
					const raw = text.getValue().trim();
					const n = Number(raw);
					if (raw === "") set({ [key]: null });
					else if (Number.isFinite(n) && n >= min && n <= max) set({ [key]: n });
				});
			});
		}
		new Setting(el).setName("Branch line").addDropdown((dropdown) => {
			dropdown.addOption("", `Default${resolved.edgeStyle ? ` (${resolved.edgeStyle})` : ""}`);
			for (const style of EDGE_STYLES) dropdown.addOption(style, style);
			dropdown.setValue(own.edgeStyle ?? "").onChange((v) => set({ edgeStyle: v === "" ? null : (v as Style["edgeStyle"]) }));
		});

		new Setting(el).addButton((button) =>
			button.setButtonText("Clear these styles").onClick(() => {
				const clear: StyleChange = {};
				for (const key of Object.keys(own)) clear[key as keyof Style] = null;
				set(clear);
			}),
		);
	}

	private apply(canvas: InternalCanvas, edit: (data: CanvasData) => CanvasData): void {
		this.host.change(canvas, edit);
		this.refresh(true);
	}
}

/** A colour as #rrggbb for the colour picker (presets and short hex included). */
function toHex(value: string): string {
	const rgb = parseColor(value);
	return rgb ? rgbToHex(rgb) : "#888888";
}
