// Phase 0 spike: verify the undocumented Obsidian canvas behaviours the
// canvas-mindmap plugin depends on. Throwaway code: favour observability over
// structure. Every experiment is reachable from `window.mmSpike` so it can be
// driven with `obsidian eval` and its results read back as JSON.
import { ItemView, Notice, Plugin, TFile } from "obsidian";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyObj = any;

interface KeyRecord {
	key: string;
	shift: boolean;
	trusted: boolean;
	targetClass: string;
	selected: number;
	editing: boolean | null;
	handled: string | null;
	reachedBubble: boolean;
}

const GAP_X = 80;
const GAP_Y = 20;
const NODE_W = 160;
const NODE_H = 50;

export default class MindmapSpike extends Plugin {
	keyLog: KeyRecord[] = [];
	opLog: string[] = [];
	mindmapPaths = new Set<string>();

	async onload() {
		(window as AnyObj).mmSpike = this;

		// Capture phase on window: the earliest point a page script can see a
		// key event. If Obsidian also listens here, registration order decides.
		this.registerDomEvent(window, "keydown", (e) => this.onKeyCapture(e), { capture: true });
		// Bubble phase on document: tells us whether the event survived.
		this.registerDomEvent(document, "keydown", (e) => {
			const last = this.keyLog[this.keyLog.length - 1];
			if (last && last.key === e.key) last.reachedBubble = true;
		});

		this.registerEvent(this.app.workspace.on("file-open", (f) => f && this.refreshMindmapFlag(f)));
		const active = this.app.workspace.getActiveFile();
		if (active) await this.refreshMindmapFlag(active);

		this.addCommand({ id: "add-child", name: "Add child node", callback: () => this.withSelected((c, n) => this.createChild(c, n)) });
		this.addCommand({ id: "add-sibling", name: "Add sibling node", callback: () => this.withSelected((c, n) => this.createSibling(c, n)) });
		this.addCommand({ id: "introspect", name: "Log canvas internals", callback: () => console.log(this.introspect()) });
	}

	onunload() {
		delete (window as AnyObj).mmSpike;
	}

	// ---------------------------------------------------------------- access

	/**
	 * The active canvas. Keyboard handling requires the canvas to be the active
	 * view; experiments driven from `obsidian eval` pass allowRecent, because
	 * focus may be elsewhere (e.g. the file explorer) when they run.
	 */
	getCanvas(allowRecent = false): AnyObj | null {
		const isCanvas = (v: AnyObj) => v?.getViewType?.() === "canvas";
		let view = this.app.workspace.getActiveViewOfType(ItemView) as AnyObj;
		if (!isCanvas(view) && allowRecent) view = this.app.workspace.getMostRecentLeaf()?.view;
		return isCanvas(view) ? view.canvas : null;
	}

	async refreshMindmapFlag(file: TFile) {
		if (file.extension !== "canvas") return;
		try {
			const json = JSON.parse(await this.app.vault.read(file));
			if (json.mindmap) this.mindmapPaths.add(file.path);
			else this.mindmapPaths.delete(file.path);
		} catch {
			this.mindmapPaths.delete(file.path);
		}
	}

	isMindmapCanvas(canvas: AnyObj): boolean {
		const path = canvas?.view?.file?.path;
		return !!path && this.mindmapPaths.has(path);
	}

	selectedNode(canvas: AnyObj): AnyObj | null {
		const sel = canvas.selection as Set<AnyObj>;
		if (!sel || sel.size !== 1) return null;
		const item = sel.values().next().value;
		// Edges are selectable too; nodes have x/width, edges have from/to.
		return item && "width" in item ? item : null;
	}

	withSelected(fn: (canvas: AnyObj, node: AnyObj) => void) {
		const canvas = this.getCanvas();
		const node = canvas && this.selectedNode(canvas);
		if (!canvas || !node) return new Notice("Select one node on a canvas first");
		fn(canvas, node);
	}

	// -------------------------------------------------------------- keyboard

	onKeyCapture(e: KeyboardEvent) {
		if (e.key !== "Tab" && e.key !== "Enter") return;
		const canvas = this.getCanvas();
		if (!canvas) return;
		const node = this.selectedNode(canvas);
		const rec: KeyRecord = {
			key: e.key,
			shift: e.shiftKey,
			trusted: e.isTrusted,
			targetClass: (e.target as HTMLElement)?.className?.toString().slice(0, 80) ?? "",
			selected: canvas.selection?.size ?? 0,
			editing: node ? !!node.isEditing : null,
			handled: null,
			reachedBubble: false,
		};
		this.keyLog.push(rec);
		if (this.keyLog.length > 50) this.keyLog.shift();

		if (!node || !this.isMindmapCanvas(canvas) || e.isComposing) return;
		if (e.key === "Enter" && e.shiftKey) return; // newline while editing, or nothing
		if (e.key === "Tab" && e.shiftKey) return; // promote: out of scope for the spike
		if (e.key === "Enter" && !node.isEditing && (e.metaKey || e.ctrlKey)) return;

		e.preventDefault();
		e.stopImmediatePropagation();
		if (node.isEditing) this.stopEditing(canvas, node);
		rec.handled = e.key === "Tab" ? "child" : "sibling";
		if (e.key === "Tab") this.createChild(canvas, node);
		else this.createSibling(canvas, node);
	}

	stopEditing(canvas: AnyObj, node: AnyObj) {
		// Commit the text editor before restructuring, so the typed text is saved.
		if (typeof node.blur === "function") node.blur();
		else if (typeof canvas.deselectAll === "function") canvas.deselectAll();
	}

	// ------------------------------------------------------------ operations

	/** Tree edges whose fromNode is this node, in sibling order. */
	children(canvas: AnyObj, parentId: string): AnyObj[] {
		const data = canvas.getData();
		const ids = data.edges.filter((e: AnyObj) => e.fromNode === parentId).map((e: AnyObj) => e.toNode);
		return data.nodes.filter((n: AnyObj) => ids.includes(n.id)).sort((a: AnyObj, b: AnyObj) => a.y - b.y);
	}

	parentId(canvas: AnyObj, childId: string): string | null {
		const edge = canvas.getData().edges.find((e: AnyObj) => e.toNode === childId);
		return edge ? edge.fromNode : null;
	}

	createChild(canvas: AnyObj, parent: AnyObj): string {
		const kids = this.children(canvas, parent.id);
		const below = kids[kids.length - 1];
		const x = parent.x + parent.width + GAP_X;
		const y = below ? below.y + below.height + GAP_Y : parent.y + (parent.height - NODE_H) / 2;
		return this.insertConnected(canvas, parent.id, x, y, kids.length);
	}

	createSibling(canvas: AnyObj, node: AnyObj): string {
		const pid = this.parentId(canvas, node.id);
		if (!pid) return this.createChild(canvas, node); // root: Enter makes a child
		const order = this.children(canvas, pid).length;
		return this.insertConnected(canvas, pid, node.x, node.y + node.height + GAP_Y, order);
	}

	/**
	 * The data-level path the real plugin would use: build plain JSON Canvas
	 * objects (with `mindmap` extension keys) and hand them to importData,
	 * then select the new node and start editing it.
	 */
	insertConnected(canvas: AnyObj, parentId: string, x: number, y: number, order: number): string {
		const id = randomId();
		const nodeData = {
			id, type: "text", text: "", x: Math.round(x), y: Math.round(y), width: NODE_W, height: NODE_H,
			mindmap: { order, side: "right" },
		};
		const edgeData = {
			id: randomId(), fromNode: parentId, fromSide: "right", toNode: id, toSide: "left", toEnd: "none",
			mindmap: { tree: true },
		};
		const historyBefore = historyLength(canvas);
		// importData upserts by id; clear=false keeps everything else.
		canvas.importData({ nodes: [nodeData], edges: [edgeData] }, false);
		// requestSave() refreshes canvas.data and calls the debounced
		// requestPushHistory, which records exactly one undo entry. Calling
		// pushHistory as well would record a duplicate and break undo.
		canvas.requestSave();
		const node = canvas.nodes.get(id);
		this.opLog.push(`insert ${id} under ${parentId}: node=${!!node} history ${historyBefore}->${historyLength(canvas)}`);
		if (node) {
			canvas.selectOnly(node);
			canvas.panIntoView?.(node.getBBox?.());
			// Defer: starting the editor in the same tick as the import can lose focus.
			window.setTimeout(() => node.startEditing?.(), 0);
		}
		return id;
	}

	// ----------------------------------------------------------- experiments

	/** Method and field names of the canvas, a node and an edge. */
	introspect() {
		const canvas = this.getCanvas(true);
		if (!canvas) return { error: "no active canvas" };
		const node = canvas.nodes.values().next().value;
		const edge = canvas.edges.values().next().value;
		return {
			canvas: methodsAndFields(canvas),
			node: node ? methodsAndFields(node) : null,
			edge: edge ? methodsAndFields(edge) : null,
			history: canvas.history ? Object.keys(canvas.history) : null,
		};
	}

	/** Does `mindmap` extension data survive Obsidian's own save? */
	async persistenceCheck() {
		const canvas = this.getCanvas(true);
		if (!canvas) return { error: "no active canvas" };
		const file: TFile = canvas.view.file;
		// Nudge a node through Obsidian's normal edit path and force a save.
		const node = canvas.nodes.get("a") ?? canvas.nodes.values().next().value;
		node.moveTo({ x: node.x + 1, y: node.y });
		node.moveTo({ x: node.x - 1, y: node.y });
		canvas.requestSave();
		await sleep(2500); // requestSave is debounced
		const json = JSON.parse(await this.app.vault.read(file));
		return {
			topLevel: json.mindmap ?? null,
			nodes: json.nodes.map((n: AnyObj) => ({ id: n.id, mindmap: n.mindmap ?? null })),
			edges: json.edges.map((e: AnyObj) => ({ id: e.id, mindmap: e.mindmap ?? null })),
			inMemoryNodeKeys: node.unknownData ? Object.keys(node.unknownData) : null,
		};
	}

	/** Add a child, then undo once: is the whole operation one undo step? */
	async undoCheck() {
		const canvas = this.getCanvas(true);
		if (!canvas) return { error: "no active canvas" };
		const root = canvas.nodes.get("root");
		const before = canvas.getData();
		const id = this.createChild(canvas, root);
		await sleep(1500); // let the debounced requestPushHistory fire
		const afterAdd = canvas.getData();
		canvas.undo();
		await sleep(300);
		const afterUndo = canvas.getData();
		return {
			added: id,
			nodes: [before.nodes.length, afterAdd.nodes.length, afterUndo.nodes.length],
			edges: [before.edges.length, afterAdd.edges.length, afterUndo.edges.length],
			oneStepUndo: afterUndo.nodes.length === before.nodes.length && afterUndo.edges.length === before.edges.length,
		};
	}

	reset() {
		this.keyLog = [];
		this.opLog = [];
	}
}

function randomId(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
}

function historyLength(canvas: AnyObj): string {
	const h = canvas.history;
	return h ? `${h.current ?? "?"}/${h.data?.length ?? "?"}` : "none";
}

function methodsAndFields(obj: AnyObj) {
	const methods = new Set<string>();
	for (let p = Object.getPrototypeOf(obj); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
		for (const k of Object.getOwnPropertyNames(p)) if (k !== "constructor") methods.add(k);
	}
	return { methods: [...methods].sort(), fields: Object.keys(obj).sort() };
}

function sleep(ms: number) {
	return new Promise((r) => window.setTimeout(r, ms));
}
