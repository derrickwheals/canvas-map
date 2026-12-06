import { SuggestModal, type App } from "obsidian";
import { layoutNames } from "../core/layout";
import type { LayoutMode } from "../core/types";

const DESCRIPTIONS: Record<string, string> = {
	balanced: "Branches on both sides of the root",
	right: "Every branch to the right",
	left: "Every branch to the left",
	down: "Top to bottom, like an org chart",
};

/** Pick a layout mode. The current one is marked. */
export class LayoutPicker extends SuggestModal<LayoutMode> {
	constructor(
		app: App,
		private readonly current: LayoutMode | undefined,
		private readonly onPick: (layout: LayoutMode) => void,
	) {
		super(app);
		this.setPlaceholder("Choose a layout");
	}

	getSuggestions(query: string): LayoutMode[] {
		const q = query.trim().toLowerCase();
		return layoutNames().filter((name) => name.includes(q) || (DESCRIPTIONS[name] ?? "").toLowerCase().includes(q));
	}

	renderSuggestion(layout: LayoutMode, el: HTMLElement): void {
		el.createDiv({ text: layout === this.current ? `${layout} (current)` : layout });
		const desc = DESCRIPTIONS[layout];
		if (desc) el.createEl("small", { text: desc, cls: "mod-muted" });
	}

	onChooseSuggestion(layout: LayoutMode): void {
		this.onPick(layout);
	}
}
