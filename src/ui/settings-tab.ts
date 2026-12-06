import { PluginSettingTab, Setting, type App } from "obsidian";
import { ACTIONS, actionInfo, findConflicts, parseBindingList, type ActionInfo, type KeyMode } from "../core/keymap";
import type CanvasMindmapPlugin from "../main";

const MODE_HEADINGS: Record<KeyMode, { name: string; desc: string }> = {
	node: { name: "Node selected", desc: "Keys used when one mind-map node is selected and its text isn't being edited." },
	editing: { name: "Editing text", desc: "Keys used while editing a node's text. Shift+Enter always adds a new line." },
};

export class MindmapSettingTab extends PluginSettingTab {
	private conflictsEl: HTMLElement | null = null;

	constructor(
		app: App,
		private readonly plugin: CanvasMindmapPlugin,
	) {
		super(app, plugin);
	}

	override display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"Key bindings apply only in mind-map canvases. Separate several keys with commas. " +
				"Modifiers: Mod (Cmd on macOS, Ctrl elsewhere), Ctrl, Cmd, Alt, Shift; for example Mod+ArrowUp or Shift+Enter. " +
				"Every node action is also a command, so it can be given an Obsidian hotkey instead.",
		});
		this.conflictsEl = containerEl.createDiv({ cls: "mm-settings-conflicts mod-warning" });
		this.renderConflicts();

		for (const mode of ["node", "editing"] as const) {
			new Setting(containerEl).setName(MODE_HEADINGS[mode].name).setDesc(MODE_HEADINGS[mode].desc).setHeading();
			for (const action of ACTIONS.filter((a) => a.mode === mode)) this.renderAction(action);
		}
	}

	private renderAction(action: ActionInfo): void {
		const { bindings } = this.plugin.settings;
		const setting = new Setting(this.containerEl).setName(action.name);
		const defaults = action.defaultKeys.join(", ") || "none";
		const describe = (error?: string) => setting.setDesc(error ?? `Default: ${defaults}`);
		describe();
		setting.addText((text) => {
			text.setPlaceholder("No key").setValue(bindings[action.id].join(", "));
			text.inputEl.addEventListener("blur", () => text.setValue(this.plugin.settings.bindings[action.id].join(", ")));
			text.onChange(async (value) => {
				const { keys, invalid } = parseBindingList(value);
				if (invalid.length > 0) {
					describe(`Not a key: ${invalid.join(", ")}`);
					return;
				}
				describe();
				this.plugin.settings.bindings[action.id] = keys;
				await this.plugin.saveSettings();
				this.renderConflicts();
			});
		});
		setting.addExtraButton((button) =>
			button
				.setIcon("rotate-ccw")
				.setTooltip("Restore default")
				.onClick(async () => {
					this.plugin.settings.bindings[action.id] = [...action.defaultKeys];
					await this.plugin.saveSettings();
					this.display();
				}),
		);
	}

	private renderConflicts(): void {
		const el = this.conflictsEl;
		if (!el) return;
		el.empty();
		for (const conflict of findConflicts(this.plugin.settings.bindings)) {
			const names = conflict.actions.map((id) => actionInfo(id).name).join(", ");
			el.createEl("p", { text: `${conflict.key} is used by more than one action (${names}). The first one listed wins.` });
		}
	}
}
