// Installed into the running Obsidian renderer by run.mjs (via `obsidian eval`). Sends real key
// events through the Chrome DevTools Protocol, so they go through Chromium's input pipeline and
// reach the page exactly as typed keys would, and reads back the canvas state.
(() => {
	const remote = require("@electron/remote");
	const dbg = remote.getCurrentWebContents().debugger;
	if (!dbg.isAttached()) dbg.attach("1.3");

	/**
	 * Make the page behave as if its window had focus, and keep it rendering while covered by other
	 * windows, so the run doesn't depend on what else is on screen. `end()` undoes both.
	 */
	let throttled = null;
	async function begin() {
		const wc = remote.getCurrentWebContents();
		if (throttled === null) throttled = wc.getBackgroundThrottling();
		wc.setBackgroundThrottling(false);
		await dbg.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
	}
	async function end() {
		const wc = remote.getCurrentWebContents();
		if (throttled !== null) wc.setBackgroundThrottling(throttled);
		throttled = null;
		await dbg.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: false });
	}

	const KEYS = {
		Tab: { code: "Tab", vk: 9 },
		Enter: { code: "Enter", vk: 13, text: "\r" },
		Escape: { code: "Escape", vk: 27 },
		Backspace: { code: "Backspace", vk: 8 },
		Delete: { code: "Delete", vk: 46 },
		" ": { code: "Space", vk: 32, text: " " },
		F2: { code: "F2", vk: 113 },
		ArrowUp: { code: "ArrowUp", vk: 38 },
		ArrowDown: { code: "ArrowDown", vk: 40 },
		ArrowLeft: { code: "ArrowLeft", vk: 37 },
		ArrowRight: { code: "ArrowRight", vk: 39 },
		".": { code: "Period", vk: 190, text: "." },
		d: { code: "KeyD", vk: 68, text: "d" },
		z: { code: "KeyZ", vk: 90, text: "z" },
		l: { code: "KeyL", vk: 76, text: "l" },
	};
	const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

	async function key(name, mods = []) {
		const k = KEYS[name];
		if (!k) throw new Error(`Unknown key ${name}`);
		const modifiers = mods.reduce((m, x) => m | MOD[x], 0);
		const base = { key: name, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers };
		const withText = k.text && !(modifiers & (MOD.meta | MOD.ctrl)) ? { text: k.text, unmodifiedText: k.text } : {};
		await dbg.sendCommand("Input.dispatchKeyEvent", { type: withText.text ? "keyDown" : "rawKeyDown", ...base, ...withText });
		await dbg.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...base });
		await sleep(120);
	}

	async function type(text) {
		await dbg.sendCommand("Input.insertText", { text });
		await sleep(80);
	}

	function canvas() {
		const view = app.workspace.activeLeaf?.view;
		return view?.getViewType() === "canvas" ? view.canvas : null;
	}

	function state() {
		const c = canvas();
		if (!c) return { error: "no active canvas" };
		const data = c.getData();
		const sel = [...c.selection];
		return {
			file: c.view.file?.path,
			selected: sel.length === 1 ? sel[0].id : null,
			selectedText: sel.length === 1 ? sel[0].text : null,
			editing: sel.length === 1 ? !!sel[0].isEditing : null,
			history: `${c.history.current}/${c.history.data.length}`,
			activeEl: document.activeElement?.className?.toString().slice(0, 60),
			nodes: data.nodes.map((n) => ({ id: n.id, text: n.text, x: n.x, y: n.y, mindmap: n.mindmap })),
			edges: data.edges.map((e) => ({ id: e.id, from: e.fromNode, to: e.toNode, fromSide: e.fromSide, toSide: e.toSide, toEnd: e.toEnd, mindmap: e.mindmap })),
			top: data.mindmap,
		};
	}

	/** The tree as an indented outline of node texts. */
	function outline() {
		const s = state();
		if (s.error) return s.error;
		const byId = new Map(s.nodes.map((n) => [n.id, n]));
		const kids = new Map();
		const hasParent = new Set();
		for (const e of s.edges) {
			if (e.mindmap?.tree === false) continue;
			if (!kids.has(e.from)) kids.set(e.from, []);
			kids.get(e.from).push(e.to);
			hasParent.add(e.to);
		}
		for (const list of kids.values()) list.sort((a, b) => (byId.get(a).mindmap?.order ?? 0) - (byId.get(b).mindmap?.order ?? 0));
		const lines = [];
		const walk = (id, depth) => {
			const n = byId.get(id);
			const side = depth === 1 && n.mindmap?.side === "left" ? " <" : "";
			lines.push("  ".repeat(depth) + (n.text || "(empty)") + side);
			for (const k of kids.get(id) ?? []) walk(k, depth + 1);
		};
		for (const n of s.nodes) if (!hasParent.has(n.id)) walk(n.id, 0);
		return lines.join("\n");
	}

	/** Node boxes by text (texts must be unique), straight from the canvas data. */
	function boxes() {
		const out = {};
		for (const n of canvas().getData().nodes) out[n.text || n.id] = { id: n.id, x: n.x, y: n.y, width: n.width, height: n.height, mindmap: n.mindmap };
		return out;
	}

	/** Pairs of nodes whose boxes overlap. */
	function overlaps() {
		const list = Object.entries(boxes());
		const out = [];
		for (let i = 0; i < list.length; i++) {
			for (let j = i + 1; j < list.length; j++) {
				const [an, a] = list[i];
				const [bn, b] = list[j];
				if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) out.push(`${an} / ${bn}`);
			}
		}
		return out;
	}

	/** Wait until a node is being edited and its editor (an iframe) has keyboard focus. */
	async function editorReady(timeout = 3000) {
		const start = performance.now();
		while (performance.now() - start < timeout) {
			const sel = [...(canvas()?.selection ?? [])];
			const el = document.activeElement;
			if (sel.length === 1 && sel[0].isEditing && el?.tagName === "IFRAME") return true;
			await sleep(20);
		}
		return false;
	}

	/** A point on a node's element, in client coordinates: `fx`, `fy` are fractions of its box. */
	function pointOn(text, fx = 0.5, fy = 0.5) {
		const node = [...canvas().nodes.values()].find((n) => n.text === text);
		if (!node) throw new Error(`No node "${text}"`);
		const r = node.nodeEl.getBoundingClientRect();
		return { x: r.left + r.width * fx, y: r.top + r.height * fy };
	}

	/**
	 * Drag with the mouse from one client point to another, in steps, as a hand would. `during`
	 * runs just before the button is released, to look at the page mid-drag.
	 */
	async function drag(from, to, mods = [], during = null) {
		const modifiers = mods.reduce((m, x) => m | MOD[x], 0);
		const mouse = (type, p, extra = {}) => dbg.sendCommand("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, modifiers, pointerType: "mouse", ...extra });
		await mouse("mouseMoved", from);
		await mouse("mousePressed", from, { button: "left", buttons: 1, clickCount: 1 });
		await sleep(50);
		const steps = 12;
		for (let i = 1; i <= steps; i++) {
			const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
			await mouse("mouseMoved", p, { button: "left", buttons: 1 });
			await sleep(16);
		}
		const seen = during ? during() : undefined;
		await mouse("mouseReleased", to, { button: "left", buttons: 0, clickCount: 1 });
		await sleep(400);
		return seen;
	}

	/**
	 * The centre of one of a node's connection points (top, right, bottom, left). The canvas draws
	 * them in one shared overlay for the node under the mouse, so hover the node first.
	 */
	async function connectionPoint(text, side) {
		const p = pointOn(text);
		await dbg.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, pointerType: "mouse" });
		await sleep(150);
		const el = canvas().wrapperEl.querySelector(`.canvas-node-connection-point[data-side="${side}"]`);
		if (!el) throw new Error(`No ${side} connection point on "${text}"`);
		const r = el.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}

	window.mmE2E = { key, type, state, outline, sleep, canvas, editorReady, begin, end, boxes, overlaps, pointOn, drag, connectionPoint };
	return "driver installed";
})();
