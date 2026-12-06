import { BUILTIN_THEMES } from "../core/style";
import { PluginSettingTab, Setting, type App } from "obsidian";
import { ACTIONS, actionInfo, findConflicts, parseBindingList, type ActionInfo, type KeyMode } from "../core/keymap";
import { layoutNames } from "../core/layout";
import { animation } from "../adapter/animate";
import type CanvasMindmapPlugin from "../main";
import { DEFAULT_SETTINGS, type MindmapSettings } from "../settings";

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
		this.renderLayout();
		new Setting(containerEl).setName("Key bindings").setHeading();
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

	private renderLayout(): void {
		const { containerEl } = this;
		const settings = this.plugin.settings;
		const save = async () => {
			await this.plugin.saveSettings();
		};
		new Setting(containerEl).setName("Layout").setHeading();
		new Setting(containerEl)
			.setName("Layout for new mind maps")
			.setDesc("Each mind map can then be changed with the “Change layout” commands.")
			.addDropdown((dropdown) => {
				for (const name of layoutNames()) dropdown.addOption(name, name);
				dropdown.setValue(settings.defaultLayout).onChange(async (value) => {
					settings.defaultLayout = value;
					await save();
				});
			});
		new Setting(containerEl)
			.setName("Default theme")
			.setDesc("Theme for new mind maps. Each map keeps its own theme once it has one; change it with \"Change theme\" or the style panel.")
			.addDropdown((dropdown) => {
				for (const theme of BUILTIN_THEMES) dropdown.addOption(theme.id, theme.name);
				dropdown.setValue(settings.defaultTheme).onChange(async (value) => {
					settings.defaultTheme = value;
					await save();
				});
			});
		const numeric = (key: "levelGap" | "siblingGap" | "maxNodeWidth", name: string, desc: string, min: number) => {
			new Setting(containerEl)
				.setName(name)
				.setDesc(`${desc} Default: ${DEFAULT_SETTINGS[key]}.`)
				.addText((text) => {
					text.inputEl.type = "number";
					text.setValue(String(settings[key])).onChange(async (value) => {
						const n = Number(value);
						if (value.trim() === "" || !Number.isFinite(n) || n < min) return;
						(settings as Pick<MindmapSettings, typeof key>)[key] = n;
						if (key === "maxNodeWidth") this.plugin.sizer.clear();
						await save();
					});
				});
		};
		numeric("levelGap", "Gap between levels", "Space between a node and its children.", 0);
		numeric("siblingGap", "Gap between branches", "Space between neighbouring nodes and branches.", 0);
		new Setting(containerEl)
			.setName("Fit nodes to their text")
			.setDesc("Text nodes shrink or grow to fit their text after each edit, up to the maximum width.")
			.addToggle((toggle) =>
				toggle.setValue(settings.autoFit).onChange(async (value) => {
					settings.autoFit = value;
					await save();
				}),
			);
		numeric("maxNodeWidth", "Maximum node width", "Text wraps once a node is this wide.", 40);
		new Setting(containerEl)
			.setName("Animate layout changes")
			.setDesc("Nodes glide to their new places when the map is re-laid out. Off when the system asks for reduced motion.")
			.addToggle((toggle) =>
				toggle.setValue(settings.animate).onChange(async (value) => {
					settings.animate = value;
					animation.enabled = value;
					await save();
				}),
			);

		new Setting(containerEl).setName("Touch").setHeading();
		new Setting(containerEl)
			.setName("Toolbar for the selected node")
			.setDesc("Buttons to add a child or sibling, edit, move up a level, fold and delete, shown while a mind-map node is selected.")
			.addDropdown((dropdown) =>
				dropdown
					.addOptions({ mobile: "On phones and tablets", always: "Always", never: "Never" })
					.setValue(settings.toolbar)
					.onChange(async (value) => {
						settings.toolbar = value as MindmapSettings["toolbar"];
						await save();
					}),
			);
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
