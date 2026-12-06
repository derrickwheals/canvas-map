import { normalizePath, Notice, Platform, Plugin, type TFile } from "obsidian";
import {
	activeCanvas,
	applyPatch,
	focusNode,
	interceptScope,
	isMindmapCanvas,
	readData,
	settleHistory,
	type InternalCanvas,
} from "./adapter/canvas-bridge";
import { Controller } from "./adapter/controller";
import { KeyboardHandler } from "./adapter/keyboard";
import { diffCanvas } from "./core/diff";
import { ACTIONS } from "./core/keymap";
import { buildForest, type Issue } from "./core/model";
import { convertToMindmap, newMindmap } from "./core/ops";
import { loadSettings, type MindmapSettings } from "./settings";
import { MindmapSettingTab } from "./ui/settings-tab";

/** Issues worth telling the user about when a mind map is opened (proposal sections 2.1 and 7). */
const NOTICE_KINDS = new Set<Issue["kind"]>(["group", "group-edge", "multiple-parents", "cycle", "parent-of-root", "dangling-edge"]);

export default class CanvasMindmapPlugin extends Plugin {
	override settings: MindmapSettings = loadSettings(undefined);
	private readonly controller = new Controller();
	/** Files whose issues have been reported this session, so the notice isn't repeated. */
	private readonly reported = new Set<string>();

	override async onload(): Promise<void> {
		this.settings = loadSettings(await this.loadData());
		this.addSettingTab(new MindmapSettingTab(this.app, this));

		const keyboard = new KeyboardHandler({
			app: this.app,
			controller: this.controller,
			bindings: () => this.settings.bindings,
			isMac: Platform.isMacOS,
		});
		const listen = (win: Window) => {
			this.registerDomEvent(win, "keydown", keyboard.onKeyDown, { capture: true });
			this.registerDomEvent(win, "keyup", keyboard.onKeyUp, { capture: true });
			this.registerDomEvent(win, "pointerdown", keyboard.onPointerDown, { capture: true });
		};
		listen(window);
		this.registerEvent(this.app.workspace.on("window-open", (workspaceWindow) => listen(workspaceWindow.win)));

		// Ahead of Obsidian's hotkeys (root scope) and each canvas view's own keys (arrows).
		this.register(interceptScope(this.app.scope, keyboard.handle));
		const intercepted = new WeakSet<object>();
		const interceptCanvasViews = () => {
			for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
				const { scope } = leaf.view;
				if (!scope || intercepted.has(scope)) continue;
				intercepted.add(scope);
				this.register(interceptScope(scope, keyboard.handle));
			}
		};
		this.app.workspace.onLayoutReady(interceptCanvasViews);
		this.registerEvent(this.app.workspace.on("layout-change", interceptCanvasViews));
		this.registerEvent(this.app.workspace.on("active-leaf-change", interceptCanvasViews));

		this.registerNodeCommands();
		this.addCommand({ id: "new-mindmap", name: "New mind map", callback: () => void this.createMindmap() });
		this.addCommand({
			id: "convert-canvas",
			name: "Convert canvas to mind map",
			checkCallback: (checking) => {
				const canvas = activeCanvas(this.app);
				if (!canvas || canvas.readonly || isMindmapCanvas(canvas)) return false;
				if (!checking) this.convert(canvas);
				return true;
			},
		});

		this.registerEvent(this.app.workspace.on("file-open", (file) => file && this.reportIssuesSoon(file)));
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** Every node-mode action as a command, so it shows in the palette and can take a hotkey. */
	private registerNodeCommands(): void {
		for (const action of ACTIONS.filter((a) => a.mode === "node")) {
			this.addCommand({
				id: action.id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
				name: action.name,
				checkCallback: (checking) => {
					const canvas = activeCanvas(this.app);
					if (!canvas || canvas.readonly || !isMindmapCanvas(canvas)) return false;
					const node = this.controller.target(canvas);
					if (!node) return false;
					if (!checking) this.controller.perform(canvas, node, action.id);
					return true;
				},
			});
		}
	}

	private async createMindmap(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		const folder = this.app.fileManager.getNewFileParent(active?.path ?? "");
		const base = folder.isRoot() ? "" : `${folder.path}/`;
		let path = normalizePath(`${base}Mind map.canvas`);
		for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${base}Mind map ${i}.canvas`);

		const { data, focus } = newMindmap();
		const file = await this.app.vault.create(path, JSON.stringify(data, null, "\t"));
		const leaf = this.app.workspace.getLeaf(false);
		await leaf.openFile(file, { active: true });
		if (focus) await this.whenNodeLoaded(focus, (canvas) => focusNode(canvas, focus, true));
	}

	/** The canvas loads its file asynchronously; wait (briefly) for a node to appear. */
	private async whenNodeLoaded(id: string, then: (canvas: InternalCanvas) => void): Promise<void> {
		for (let attempt = 0; attempt < 40; attempt++) {
			const canvas = activeCanvas(this.app);
			if (canvas?.nodes.has(id)) {
				then(canvas);
				return;
			}
			await new Promise((resolve) => window.setTimeout(resolve, 25));
		}
	}

	private convert(canvas: InternalCanvas): void {
		settleHistory(canvas);
		const data = readData(canvas);
		const result = convertToMindmap(data);
		if (!result.ok) {
			const shown = result.issues.slice(0, 3).map((i) => `• ${i.message}`);
			const more = result.issues.length > 3 ? [`…and ${result.issues.length - 3} more.`] : [];
			new Notice(["This canvas isn't a clean set of trees, so it can't be converted:", ...shown, ...more].join("\n"), 10000);
			return;
		}
		applyPatch(canvas, diffCanvas(data, result.data));
		new Notice("Converted to a mind map.");
	}

	private reportIssuesSoon(file: TFile): void {
		if (file.extension !== "canvas" || this.reported.has(file.path)) return;
		// The canvas view fills in its data after `file-open`.
		window.setTimeout(() => {
			const canvas = activeCanvas(this.app);
			if (!canvas || canvas.view.file?.path !== file.path || !isMindmapCanvas(canvas)) return;
			const issues = buildForest(readData(canvas)).issues.filter((i) => NOTICE_KINDS.has(i.kind));
			if (issues.length === 0) return;
			this.reported.add(file.path);
			const shown = issues.slice(0, 3).map((i) => `• ${i.message}`);
			const more = issues.length > 3 ? [`…and ${issues.length - 3} more.`] : [];
			new Notice([`${file.basename}:`, ...shown, ...more].join("\n"), 10000);
		}, 300);
	}
}
