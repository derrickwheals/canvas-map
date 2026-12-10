import { normalizePath, Notice, Platform, Plugin, type TFile, type WorkspaceLeaf } from "obsidian";
import { AutoLayout } from "./adapter/auto-layout";
import {
	activeCanvas,
	amendLatestStep,
	applyPatch,
	focusNode,
	interceptScope,
	isMindmapCanvas,
	onCanvasChange,
	onCanvasLoad,
	onDrag,
	onEdgePath,
	onEditingEnd,
	onSelectionChange,
	openCanvases,
	readData,
	selectedNode,
	settleHistory,
	type InternalCanvas,
} from "./adapter/canvas-bridge";
import { Controller } from "./adapter/controller";
import { Decorator, reshapeEdge } from "./adapter/dom-decorator";
import { DragHandler } from "./adapter/drag";
import { KeyboardHandler } from "./adapter/keyboard";
import { Sizer } from "./adapter/measure";
import { diffCanvas, isEmptyPatch } from "./core/diff";
import { estimateSizes } from "./core/estimate";
import { applyDrawnEdge, applyDrop } from "./core/drop";
import { ACTIONS } from "./core/keymap";
import type { Spacing } from "./core/layout";
import { buildForest, layoutOf, type Issue } from "./core/model";
import { convertToMindmap, newMindmap, normalize, pasteOutline, setLayout, unpinAll } from "./core/ops";
import { canvasOpml } from "./core/opml";
import { imageSize, isImagePath, parseEmbed, type EmbedResolver, type ResolvedEmbed } from "./core/media";
import { noteOutline } from "./core/note";
import { canvasOutline, parseOutline, subtreeOutline, type OutlineItem } from "./core/outline";
import { commit, place, prepare, treeNodeIds } from "./core/pipeline";
import { adoptColors, BUILTIN_THEMES, restyle, setTheme, themeOf, type StyleOptions, type Theme } from "./core/style";
import type { CanvasData, LayoutMode } from "./core/types";
import { animation } from "./adapter/animate";
import { loadSettings, MIN_NODE_WIDTH, type MindmapSettings } from "./settings";
import { LayoutPicker } from "./ui/layout-picker";
import { MobileToolbars } from "./ui/mobile-toolbar";
import { MindmapSettingTab } from "./ui/settings-tab";
import { STYLE_PANEL_VIEW, StylePanel } from "./ui/style-panel";
import { ThemePicker } from "./ui/theme-picker";

/** Issues worth telling the user about when a mind map is opened (proposal sections 2.1 and 7). */
const NOTICE_KINDS = new Set<Issue["kind"]>(["group", "group-edge", "multiple-parents", "cycle", "parent-of-root", "dangling-edge"]);

export default class CanvasMindmapPlugin extends Plugin {
	override settings: MindmapSettings = loadSettings(undefined);
	readonly sizer = new Sizer(() =>
		this.settings.autoFit ? { minWidth: MIN_NODE_WIDTH, maxWidth: this.settings.maxNodeWidth } : null,
	);
	private readonly spacing = (): Partial<Spacing> => ({ levelGap: this.settings.levelGap, siblingGap: this.settings.siblingGap });
	private readonly styleOptions = (): StyleOptions => ({ defaultTheme: this.settings.defaultTheme });
	private readonly controller = new Controller({ sizer: this.sizer, spacing: this.spacing, style: this.styleOptions });
	private readonly autoLayout: AutoLayout = new AutoLayout({
		sizer: this.sizer,
		spacing: this.spacing,
		decorate: (canvas) => this.decorator.decorate(canvas),
		canvases: () => openCanvases(this.app),
	});
	private readonly toolbars = new MobileToolbars({
		enabled: () => this.settings.toolbar === "always" || (this.settings.toolbar === "mobile" && Platform.isMobile),
		target: (canvas) => (canvas.readonly || !isMindmapCanvas(canvas) ? null : this.controller.target(canvas)),
		perform: (canvas, node, action) => void this.controller.perform(canvas, node, action),
	});
	private readonly decorator = new Decorator(this.styleOptions);
	/** Drops and hand-drawn edges (proposal 4.3), each amended into the drag's own undo step. */
	private readonly drag = new DragHandler({
		isMac: Platform.isMacOS,
		drop: (canvas, id, target, from) => {
			const forest = buildForest(readData(canvas));
			const roots = [forest.nodes.get(id)?.root, target ? forest.nodes.get(target.parent)?.root : undefined];
			this.change(canvas, (d) => applyDrop(d, id, target, { from }).data, roots.filter((r): r is string => r !== undefined), { amend: true });
		},
		drawnEdge: (canvas, edgeId, alt) => {
			this.change(canvas, (d) => applyDrawnEdge(d, edgeId, alt).data, undefined, { amend: true });
		},
	});
	private canvasHooked = false;
	private edgesHooked = false;
	/** The most recently active canvas leaf, so the style panel still knows it while it has focus. */
	private lastCanvasLeaf: WorkspaceLeaf | null = null;
	private panelRefresh = 0;
	/** Files whose issues have been reported this session, so the notice isn't repeated. */
	private readonly reported = new Set<string>();

	override async onload(): Promise<void> {
		this.settings = loadSettings(await this.loadData());
		animation.enabled = this.settings.animate;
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
			// Ahead of the canvas's own paste, which would add the text as a free-standing node.
			this.registerDomEvent(win, "paste", this.onPaste, { capture: true });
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
			this.hookPrototypes();
			const active = this.app.workspace.getMostRecentLeaf();
			if (active?.view.getViewType() === "canvas") this.lastCanvasLeaf = active;
			for (const canvas of openCanvases(this.app)) this.decorator.schedule(canvas);
			this.autoLayout.retry();
			this.refreshPanelSoon();
		};
		this.app.workspace.onLayoutReady(interceptCanvasViews);
		this.registerEvent(this.app.workspace.on("layout-change", interceptCanvasViews));
		this.registerEvent(this.app.workspace.on("active-leaf-change", interceptCanvasViews));

		// Text is measured by what it renders as, so a theme or font change invalidates the cache.
		this.registerEvent(this.app.workspace.on("css-change", () => this.sizer.clear()));

		this.registerView(STYLE_PANEL_VIEW, (leaf) => new StylePanel(leaf, this.panelHost));
		this.registerStyleCommands();
		this.register(() => {
			for (const canvas of openCanvases(this.app)) this.decorator.undecorate(canvas);
		});
		this.register(() => this.toolbars.destroy());

		this.registerNodeCommands();
		this.registerLayoutCommands();
		this.registerOutlineCommands();
		this.addCommand({ id: "new-mindmap", name: "New mind map", callback: () => void this.createMindmap() });
		this.addCommand({
			id: "mindmap-from-note",
			name: "Create mind map from this note",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") return false;
				if (!checking) void this.createFromNote(file);
				return true;
			},
		});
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

	/**
	 * The canvas, node and edge prototypes are only reachable from live objects, so each is hooked
	 * once a canvas has one: editing ending (auto-fit), any change (decorate), loading a file (fit
	 * nodes sized without Obsidian), selection (style panel) and edge paths (straight and elbow
	 * branch lines).
	 */
	private hookPrototypes(): void {
		for (const canvas of openCanvases(this.app)) {
			if (!this.canvasHooked) {
				this.canvasHooked = true;
				this.register(
					onCanvasChange(canvas, (c) => {
						// The first node or edge may have only just been created.
						if (!this.editingHooked || !this.edgesHooked) this.hookPrototypes();
						this.decorator.schedule(c);
						this.refreshPanelSoon();
					}),
				);
				this.register(onSelectionChange(canvas, () => this.refreshPanelSoon()));
				this.register(onDrag(canvas, this.drag.start));
				this.register(
					onCanvasLoad(canvas, (c) => {
						this.decorator.schedule(c);
						this.autoLayout.loaded(c);
					}),
				);
				// Canvases that loaded before the hook was in place.
				for (const open of openCanvases(this.app)) this.autoLayout.loaded(open);
			}
			if (!this.editingHooked) {
				const sample = canvas.nodes.values().next().value;
				if (sample) {
					this.register(onEditingEnd(sample, this.autoLayout.onEditingEnd));
					this.editingHooked = true;
				}
			}
			if (!this.edgesHooked) {
				const sample = canvas.edges.values().next().value;
				if (sample) {
					this.register(onEdgePath(sample, reshapeEdge));
					this.edgesHooked = true;
				}
			}
		}
	}

	private editingHooked = false;

	/** The active mind-map canvas, if it can be edited. */
	private editableMindmap(): InternalCanvas | null {
		const canvas = activeCanvas(this.app);
		return canvas && !canvas.readonly && isMindmapCanvas(canvas) ? canvas : null;
	}

	/**
	 * Change the canvas with a pure function, then style it and lay out the given trees (all by
	 * default), as one undo step. Colours set by hand are kept first (`adoptColors`). With `amend`,
	 * the change joins the latest undo step instead (a drag Obsidian has just saved). Returns false
	 * if nothing changed.
	 */
	private change(canvas: InternalCanvas, edit: (data: CanvasData) => CanvasData, roots?: string[], how: { amend?: boolean } = {}): boolean {
		if (!how.amend) settleHistory(canvas);
		const data = readData(canvas);
		const changed = prepare(data, edit, this.styleOptions());
		// Styles change how big text renders, so decorate before measuring.
		this.decorator.decorate(canvas, changed);
		const sizes = this.sizer.sizes(canvas, treeNodeIds(changed, roots));
		const laid = place(changed, { roots, sizes, spacing: this.spacing() });
		const patch = diffCanvas(data, laid);
		if (isEmptyPatch(patch)) return false;
		if (how.amend) amendLatestStep(canvas, patch);
		else applyPatch(canvas, patch);
		return true;
	}

	/**
	 * Pasting a Markdown bulleted list onto a selected mind-map node adds it as a subtree there
	 * (proposal 4.4). Any other paste, or a paste into text being edited, is left to Obsidian.
	 */
	private readonly onPaste = (event: ClipboardEvent): void => {
		const canvas = this.editableMindmap();
		if (!canvas) return;
		const target = event.target instanceof Element ? event.target : null;
		if (target?.closest("input, textarea, [contenteditable=''], [contenteditable='true']")) return;
		if (target && !canvas.wrapperEl.contains(target) && target !== target.ownerDocument.body) return;
		const node = this.controller.target(canvas);
		if (!node || node.isEditing) return;
		const items = parseOutline(event.clipboardData?.getData("text/plain") ?? "");
		if (!items) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		void this.pasteOutline(canvas, node.id, items);
	};

	/**
	 * Find the vault files that the outline's embeds name, as Obsidian resolves links from the
	 * canvas, with each image's pixel size so its file node gets the image's shape.
	 */
	private async embedResolver(source: string, items: OutlineItem[]): Promise<EmbedResolver> {
		const found = new Map<string, ResolvedEmbed>();
		const visit = async (item: OutlineItem): Promise<void> => {
			const embed = parseEmbed(item.text);
			if (embed && !found.has(embed.link)) {
				const file = this.app.metadataCache.getFirstLinkpathDest(embed.link, source);
				if (file) {
					let natural: ResolvedEmbed["natural"];
					if (isImagePath(file.path)) {
						try {
							natural = imageSize(new Uint8Array(await this.app.vault.readBinary(file))) ?? undefined;
						} catch {
							natural = undefined;
						}
					}
					found.set(embed.link, natural ? { path: file.path, natural } : { path: file.path });
				}
			}
			for (const child of item.children) await visit(child);
		};
		for (const item of items) await visit(item);
		return (embed) => found.get(embed.link) ?? null;
	}

	/** Add an outline under a node as one undo step, then fit the new nodes to their text. */
	private async pasteOutline(canvas: InternalCanvas, parentId: string, items: OutlineItem[]): Promise<void> {
		const resolveEmbed = await this.embedResolver(canvas.view.file?.path ?? "", items);
		if (!canvas.nodes.has(parentId)) return;
		const before = new Set(canvas.nodes.keys());
		const root = buildForest(readData(canvas)).nodes.get(parentId)?.root;
		let focus: string | null = null;
		const changed = this.change(
			canvas,
			(d) => {
				const result = pasteOutline(normalize(d).data, parentId, items, { resolveEmbed });
				focus = result.focus;
				return result.data;
			},
			root === undefined ? undefined : [root],
		);
		if (!changed) return;
		this.autoLayout.refitSoon(canvas, [...canvas.nodes.keys()].filter((id) => !before.has(id)));
		if (focus !== null) focusNode(canvas, focus, false);
	}

	private registerOutlineCommands(): void {
		this.addCommand({
			id: "copy-outline",
			name: "Copy selected subtree as Markdown outline",
			checkCallback: (checking) => {
				const canvas = activeCanvas(this.app);
				const node = canvas && isMindmapCanvas(canvas) ? this.controller.target(canvas) : null;
				if (!canvas || !node) return false;
				if (!checking) {
					const text = subtreeOutline(readData(canvas), node.id);
					navigator.clipboard.writeText(text).then(
						() => new Notice(`Copied ${text.split("\n").filter((l) => /^\t*- /.test(l)).length} items as an outline.`),
						() => new Notice("Couldn't copy to the clipboard."),
					);
				}
				return true;
			},
		});
		this.addCommand({
			id: "paste-outline",
			name: "Paste Markdown outline under selected node",
			checkCallback: (checking) => {
				const canvas = this.editableMindmap();
				const node = canvas && this.controller.target(canvas);
				if (!canvas || !node) return false;
				if (!checking) {
					navigator.clipboard.readText().then(
						(text) => {
							const items = parseOutline(text);
							if (items) void this.pasteOutline(canvas, node.id, items);
							else new Notice("The clipboard doesn't hold a bulleted list.");
						},
						() => new Notice("Couldn't read the clipboard."),
					);
				}
				return true;
			},
		});
		this.addCommand({
			id: "export-outline",
			name: "Export mind map to a note",
			checkCallback: (checking) => {
				const canvas = activeCanvas(this.app);
				if (!canvas || !isMindmapCanvas(canvas) || !canvas.view.file) return false;
				if (!checking) void this.exportOutline(canvas.view.file.path, canvasOutline(readData(canvas)));
				return true;
			},
		});
		this.addCommand({
			id: "export-opml",
			name: "Export mind map as OPML",
			checkCallback: (checking) => {
				const canvas = activeCanvas(this.app);
				const file = canvas?.view.file;
				if (!canvas || !isMindmapCanvas(canvas) || !file) return false;
				if (!checking) void this.exportOpml(file.path, canvasOpml(readData(canvas), { title: file.path.replace(/^.*\//, "").replace(/\.canvas$/, "") }));
				return true;
			},
		});
	}

	/** A path next to the canvas, named after it, with the extension, that no file has yet. */
	private freePath(canvasPath: string, extension: string): string {
		const base = canvasPath.replace(/\.canvas$/, "");
		let path = normalizePath(`${base}.${extension}`);
		for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${base} ${i}.${extension}`);
		return path;
	}

	/** Write the outline to a new note next to the canvas, named after it, and open it in a new tab. */
	private async exportOutline(canvasPath: string, outline: string): Promise<void> {
		const file = await this.app.vault.create(this.freePath(canvasPath, "md"), `${outline}\n`);
		await this.app.workspace.getLeaf("tab").openFile(file, { active: true });
	}

	/** Write the OPML next to the canvas, named after it. Obsidian can't open it, so say where it went. */
	private async exportOpml(canvasPath: string, opml: string): Promise<void> {
		const path = this.freePath(canvasPath, "opml");
		try {
			await this.app.vault.create(path, opml);
			new Notice(`Exported the mind map to ${path}.`);
		} catch (error) {
			new Notice(`Couldn't export the mind map: ${(error as Error).message}`);
		}
	}

	private registerLayoutCommands(): void {
		this.addCommand({
			id: "change-layout",
			name: "Change layout of this mind map",
			checkCallback: (checking) => {
				const canvas = this.editableMindmap();
				if (!canvas) return false;
				if (!checking) {
					const current = layoutOf(readData(canvas));
					new LayoutPicker(this.app, current, (layout) => {
						this.change(canvas, (d) => setLayout(normalize(d).data, layout).data);
					}).open();
				}
				return true;
			},
		});
		this.addCommand({
			id: "change-tree-layout",
			name: "Change layout of the selected tree",
			checkCallback: (checking) => {
				const canvas = this.editableMindmap();
				const node = canvas && selectedNode(canvas);
				if (!canvas || !node) return false;
				const tree = buildForest(readData(canvas)).nodes.get(node.id);
				if (!tree) return false;
				if (!checking) {
					new LayoutPicker(this.app, tree.layout, (layout: LayoutMode) => {
						this.change(canvas, (d) => setLayout(normalize(d).data, layout, { root: tree.root }).data, [tree.root]);
					}).open();
				}
				return true;
			},
		});
		this.addCommand({
			id: "layout-canvas",
			name: "Lay out every tree in this mind map",
			checkCallback: (checking) => {
				const canvas = this.editableMindmap();
				if (!canvas) return false;
				if (!checking) this.change(canvas, (d) => normalize(d).data);
				return true;
			},
		});
		this.addCommand({
			id: "unpin-and-layout",
			name: "Unpin every node and lay out this mind map",
			checkCallback: (checking) => {
				const canvas = this.editableMindmap();
				if (!canvas) return false;
				if (!checking) this.change(canvas, (d) => unpinAll(normalize(d).data).data);
				return true;
			},
		});
	}

	private themes(): readonly Theme[] {
		return BUILTIN_THEMES;
	}

	private readonly panelHost = {
		canvas: (): InternalCanvas | null => {
			const view = this.lastCanvasLeaf?.view as { canvas?: InternalCanvas } | undefined;
			const canvas = view?.canvas ?? activeCanvas(this.app);
			return canvas && !canvas.readonly && isMindmapCanvas(canvas) ? canvas : null;
		},
		themes: () => this.themes(),
		styleOptions: () => this.styleOptions(),
		change: (canvas: InternalCanvas, edit: (data: CanvasData) => CanvasData) => void this.change(canvas, edit),
	};

	/** Refresh open style panels on the next frame (selection and data change in bursts). */
	private refreshPanelSoon(): void {
		if (this.panelRefresh) return;
		this.panelRefresh = window.requestAnimationFrame(() => {
			this.panelRefresh = 0;
			for (const leaf of this.app.workspace.getLeavesOfType(STYLE_PANEL_VIEW)) (leaf.view as StylePanel).refresh();
			this.toolbars.update(openCanvases(this.app));
		});
	}

	private registerStyleCommands(): void {
		this.addCommand({
			id: "change-theme",
			name: "Change theme of this mind map",
			checkCallback: (checking) => {
				const canvas = this.editableMindmap();
				if (!canvas) return false;
				if (!checking) {
					const current = themeOf(readData(canvas), this.styleOptions()).id;
					new ThemePicker(this.app, this.themes(), current, (theme) => this.change(canvas, (d) => setTheme(d, theme.id))).open();
				}
				return true;
			},
		});
		this.addCommand({
			id: "open-style-panel",
			name: "Open style panel",
			callback: () => void this.openStylePanel(),
		});
	}

	private async openStylePanel(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(STYLE_PANEL_VIEW)[0];
		const leaf = existing ?? this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		if (!existing) await leaf.setViewState({ type: STYLE_PANEL_VIEW, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	/**
	 * A mind map of a note, next to it: a branch for each heading linking back to its section, with
	 * the section's lists under it. Written with estimated sizes, as the command-line tool writes
	 * one, so the map is fitted to its text when it opens.
	 */
	private async createFromNote(note: TFile): Promise<void> {
		const path = this.freePath(note.path.replace(/\.md$/i, ".canvas"), "canvas");
		const top = noteOutline(await this.app.vault.cachedRead(note), this.app.metadataCache.fileToLinktext(note, path, true));
		if (top.children.length === 0) {
			new Notice("This note has nothing to make branches from: no headings (besides a title) and no bulleted lists.");
			return;
		}
		// Embeds are found as the note finds them.
		const resolveEmbed = await this.embedResolver(note.path, top.children);
		const made = newMindmap({ text: top.text, layout: this.settings.defaultLayout });
		const data = commit(
			made.data,
			(d) => pasteOutline(setTheme(d, this.settings.defaultTheme), made.focus as string, top.children, { resolveEmbed }).data,
			{ estimated: true, sizes: (d, ids) => estimateSizes(d, ids), style: this.styleOptions(), spacing: this.spacing() },
		);
		const file = await this.app.vault.create(path, JSON.stringify(data, null, "\t"));
		await this.app.workspace.getLeaf("tab").openFile(file, { active: true });
	}

	private async createMindmap(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		const folder = this.app.fileManager.getNewFileParent(active?.path ?? "");
		const base = folder.isRoot() ? "" : `${folder.path}/`;
		let path = normalizePath(`${base}Mind map.canvas`);
		for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${base}Mind map ${i}.canvas`);

		const created = newMindmap({ layout: this.settings.defaultLayout });
		const data = restyle(setTheme(created.data, this.settings.defaultTheme), this.styleOptions());
		const focus = created.focus;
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
		const plain = readData(canvas);
		const result = convertToMindmap(plain, { layout: this.settings.defaultLayout });
		if (!result.ok) {
			const shown = result.issues.slice(0, 3).map((i) => `• ${i.message}`);
			const more = result.issues.length > 3 ? [`…and ${result.issues.length - 3} more.`] : [];
			new Notice(["This canvas isn't a clean set of trees, so it can't be converted:", ...shown, ...more].join("\n"), 10000);
			return;
		}
		// Converted and laid out once, as one undo step.
		// The canvas's own colours are kept as overrides: adopt them against the converted tree.
		const options = this.styleOptions();
		const themed = setTheme(result.data, themeOf(result.data, options).id);
		this.change(canvas, () => adoptColors(themed, options));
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
