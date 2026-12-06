import { SuggestModal, type App } from "obsidian";
import type { Theme } from "../core/style";

/** Pick a theme. The current one is marked. */
export class ThemePicker extends SuggestModal<Theme> {
	constructor(
		app: App,
		private readonly themes: readonly Theme[],
		private readonly current: string,
		private readonly onPick: (theme: Theme) => void,
	) {
		super(app);
		this.setPlaceholder("Choose a theme");
	}

	getSuggestions(query: string): Theme[] {
		const q = query.trim().toLowerCase();
		return this.themes.filter((t) => t.name.toLowerCase().includes(q) || t.id.includes(q));
	}

	renderSuggestion(theme: Theme, el: HTMLElement): void {
		const row = el.createDiv({ cls: "mm-theme-row" });
		const swatches = row.createSpan({ cls: "mm-swatches" });
		for (const color of theme.palette.slice(0, 6)) swatches.createSpan({ cls: "mm-swatch" }).style.background = color;
		row.createSpan({ text: theme.id === this.current ? `${theme.name} (current)` : theme.name });
	}

	onChooseSuggestion(theme: Theme): void {
		this.onPick(theme);
	}
}
