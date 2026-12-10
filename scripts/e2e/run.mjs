#!/usr/bin/env node
// End-to-end check of phase 2's exit criterion in the running app: build a 3-level mind map
// entirely from the keyboard. Needs Obsidian running with test-vault open and the plugin built
// (`npm run build`). Keys are real key events sent through the Chrome DevTools Protocol.
//
//   node scripts/e2e/run.mjs
//   node scripts/e2e/run.mjs --calibrate   # only record test/fixtures/measured-sizes.json
//
// The Obsidian window doesn't need to be in front: for the run, background throttling is switched
// off (so the canvas keeps rendering while covered) and focus is emulated; both are restored after.
// Files the run creates are deleted at the end, pass or fail. Pass --keep to keep the mind map.

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function evalInApp(code, timeout = 60000) {
	const out = execFileSync("obsidian", ["vault=test-vault", "eval", `code=${code}`], { encoding: "utf8", timeout });
	const value = out.trim().replace(/^=> /, "");
	if (value.startsWith("Error")) throw new Error(value);
	return value;
}

// The vault open in Obsidian, which is not this checkout's test-vault when run from a git worktree.
const vaultDir = evalInApp("app.vault.adapter.basePath");

execFileSync("obsidian", ["vault=test-vault", "plugin:reload", "id=canvas-map"], { encoding: "utf8", timeout: 30000 });
evalInApp(readFileSync(join(here, "driver.js"), "utf8"));

const listFiles = () => JSON.parse(evalInApp("JSON.stringify(app.vault.getFiles().map((f) => f.path))"));
const filesBefore = new Set(listFiles());
/** Delete files created during the run (except `keep`), closing any leaf showing them. */
function cleanUp(keep = []) {
	const created = listFiles().filter((p) => !filesBefore.has(p) && !keep.includes(p));
	if (created.length === 0) return;
	evalInApp(`(async () => {
		for (const path of ${JSON.stringify(created)}) {
			for (const leaf of app.workspace.getLeavesOfType("canvas")) if (leaf.view.file?.path === path) leaf.detach();
			const f = app.vault.getAbstractFileByPath(path);
			if (f) await app.vault.delete(f);
		}
		return "cleaned";
	})()`);
}

// Size estimation (the command-line tool has no renderer) is checked against what Obsidian measures:
// a fixed set of labels, each as a root, a main branch, a sub-branch and a leaf of the classic theme.
const LABELS = [
	"Plan",
	"A",
	"",
	"Research",
	"Marketing and sales",
	"User interviews",
	"Q3 budget: $12,500 (draft)",
	"WWW MMM",
	"illicit filling",
	"NASA API ROADMAP",
	"Interviews with a long title that has to wrap onto a second line in its node",
	"Compare the three pricing options against what current customers already pay, then decide which one to test first and who will own the experiment",
	"Short line\nand a rather longer second line",
	"One\nTwo\nThree",
	"First paragraph\n\nSecond paragraph",
	"**Bold decision**",
	"Ship **the beta** by Friday",
	"See [the spec](https://jsoncanvas.org/spec/1.0/)",
	"[[Weekly review|Review notes]]",
	"[[Project plan]]",
	"Run `npm run check` first",
	"https://github.com/obsidianmd/obsidian-releases/blob/master/community-plugins.json",
	"# Goals",
	"- reach 100 users\n- keep churn low",
	"Café déjà vu: naïve résumé",
	"東京の旅行計画と予算の確認",
	"Launch 🚀 party 🎉",
];

function calibrate() {
	const ROLES = ["root", "main", "sub", "leaf"];
	const nodes = [];
	const edges = [];
	LABELS.forEach((text, i) => {
		ROLES.forEach((role, depth) => {
			const mindmapKey = depth === 0 ? { role: "root" } : { order: 0 };
			nodes.push({ id: `${i}-${role}`, type: "text", text, x: depth * 460, y: i * 700, width: 360, height: 60, mindmap: mindmapKey });
			if (depth > 0) edges.push({ id: `${i}-e${depth}`, fromNode: `${i}-${ROLES[depth - 1]}`, toNode: `${i}-${role}`, mindmap: { tree: true } });
		});
	});
	const canvasFile = JSON.stringify({ mindmap: { version: 1, layout: "right", theme: "classic" }, nodes, edges });
	const result = JSON.parse(evalInApp(`(async () => {
		const { sleep, canvas } = mmE2E;
		await mmE2E.begin();
		const plugin = app.plugins.plugins["canvas-map"];
		const saved = { maxNodeWidth: plugin.settings.maxNodeWidth, autoFit: plugin.settings.autoFit };
		Object.assign(plugin.settings, { maxNodeWidth: 360, autoFit: true });
		try {
			const file = await app.vault.create("E2E calibrate.canvas", ${JSON.stringify(canvasFile)});
			await app.workspace.getLeaf(false).openFile(file, { active: true });
			await sleep(1000);
			const c = canvas();
			const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			const rendered = (n) => { const r = n.child?.previewMode?.renderer; return !!r && r.lastText === r.text && !r.rendered && n.isContentMounted; };
			const samples = [];
			let font = "";
			for (let i = 0; i < ${LABELS.length}; i++) {
				const chain = ${JSON.stringify(ROLES)}.map((role) => c.nodes.get(i + "-" + role));
				const boxes = chain.map((n) => n.getBBox());
				c.zoomToBbox({ minX: boxes[0].minX, minY: boxes[0].minY, maxX: boxes[3].maxX, maxY: boxes[0].maxY });
				for (let tries = 0; tries < 100 && !chain.every(rendered); tries++) await sleep(30);
				await frame(); await sleep(60);
				if (!chain.every(rendered)) throw new Error("not rendered: label " + i);
				plugin.decorator.decorate(c);
				plugin.sizer.clear();
				const sizes = plugin.sizer.sizes(c, chain.map((n) => n.id));
				if (sizes.size !== 4) throw new Error("not measured: label " + i);
				chain.forEach((n, depth) => samples.push({ label: i, role: ${JSON.stringify(ROLES)}[depth], ...sizes.get(n.id) }));
				font ||= getComputedStyle(chain[0].nodeEl.querySelector(".markdown-rendered")).fontFamily;
			}
			return JSON.stringify({ ok: true, samples, font, version: require("electron").ipcRenderer.sendSync("version") });
		} catch (e) {
			return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
		} finally {
			Object.assign(plugin.settings, saved);
			plugin.sizer.clear();
			await mmE2E.end();
		}
	})()`, 180000));
	if (!result.ok) {
		console.error(result.error);
		return false;
	}
	const fixture = {
		obsidian: result.version,
		font: result.font,
		theme: "classic",
		minWidth: 40,
		maxWidth: 360,
		labels: LABELS,
		samples: result.samples,
	};
	const lines = fixture.samples.map((sample) => `\t\t${JSON.stringify(sample)}`).join(",\n");
	const head = JSON.stringify({ ...fixture, samples: [] }, null, "\t").replace('"samples": []', () => `"samples": [\n${lines}\n\t]`);
	writeFileSync(join(here, "../../test/fixtures/measured-sizes.json"), `${head}\n`);
	console.log(`Recorded ${fixture.samples.length} measured sizes in test/fixtures/measured-sizes.json`);
	return true;
}

if (process.argv.includes("--calibrate")) {
	const ok = calibrate();
	cleanUp();
	process.exit(ok ? 0 : 1);
}

// A mind map made from a note: a branch per heading, each linking back to its section.
function noteChecks() {
	const note = "# E2E note\n\n- Intro point\n\nProse left out.\n\n## Places: Japan\n\n- Kyoto\n- Osaka\n\n## Budget\n";
	const r = JSON.parse(evalInApp(`(async () => {
		const { sleep, canvas } = mmE2E;
		await mmE2E.begin();
		try {
			const md = await app.vault.create("E2E note.md", ${JSON.stringify(note)});
			await app.workspace.getLeaf(false).openFile(md, { active: true });
			await sleep(300);
			const ran = app.commands.executeCommandById("canvas-map:mindmap-from-note");
			let c = null;
			for (let i = 0; i < 100 && !(c = canvas())?.view.file?.path.startsWith("E2E note"); i++) await sleep(50);
			// Wait for the plugin to fit the estimated nodes.
			for (let i = 0; i < 100 && c.getData().nodes.some((n) => n.mindmap?.estimated); i++) await sleep(50);
			await sleep(500);
			const data = c.getData();
			const file = c.view.file.path;
			const anchors = [...c.wrapperEl.querySelectorAll("a.internal-link")].map((a) => a.getAttribute("data-href"));
			const offered = !!app.commands.findCommand("canvas-map:mindmap-from-note").checkCallback(true);
			// Follow the ↗ link as Obsidian does, and see which line it opens at.
			const leaf = app.workspace.getLeaf("tab");
			await leaf.openFile(md, { eState: { subpath: "#Places Japan" } });
			await sleep(400);
			const line = leaf.view.editor?.getCursor().line ?? null;
			leaf.detach();
			// Close the map and let its last save land, so clean-up deletes it for good.
			c.view.leaf.detach();
			await sleep(800);
			return JSON.stringify({
				ok: true, ran, file, offered, line, anchors,
				texts: data.nodes.map((n) => n.text),
				estimated: data.nodes.filter((n) => n.mindmap?.estimated).length,
				edges: data.edges.length,
			});
		} catch (e) {
			return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
		} finally {
			await mmE2E.end();
		}
	})()`, 60000));
	if (!r.ok) return [["note: makes a mind map from a note", false, r.error]];
	return [
		["note: the command makes a map next to the note", r.ran === true && r.file === "E2E note.canvas", r],
		[
			"note: the root links to the note, each heading links to its section, lists go under them",
			["**[[E2E note]]**", "Intro point", "Places: Japan [[E2E note#Places Japan|↗]]", "Kyoto", "Osaka", "Budget [[E2E note#Budget|↗]]"].every((t) => r.texts.includes(t)) && r.texts.length === 6 && r.edges === 5,
			r.texts,
		],
		["note: the map is fitted to its text when it opens", r.estimated === 0, r.estimated],
		["note: the links render as internal links", r.anchors.includes("E2E note#Places Japan") && r.anchors.includes("E2E note"), r.anchors],
		["note: a section link opens the note at its heading", r.line === 6, r.line],
		["note: the command isn't offered with a canvas in front", r.offered === false, r.offered],
	];
}

if (process.argv.includes("--only=note")) {
	const results = noteChecks();
	for (const [name, pass, detail] of results) console.log(`${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : `\n      ${JSON.stringify(detail)}`}`);
	cleanUp();
	process.exit(results.every(([, pass]) => pass) ? 0 : 1);
}

const scenario = `(async () => {
	const { key, type, state, outline, sleep, editorReady } = mmE2E;
	await mmE2E.begin();
	const log = [];
	const snap = (label) => { const s = state(); log.push({ label, selected: s.selectedText, editing: s.editing, history: s.history }); return s; };
	try {
		app.commands.executeCommandById("canvas-map:new-mindmap");
		if (!(await editorReady())) throw new Error("the new map's root isn't being edited");
		const file = state().file;
		snap("new map");

		await type("Project");
		await key("Tab"); await type("Research");
		await key("Tab"); await type("Papers");
		await key("Enter"); await type("Interviews");
		await key("Escape"); snap("after Esc");
		await key("ArrowLeft"); snap("left to Research");
		await key("ArrowLeft"); snap("left to root");
		await key("Tab"); await type("Build");
		await key("Escape");
		await key("ArrowRight"); snap("Build is on the left: right to root");
		await key("ArrowRight"); snap("right to Research");
		await key("ArrowRight"); snap("right to remembered child");
		await key("Enter", ["shift"]); await type("Notes");
		await key("Escape");
		const built = outline();

		// More of section 4.1 on the finished map.
		await key("F2"); const f2 = snap("F2 edits");
		await key("Escape");
		await key("ArrowUp", ["meta"]); const movedUp = outline();
		await key("ArrowDown", ["meta"]);
		await key("ArrowUp"); snap("up to Papers");
		await key("Tab", ["shift"]); const promoted = outline();
		await key("z", ["meta"]); await sleep(300); const afterUndo = outline();
		await key("ArrowLeft"); snap("select Research");
		await key("d", ["meta"]); const duplicated = outline();
		await key("Backspace"); const deleted = outline(); snap("after delete");
		await key("z", ["meta"]); await sleep(300); const restored = outline();

		// Space edits (acted on at keyup, so Space-drag panning still works).
		await key("ArrowRight"); snap("select Papers");
		await key(" "); const space = snap("Space edits");
		// Shift+Enter is a newline; Enter commits and adds a sibling.
		await key("Escape");
		await key("Enter"); await type("Line 1"); await key("Enter", ["shift"]); await type("Line 2");
		const multiline = state().selectedText;
		await key("Enter"); await key("Escape");
		const beforeUndo = outline();
		// One undo removes only the empty sibling; the committed text is its own step.
		await key("z", ["meta"]); await sleep(300);
		const undoSibling = outline();

		await sleep(2500); // let the view's debounced save write the file
		return JSON.stringify({ ok: true, file, built, f2Editing: f2.editing, movedUp, promoted, afterUndo, duplicated, deleted, restored, spaceEditing: space.editing, multiline, beforeUndo, undoSibling, log });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e), log });
	} finally {
		await mmE2E.end();
	}
})()`;

const result = JSON.parse(evalInApp(scenario, 120000));
if (!result.ok) {
	console.error(result.error, result.log);
	cleanUp();
	process.exit(1);
}

const expectBuilt = ["Project", "  Research", "    Papers", "    Notes", "    Interviews", "  Build <"].join("\n");
const checks = [
	["3-level map built from the keyboard", result.built === expectBuilt, result.built],
	["F2 starts editing", result.f2Editing === true, result.f2Editing],
	["Mod+Up moves Notes above Papers", result.movedUp.includes("    Notes\n    Papers"), result.movedUp],
	["Shift+Tab promotes Papers to a main branch", /^ {2}Papers$/m.test(result.promoted), result.promoted],
	["one Cmd+Z undoes the promote", result.afterUndo === expectBuilt, result.afterUndo],
	["Mod+D duplicates the Research subtree", (result.duplicated.match(/^ {2}Research/gm) ?? []).length === 2, result.duplicated],
	["Backspace deletes the copy and its subtree", result.deleted === expectBuilt, result.deleted],
	["one Cmd+Z restores the deleted subtree", (result.restored.match(/^ {2}Research/gm) ?? []).length === 2, result.restored],
	["Space starts editing", result.spaceEditing === true, result.spaceEditing],
	["Shift+Enter adds a line while editing", result.multiline === "Line 1\nLine 2", result.multiline],
	["Enter while editing commits and adds a sibling", /^ {4}Line 1\nLine 2\n {4}\(empty\)$/m.test(result.beforeUndo), result.beforeUndo],
	[
		"Cmd+Z after that removes the sibling and keeps the text",
		/^ {4}Line 1\nLine 2$/m.test(result.undoSibling) && !result.undoSibling.includes("(empty)"),
		result.undoSibling,
	],
];

// Phase 3: layout, auto-fit, pinning and layout modes, on a fresh map built from the keyboard.
const layoutScenario = `(async () => {
	const { key, type, state, sleep, editorReady, boxes, overlaps, canvas } = mmE2E;
	await mmE2E.begin();
	const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	const settle = async () => { await frame(); await sleep(50); };
	const select = (text) => { const c = canvas(); const id = boxes()[text].id; c.selectOnly(c.nodes.get(id)); c.wrapperEl.focus(); };
	try {
		app.commands.executeCommandById("canvas-map:new-mindmap");
		if (!(await editorReady())) throw new Error("the new map's root isn't being edited");
		const file = state().file;
		const first = canvas().getData().nodes[0]; const root0 = { x: first.x, y: first.y };
		await type("Plan");
		await key("Tab"); await type("Research");
		await key("Tab"); await type("Papers");
		await key("Enter"); await type("Interviews with a long title that has to wrap onto a second line in its node");
		await key("Enter"); await type("Notes");
		await key("Escape"); await settle();
		select("Plan"); await key("Tab"); await type("Build");
		await key("Tab"); await type("Prototype");
		await key("Escape"); await settle();
		select("Plan"); await key("Tab"); await type("Ship");
		await key("Escape"); await settle();
		// An empty node, committed without text, stays as high as a one-line node.
		await key("Enter"); await editorReady(); await key("Escape"); await settle();
		const emptyNode = Object.values(boxes()).find((n) => n.id === state().selected);
		await key("Backspace"); await settle();
		const built = boxes();
		const builtOverlaps = overlaps();

		// Undo after an edit reverts the text and its refit together.
		const notesId = boxes()["Notes"].id;
		const byId = (id) => Object.values(boxes()).find((b) => b.id === id);
		select("Notes");
		await key("F2"); await editorReady(); await type("More and more notes about ");
		await key("Escape"); await settle();
		const edited = byId(notesId);
		await key("z", ["meta"]); await sleep(300); await settle();
		const undone = byId(notesId);

		// A node moved by hand goes back on Mod+Shift+L; a pinned one stays.
		const c = canvas();
		const papers = c.nodes.get(boxes()["Papers"].id);
		const papersAt = { x: papers.x, y: papers.y };
		papers.moveTo({ x: papers.x + 400, y: papers.y + 300 }); c.requestSave();
		select("Papers"); await key("l", ["meta", "shift"]); await settle();
		const relaidPapers = boxes()["Papers"];
		app.commands.executeCommandById("canvas-map:toggle-pin");
		papers.moveTo({ x: papers.x + 400, y: papers.y + 300 }); c.requestSave();
		const pinnedAt = { x: papers.x, y: papers.y };
		select("Ship"); await key("Tab"); await type("Launch"); await key("Escape"); await settle();
		const afterPinned = boxes();

		// Change the layout through the command's picker.
		app.commands.executeCommandById("canvas-map:change-layout");
		await sleep(150); await type("down"); await sleep(100); await key("Enter"); await settle();
		const down = boxes();
		const downOverlaps = overlaps();
		const downLayout = state().top?.layout;
		await key("z", ["meta"]); await sleep(300); await settle();
		const undoneLayout = { layout: state().top?.layout, boxes: boxes() };

		// Unpin every node and lay out again: the pinned node rejoins its tree, in one undo step.
		app.commands.executeCommandById("canvas-map:unpin-and-layout"); await settle();
		const unpinned = boxes();
		const unpinnedOverlaps = overlaps();
		await key("z", ["meta"]); await sleep(300); await settle();
		const repinned = boxes();

		await sleep(2500);
		return JSON.stringify({ ok: true, file, root0, emptyNode, built, builtOverlaps, edited, undone, papersAt, relaidPapers, pinnedAt, afterPinned, down, downOverlaps, downLayout, undoneLayout, unpinned, unpinnedOverlaps, repinned });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
	} finally {
		await mmE2E.end();
	}
})()`;
const lay = JSON.parse(evalInApp(layoutScenario, 120000));
if (!lay.ok) {
	console.error(lay.error);
	cleanUp();
	process.exit(1);
}
{
	const b = lay.built;
	const right = (parent, child) => b[child].x === b[parent].x + b[parent].width + 80;
	const leftOf = (parent, child) => b[child].x + b[child].width === b[parent].x - 80;
	const long = "Interviews with a long title that has to wrap onto a second line in its node";
	const d = lay.down;
	checks.push(
		["layout: the root never moved", b.Plan.x === lay.root0.x && b.Plan.y === lay.root0.y && lay.afterPinned.Plan.x === lay.root0.x, { root0: lay.root0, now: b.Plan }],
		["layout: no overlapping nodes", lay.builtOverlaps.length === 0, lay.builtOverlaps],
		["layout: children start one level gap after their parent", right("Plan", "Research") && right("Research", "Papers") && right("Research", "Notes"), b],
		["layout: balanced puts the second branch on the left", leftOf("Plan", "Build") && leftOf("Build", "Prototype"), b],
		["layout: siblings stack in order", b.Papers.y < b[long].y && b[long].y < b.Notes.y && b.Notes.y - (b[long].y + b[long].height) === 20, b],
		["auto-fit: a short text shrinks its node", b.Papers.width < 160 && b.Papers.width >= 40, b.Papers],
		["auto-fit: a long text wraps at the maximum width", b[long].width <= 360 && b[long].width > 200 && b[long].height > b.Papers.height, b[long]],
		["auto-fit: an empty node is as high as a one-line node", lay.emptyNode && lay.emptyNode.height === b.Ship.height && lay.emptyNode.width >= 80, { empty: lay.emptyNode, ship: b.Ship }],
		["auto-fit: editing grows the node", lay.edited && lay.edited.width > lay.undone.width, { edited: lay.edited, undone: lay.undone }],
		["undo: one Cmd+Z reverts the text and its refit", lay.undone && lay.undone.width === b.Notes.width && lay.undone.y === b.Notes.y, { undone: lay.undone, built: b.Notes }],
		["Mod+Shift+L puts a moved node back", lay.relaidPapers.x === lay.papersAt.x && lay.relaidPapers.y === lay.papersAt.y, { was: lay.papersAt, now: lay.relaidPapers }],
		["a pinned node keeps its place through layout", lay.afterPinned.Papers.x === lay.pinnedAt.x && lay.afterPinned.Papers.y === lay.pinnedAt.y && lay.afterPinned.Papers.mindmap?.pinned === true, lay.afterPinned.Papers],
		["Change layout to down: children below their parent, no overlaps", lay.downLayout === "down" && d.Research.y === d.Plan.y + d.Plan.height + 80 && lay.downOverlaps.length === 0, { downOverlaps: lay.downOverlaps, d }],
		["one Cmd+Z undoes the layout change", lay.undoneLayout.layout === "balanced" && lay.undoneLayout.boxes.Research.x === lay.afterPinned.Research.x, lay.undoneLayout],
		["Unpin every node: a pinned node rejoins its tree, no overlaps, root unmoved", lay.unpinned.Papers.mindmap?.pinned !== true && (lay.unpinned.Papers.x !== lay.pinnedAt.x || lay.unpinned.Papers.y !== lay.pinnedAt.y) && lay.unpinnedOverlaps.length === 0 && lay.unpinned.Plan.x === lay.root0.x && lay.unpinned.Plan.y === lay.root0.y, { unpinned: lay.unpinned.Papers, overlaps: lay.unpinnedOverlaps }],
		["one Cmd+Z puts the pin and its place back", lay.repinned.Papers.mindmap?.pinned === true && lay.repinned.Papers.x === lay.pinnedAt.x && lay.repinned.Papers.y === lay.pinnedAt.y, lay.repinned.Papers],
	);
}

// Images and attachments: an outline item that is only an embed becomes a file node shaped like the
// image, which keeps a size given by hand through a re-layout. A text node with an embed in it isn't
// fitted either, so its size holds too. Runs before drag and drop, which stops the run (see
// docs/development.md, Known issues).
{
	// A real 800x400 PNG, so Obsidian has an image to draw.
	const chunk = (type, body) => {
		const head = Buffer.alloc(8);
		head.writeUInt32BE(body.length, 0);
		head.write(type, 4, "ascii");
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
		return Buffer.concat([head, body, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(800, 0);
	ihdr.writeUInt32BE(400, 4);
	ihdr.set([8, 2, 0, 0, 0], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(800 * 3, 0x5a)]);
	const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array(400).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
	writeFileSync(join(vaultDir, "E2E media.png"), png);
}
const mediaScenario = `(async () => {
	const { key, type, state, sleep, editorReady, boxes, canvas } = mmE2E;
	await mmE2E.begin();
	const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	const settle = async () => { for (let i = 0; i < 4; i++) { await frame(); await sleep(50); } await sleep(300); };
	try {
		for (let i = 0; i < 100 && !app.metadataCache.getFirstLinkpathDest("E2E media.png", ""); i++) await sleep(50);
		app.commands.executeCommandById("canvas-map:new-mindmap");
		if (!(await editorReady())) throw new Error("the new map's root isn't being edited");
		await type("Media");
		await key("Escape"); await settle();
		const c = canvas();
		c.selectOnly(c.nodes.get(boxes()["Media"].id)); c.wrapperEl.focus();
		const clip = new DataTransfer();
		clip.setData("text/plain", "- Diagram\\n\\t- ![[E2E media.png]]\\n- Inline ![[E2E media.png]]");
		c.wrapperEl.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true }));
		await settle();
		const find = () => {
			const nodes = canvas().getData().nodes;
			return { file: nodes.find((n) => n.type === "file"), inline: nodes.find((n) => n.text?.startsWith("Inline")) };
		};
		const pasted = find();
		const img = canvas().nodes.get(pasted.file?.id)?.nodeEl?.querySelector("img");
		for (let i = 0; i < 40 && img && !img.complete; i++) await sleep(50);
		const shows = !!img && img.naturalWidth === 800;
		// Resize both by hand, as dragging the corner does, then lay the map out again.
		const resize = (id, size) => { const n = canvas().nodes.get(id); n.resize(size); n.render?.(); };
		resize(pasted.file.id, { width: 600, height: 300 });
		resize(pasted.inline.id, { width: 420, height: 380 });
		canvas().requestSave(); await settle();
		app.commands.executeCommandById("canvas-map:layout-canvas"); await settle();
		const relaid = find();
		const size = (n) => n && { width: n.width, height: n.height, file: n.file };
		return JSON.stringify({ ok: true, file: state().file, pasted: { file: size(pasted.file), inline: size(pasted.inline) }, shows, relaid: { file: size(relaid.file), inline: size(relaid.inline) } });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
	} finally {
		await mmE2E.end();
	}
})()`;
const media = JSON.parse(evalInApp(mediaScenario, 60000));
if (!media.ok) {
	console.error(media.error);
	cleanUp();
	process.exit(1);
}
checks.push(
	["media: an embed on its own item is pasted as a file node, shaped like the image", media.pasted.file?.file === "E2E media.png" && media.pasted.file.width === 400 && media.pasted.file.height === 200, media.pasted],
	["media: the file node shows the image", media.shows, media],
	["media: a resized file node keeps its size through a re-layout", media.relaid.file?.width === 600 && media.relaid.file.height === 300, media.relaid],
	["media: a text node with an embed keeps its size through a re-layout", media.relaid.inline?.width === 420 && media.relaid.inline.height === 380, media.relaid],
);
checks.push(...noteChecks());

// Phase 5: drag and drop. Dropping a node onto another reparents it, onto a sibling's edge
// reorders it, and into empty space pins it; an edge drawn with Alt makes a tree edge, one drawn
// without stays a relation. Each is one undo step together with the drag itself.
const dragScenario = `(async () => {
	const { key, type, state, sleep, editorReady, boxes, outline, canvas, drag, pointOn, connectionPoint } = mmE2E;
	await mmE2E.begin();
	const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	const settle = async () => { await frame(); await sleep(300); };
	const select = (text) => { const c = canvas(); c.selectOnly(c.nodes.get(boxes()[text].id)); c.wrapperEl.focus(); };
	// Obsidian floats a menu over the selected node, which can cover the node to be dragged.
	const clear = async () => { canvas().deselectAll(); await sleep(100); };
	const steps = () => Number(state().history.split("/")[0]);
	const dropMark = (text) => canvas().nodes.get(boxes()[text].id).nodeEl.dataset.mmDrop;
	try {
		app.commands.executeCommandById("canvas-map:new-mindmap");
		if (!(await editorReady())) throw new Error("the new map's root isn't being edited");
		const file = state().file;
		await type("Trip");
		await key("Tab"); await type("Plan");
		await key("Tab"); await type("Flights");
		await key("Enter"); await type("Hotels");
		await key("Escape"); await settle();
		select("Trip"); await key("Tab"); await type("Pack");
		await key("Escape"); await settle();
		select("Trip"); await key("Tab"); await type("Budget");
		await key("Escape"); await settle();
		const built = outline();

		// Budget onto the middle of Plan: Budget becomes Plan's last child.
		await clear();
		let step0 = steps();
		const childMark = await drag(pointOn("Budget"), pointOn("Plan"), [], () => dropMark("Plan"));
		await settle();
		const reparented = { outline: outline(), steps: steps() - step0, mark: childMark, markAfter: dropMark("Plan") ?? null };
		await key("z", ["meta"]); await sleep(300); await settle();
		const undone = outline();

		// Hotels onto the top edge of Flights: Hotels moves before Flights.
		await clear();
		step0 = steps();
		const beforeMark = await drag(pointOn("Hotels"), pointOn("Flights", 0.5, 0.1), [], () => dropMark("Flights"));
		await settle();
		const reordered = { outline: outline(), steps: steps() - step0, mark: beforeMark };

		// Pack into empty space, well away from the tree: pinned where it was dropped.
		await clear();
		const packFrom = pointOn("Pack");
		await drag(packFrom, { x: packFrom.x - 60, y: packFrom.y + 260 });
		await settle();
		const pack = boxes().Pack;
		select("Trip"); await key("l", ["meta", "shift"]); await settle();
		const packRelaid = boxes().Pack;

		// An edge drawn from Pack to Budget with Alt: Budget moves under Pack.
		await clear();
		step0 = steps();
		await drag(await connectionPoint("Pack", "bottom"), pointOn("Budget"), ["alt"]);
		await settle();
		const altEdge = { outline: outline(), steps: steps() - step0, edges: state().edges.length };

		// An edge drawn from Flights to Pack without Alt stays a relation.
		await clear();
		await drag(await connectionPoint("Flights", "right"), pointOn("Pack"));
		await settle();
		const relationEdge = { outline: outline(), edge: state().edges.find((e) => e.from === boxes().Flights.id && e.to === boxes().Pack.id) };

		await sleep(2500);
		return JSON.stringify({ ok: true, file, built, reparented, undone, reordered, pack, packRelaid, altEdge, relationEdge });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
	} finally {
		await mmE2E.end();
	}
})()`;
const drg = JSON.parse(evalInApp(dragScenario, 120000));
if (!drg.ok) {
	console.error(drg.error);
	cleanUp();
	process.exit(1);
}
{
	const built = ["Trip", "  Plan", "    Flights", "    Hotels", "  Pack <", "  Budget <"].join("\n");
	checks.push(
		["drag: the map to drag is built", drg.built === built, drg.built],
		["drag: the drop target is highlighted while dragging, and cleared after", drg.reparented.mark === "child" && drg.reparented.markAfter === null, drg.reparented],
		["drag: dropping onto a node makes it the node's last child, in one undo step", drg.reparented.outline.includes("  Plan\n    Flights\n    Hotels\n    Budget") && drg.reparented.steps === 1, drg.reparented],
		["drag: one Cmd+Z undoes the drag and the reparent", drg.undone === built, drg.undone],
		["drag: dropping onto a sibling's top edge reorders, in one undo step", drg.reordered.outline.includes("    Hotels\n    Flights") && drg.reordered.mark === "before" && drg.reordered.steps === 1, drg.reordered],
		["drag: dropping clear of the tree pins the node there", drg.pack.mindmap?.pinned === true && drg.packRelaid.x === drg.pack.x && drg.packRelaid.y === drg.pack.y, { pack: drg.pack, relaid: drg.packRelaid }],
		["drag: an edge drawn with Alt makes a tree edge, in one undo step", drg.altEdge.outline.includes("  Pack <\n    Budget") && drg.altEdge.steps === 1 && drg.altEdge.edges === 5, drg.altEdge],
		["drag: an edge drawn without Alt stays a relation", drg.relationEdge.edge?.mindmap?.tree === false && drg.relationEdge.outline === drg.altEdge.outline, drg.relationEdge],
	);
}

// Phase 4: styling. Level and branch rules, set through the style panel, show in Obsidian; colours
// are baked into the file for a plain JSON Canvas viewer.
const styleScenario = `(async () => {
	const { key, type, state, sleep, editorReady, boxes, canvas } = mmE2E;
	await mmE2E.begin();
	const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	const settle = async () => { await frame(); await sleep(80); };
	const select = (text) => { const c = canvas(); const id = boxes()[text].id; c.selectOnly(c.nodes.get(id)); c.wrapperEl.focus(); };
	const nodeEl = (text) => canvas().nodes.get(boxes()[text].id).nodeEl;
	const look = (text) => {
		const el = nodeEl(text);
		const rendered = el.querySelector(".markdown-rendered");
		const box = el.querySelector(".canvas-node-container");
		return {
			depth: el.dataset.mmDepth, role: el.dataset.mmRole, branch: el.dataset.mmBranch, shape: el.dataset.mmShape,
			fontSize: getComputedStyle(rendered).fontSize, border: getComputedStyle(box).borderTopColor,
			radius: getComputedStyle(box).borderTopLeftRadius, bottom: getComputedStyle(box).borderBottomColor,
		};
	};
	const edgeInto = (text) => {
		const c = canvas(); const id = boxes()[text].id;
		const e = [...c.edges.values()].find((e) => e.to.node.id === id);
		return { depth: e.lineGroupEl.dataset.mmDepth, stroke: getComputedStyle(e.path.display).stroke, width: getComputedStyle(e.path.display).strokeWidth };
	};
	const panel = () => app.workspace.getLeavesOfType("canvas-map-style")[0]?.view.contentEl;
	const field = (name, selector) => [...panel().querySelectorAll(".setting-item")].find((s) => s.querySelector(".setting-item-name")?.textContent === name)?.querySelector(selector);
	const pick = (el, value) => { el.value = value; el.dispatchEvent(new Event("change")); };
	// The checks below expect the built-in default theme, whatever the vault's setting is.
	const settings = app.plugins.plugins["canvas-map"].settings;
	const savedTheme = settings.defaultTheme;
	const savedToolbar = settings.toolbar;
	settings.defaultTheme = "classic";
	settings.toolbar = "always";
	try {
		app.commands.executeCommandById("canvas-map:new-mindmap");
		if (!(await editorReady())) throw new Error("the new map's root isn't being edited");
		const file = state().file;
		await type("Trip");
		await key("Tab"); await type("Food");
		await key("Tab"); await type("Ramen");
		await key("Enter"); await type("Sushi");
		await key("Escape"); await settle();
		select("Trip"); await key("Tab"); await type("Places");
		await key("Tab"); await type("Kyoto");
		await key("Escape"); await settle();
		select("Trip"); await key("Tab"); await type("Budget");
		await key("Escape"); await settle(); await settle();
		const initial = { Trip: look("Trip"), Food: look("Food"), Ramen: look("Ramen"), Places: look("Places"), Kyoto: look("Kyoto"), edgeFood: edgeInto("Food"), edgeRamen: edgeInto("Ramen") };
		const baked = canvas().getData();

		// Fold Food with Mod+.: its children and their edges disappear, Food shows a badge.
		const shown = (text) => getComputedStyle(nodeEl(text)).display !== "none";
		const badge = (text) => { const a = getComputedStyle(nodeEl(text), "::after"); return { content: a.content, left: a.left, width: parseFloat(a.width) }; };
		select("Food"); await key(".", ["meta"]); await settle(); await settle();
		const fold = {
			Ramen: shown("Ramen"), Sushi: shown("Sushi"), Places: shown("Places"), Food: shown("Food"),
			edgeRamen: getComputedStyle((() => { const c = canvas(); const id = boxes()["Ramen"].id; return [...c.edges.values()].find((e) => e.to.node.id === id).lineGroupEl; })()).display,
			badge: badge("Food"), collapsed: canvas().getData().nodes.find((n) => n.text === "Food")?.mindmap?.collapsed,
		};
		await key("z", ["meta"]); await sleep(300); await settle();
		fold.undone = { Ramen: shown("Ramen"), folded: nodeEl("Food").dataset.mmFolded ?? null };

		// Paste a bulleted list onto Budget: a subtree, fitted to its text, undone with one Cmd+Z.
		// Keep the whole map on screen: only rendered nodes can be measured and styled.
		const fitView = async () => { const c = canvas(); if (typeof c.zoomToFit !== "function") throw new Error("canvas.zoomToFit is missing"); c.zoomToFit(); await sleep(400); await settle(); };
		await fitView();
		select("Budget"); await settle();
		const clip = new DataTransfer();
		clip.setData("text/plain", "- Flights\\n\\t- Seat\\n- Hotel");
		canvas().wrapperEl.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true }));
		// The re-layout animates: nodes that moved glide from where they were.
		const nodeAnims = () => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.target?.classList?.contains("canvas-node"));
		await frame(); await frame();
		const anim = { running: nodeAnims().length, additive: nodeAnims().every((a) => a.effect.composite === "add") };
		for (let i = 0; i < 4; i++) await settle();
		await sleep(250);
		anim.after = nodeAnims().length;
		const pasteData = canvas().getData();
		const kids = (data, text) => { const id = data.nodes.find((n) => n.text === text)?.id; return data.edges.filter((e) => e.fromNode === id && e.mindmap?.tree).map((e) => data.nodes.find((n) => n.id === e.toNode)?.text); };
		const paste = { budget: kids(pasteData, "Budget"), flights: kids(pasteData, "Flights"), fit: ["Flights", "Seat", "Hotel"].map((t) => { const b = boxes()[t]; const n = canvas().nodes.get(b.id); return { t, width: b.width, rendered: !!n?.child?.previewMode?.renderer?.previewEl?.isShown?.() }; }), selectedText: state().selectedText, count: pasteData.nodes.length };
		await key("z", ["meta"]); await sleep(300); await settle();
		paste.undone = canvas().getData().nodes.length;
		paste.anim = anim;

		// The touch toolbar: shown for a selected node, its buttons run the node's actions.
		const bar = () => canvas().wrapperEl.querySelector(".mm-toolbar");
		const tap = async (action) => {
			const b = bar().querySelector('[data-mm-action="' + action + '"]');
			b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
			b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
			await settle(); await settle();
		};
		select("Kyoto"); await settle(); await settle();
		const toolbar = { shown: !!bar() && getComputedStyle(bar()).display !== "none", buttons: bar() ? bar().querySelectorAll("button").length : 0 };
		const before = canvas().getData().nodes.length;
		await tap("addChild");
		toolbar.added = canvas().getData().nodes.length - before;
		toolbar.editing = state().editing;
		await key("Escape"); await settle(); await settle();
		toolbar.stillShown = getComputedStyle(bar()).display !== "none";
		await tap("deleteSubtree");
		toolbar.afterDelete = canvas().getData().nodes.length - before;
		toolbar.selectedText = state().selectedText;
		canvas().deselectAll(); await settle(); await settle();
		toolbar.hiddenWhenNothingSelected = getComputedStyle(bar()).display === "none";
		await fitView();

		// Export the map to a note next to the canvas.
		app.commands.executeCommandById("canvas-map:export-outline");
		await sleep(500);
		const notePath = file.replace(/\\.canvas$/, ".md");
		const note = app.vault.getAbstractFileByPath(notePath);
		const exported = note ? await app.vault.read(note) : null;
		if (note) { app.workspace.activeLeaf.detach(); await app.vault.delete(note); }
		await sleep(300);

		// Export the map as OPML next to the canvas.
		app.commands.executeCommandById("canvas-map:export-opml");
		await sleep(500);
		const opmlPath = file.replace(/\\.canvas$/, ".opml");
		const opmlFile = app.vault.getAbstractFileByPath(opmlPath);
		const opml = opmlFile ? await app.vault.read(opmlFile) : null;
		if (opmlFile) await app.vault.delete(opmlFile);

		// A level rule through the style panel: level 2 font size.
		const canvasLeaf = app.workspace.getMostRecentLeaf();
		app.commands.executeCommandById("canvas-map:open-style-panel");
		await sleep(300);
		app.workspace.setActiveLeaf(canvasLeaf, { focus: true });
		select("Ramen"); await settle();
		pick(field("Apply to", "select"), "level"); await settle();
		pick(field("Font size", "input"), "26"); await settle(); await settle();
		const level = { Ramen: look("Ramen"), Sushi: look("Sushi"), Kyoto: look("Kyoto"), Food: look("Food"), rules: state().top?.styleRules, ramenBox: boxes()["Ramen"] };

		// A branch rule: Places and everything below it get their own colour.
		select("Places"); await settle();
		pick(field("Apply to", "select"), "branch"); await settle();
		pick(field("Colour", "input[type=color]"), "#123456"); await settle(); await settle();
		const branch = { Places: look("Places"), Kyoto: look("Kyoto"), Food: look("Food"), data: canvas().getData() };
		await key("z", ["meta"]); await sleep(300); await settle();
		const undone = { Places: look("Places"), rules: state().top?.styleRules };

		// Change the theme through the command's picker.
		app.commands.executeCommandById("canvas-map:change-theme");
		await sleep(150); await type("high"); await sleep(100); await key("Enter"); await settle(); await settle();
		const theme = { top: state().top, Trip: look("Trip"), Food: look("Food"), data: canvas().getData() };
		await key("z", ["meta"]); await sleep(300); await settle();
		const themeUndone = state().top?.theme;

		// Classic draws elbows; curved branch lines for one branch, through the panel, and back with one undo.
		const pathOf = (text) => { const c = canvas(); const id = boxes()[text].id; return [...c.edges.values()].find((e) => e.to.node.id === id).path.display.getAttribute("d"); };
		select("Food"); await settle();
		pick(field("Apply to", "select"), "branch"); await settle();
		pick(field("Branch line", "select"), "curve"); await settle();
		const elbow = { ramen: pathOf("Ramen"), kyoto: pathOf("Kyoto") };
		select("Food"); await key("z", ["meta"]); await sleep(300); await settle();
		elbow.undone = pathOf("Ramen");

		for (const leaf of app.workspace.getLeavesOfType("canvas-map-style")) leaf.detach();
		await sleep(2500);
		return JSON.stringify({ ok: true, file, initial, baked, fold, paste, toolbar, exported, opml, level, branch, undone, theme, themeUndone, elbow });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
	} finally {
		settings.defaultTheme = savedTheme;
		settings.toolbar = savedToolbar;
		await mmE2E.end();
	}
})()`;
const sty = JSON.parse(evalInApp(styleScenario, 120000));
if (!sty.ok) {
	console.error(sty.error);
	cleanUp();
	process.exit(1);
}
{
	const i = sty.initial;
	const color = (data, text) => data.nodes.find((n) => n.text === text)?.color;
	const edgeColor = (data, text) => {
		const id = data.nodes.find((n) => n.text === text)?.id;
		return data.edges.find((e) => e.toNode === id)?.color;
	};
	const onDisk = JSON.parse(readFileSync(join(vaultDir, sty.file), "utf8"));
	checks.push(
		["style: nodes are tagged with depth, role and branch", i.Trip.depth === "0" && i.Trip.role === "root" && i.Food.role === "main" && i.Ramen.role === "leaf" && i.Ramen.branch === i.Food.branch && i.Food.branch !== i.Places.branch && !!i.Food.branch, i],
		["style: the theme sizes text by level", parseFloat(i.Trip.fontSize) > parseFloat(i.Food.fontSize) && parseFloat(i.Food.fontSize) > parseFloat(i.Ramen.fontSize), i],
		["style: each first-level branch has its own colour", i.Food.border !== i.Places.border && i.Trip.radius !== i.Food.radius, i],
		["style: branch lines are coloured and thicker near the root", i.edgeFood.stroke !== i.edgeRamen.stroke && parseFloat(i.edgeFood.width) > parseFloat(i.edgeRamen.width), { food: i.edgeFood, ramen: i.edgeRamen }],
		["style: a leaf is rounded", i.Ramen.shape === "rounded" && i.Ramen.radius !== "0px", i.Ramen],
		["fold: Mod+. hides the children and their branch lines", sty.fold.collapsed === true && !sty.fold.Ramen && !sty.fold.Sushi && sty.fold.Food && sty.fold.Places && sty.fold.edgeRamen === "none", sty.fold],
		["fold: the folded node shows how many it hides", sty.fold.badge.content === '"2"' && sty.fold.badge.width > 0, sty.fold.badge],
		["fold: one Cmd+Z unfolds", sty.fold.undone.Ramen && sty.fold.undone.folded === null, sty.fold.undone],
		["animation: nodes moved by a re-layout glide there, then stop", sty.paste.anim.running > 0 && sty.paste.anim.additive && sty.paste.anim.after === 0, sty.paste.anim],
		["outline: pasting a list onto a node adds it as a subtree", JSON.stringify(sty.paste.budget) === '["Flights","Hotel"]' && JSON.stringify(sty.paste.flights) === '["Seat"]' && sty.paste.selectedText === "Flights", sty.paste],
		// Seat lands a level further out, often past the edge of the view, where it can't be measured
		// yet (proposal 4.4), so only the first-level pasted nodes are checked.
		["outline: pasted nodes on screen are fitted to their text", sty.paste.fit.filter((f) => f.t !== "Seat").every((f) => f.width < 160), sty.paste.fit],
		["outline: one Cmd+Z removes the pasted subtree", sty.paste.undone === sty.paste.count - 3, sty.paste],
		["toolbar: shown with its buttons while a node is selected", sty.toolbar.shown && sty.toolbar.buttons === 6, sty.toolbar],
		["toolbar: Add child adds a child and starts editing it", sty.toolbar.added === 1 && sty.toolbar.editing === true && sty.toolbar.stillShown, sty.toolbar],
		["toolbar: Delete removes the node and selects its parent", sty.toolbar.afterDelete === 0 && sty.toolbar.selectedText === "Kyoto", sty.toolbar],
		["toolbar: hidden when nothing is selected", sty.toolbar.hiddenWhenNothingSelected, sty.toolbar],
		["outline: export writes the map to a note", sty.exported === "- Trip\n\t- Food\n\t\t- Ramen\n\t\t- Sushi\n\t- Places\n\t\t- Kyoto\n\t- Budget\n", sty.exported],
		["outline: export writes the map as OPML", typeof sty.opml === "string" && sty.opml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">') && sty.opml.includes("<title>" + sty.file.replace(/^.*\//, "").replace(/\.canvas$/, "") + "</title>") && sty.opml.includes('<outline text="Trip">\n\t\t\t<outline text="Food">\n\t\t\t\t<outline text="Ramen"/>\n\t\t\t\t<outline text="Sushi"/>\n\t\t\t</outline>'), sty.opml],
		["panel: a level rule restyles every node at that level", sty.level.Ramen.fontSize === "26px" && sty.level.Sushi.fontSize === "26px" && sty.level.Kyoto.fontSize === "26px" && sty.level.Food.fontSize !== "26px" && JSON.stringify(sty.level.rules) === JSON.stringify([{ match: { depth: 2 }, style: { fontSize: 26 } }]), sty.level],
		["panel: a bigger font refits the node", sty.level.ramenBox.height > 30, sty.level.ramenBox],
		["panel: a branch rule colours that branch only", sty.branch.Places.border === "rgb(18, 52, 86)" && sty.branch.Kyoto.border !== i.Kyoto.border && sty.branch.Food.border === i.Food.border && color(sty.branch.data, "Places") === "#123456", sty.branch],
		["panel: one Cmd+Z undoes a style change", sty.undone.Places.border === i.Places.border && sty.undone.rules?.length === 1, sty.undone],
		["Change theme: the picker switches the theme and rebakes", sty.theme.top?.theme === "high-contrast" && color(sty.theme.data, "Food") === "#000000" && sty.theme.Trip.radius === "0px" && sty.themeUndone === "classic", sty.theme],
		["panel: classic draws elbows; curved branch lines for one branch, undone with one Cmd+Z", sty.elbow.ramen.includes(" C") && !sty.elbow.kyoto.includes(" C") && !sty.elbow.undone.includes(" C"), sty.elbow],
		["baked: first-level colours are presets in the file", ["Food", "Places", "Budget"].every((t) => /^[1-6]$/.test(color(onDisk, t) ?? "")) && new Set(["Food", "Places", "Budget"].map((t) => color(onDisk, t))).size === 3, onDisk.nodes],
		["baked: deeper nodes and tree edges carry their branch colour", !!color(onDisk, "Ramen") && color(onDisk, "Ramen") === color(onDisk, "Sushi") && edgeColor(onDisk, "Food") === color(onDisk, "Food") && onDisk.mindmap?.theme === "classic", onDisk],
	);
}

// A preset colour ("1" to "6") picked with Obsidian's own colour menu is adopted as the node's style
// by the next action. It must reach the page as a real colour: a bare "4" in a CSS variable is not
// one, and the border fell back to the text colour and the fill to nothing. The file keeps the preset.
const presetScenario = `(async () => {
	const { key, type, editorReady, boxes, canvas, sleep, state } = mmE2E;
	await mmE2E.begin();
	const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
	const settle = async () => { await frame(); await sleep(80); };
	const node = (text) => canvas().nodes.get(boxes()[text].id);
	const select = (text) => { const c = canvas(); c.selectOnly(node(text)); c.wrapperEl.focus(); };
	const pickPreset = async (text, n) => {
		select(text); await settle();
		canvas().menu.menuEl.querySelector("button:has(.lucide-palette)").click(); await sleep(200);
		document.querySelector(".canvas-color-picker-item.mod-canvas-color-" + n).click(); await sleep(200);
		canvas().deselectAll(); await settle();
		app.commands.executeCommandById("canvas-map:layout-canvas"); await settle(); await settle();
	};
	const look = (text) => {
		const el = node(text).nodeEl;
		const box = el.querySelector(".canvas-node-container");
		return {
			color: node(text).color, stroke: el.style.getPropertyValue("--mm-stroke"), fillVar: el.style.getPropertyValue("--mm-fill"),
			border: getComputedStyle(box).borderTopColor, background: getComputedStyle(el.querySelector(".canvas-node-content")).backgroundColor,
		};
	};
	const settings = app.plugins.plugins["canvas-map"].settings;
	const savedTheme = settings.defaultTheme;
	settings.defaultTheme = "classic";
	try {
		app.commands.executeCommandById("canvas-map:new-mindmap");
		if (!(await editorReady())) throw new Error("the new map's root isn't being edited");
		const file = state().file;
		await type("Trip");
		await key("Tab"); await type("Food");
		await key("Escape"); await settle();
		select("Trip"); await key("Tab"); await type("Places");
		await key("Escape"); await settle();
		// classic: a main node is outlined in its colour.
		await pickPreset("Places", 4);
		const stroke = look("Places");
		// dark-ink: a main node is filled with its colour.
		app.commands.executeCommandById("canvas-map:change-theme");
		await sleep(150); await type("dark-ink"); await sleep(100); await key("Enter"); await settle(); await settle();
		await pickPreset("Food", 6);
		const fill = look("Food");
		const data = canvas().getData();
		const style = (text) => data.nodes.find((n) => n.text === text)?.mindmap?.style;
		return JSON.stringify({ ok: true, file, stroke, fill, theme: state().top?.theme, styles: { Places: style("Places"), Food: style("Food") } });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
	} finally {
		settings.defaultTheme = savedTheme;
		await mmE2E.end();
	}
})()`;
const pre = JSON.parse(evalInApp(presetScenario, 60000));
if (!pre.ok) {
	console.error(pre.error);
	cleanUp();
	process.exit(1);
}
checks.push(
	["preset colour: a node outlined with preset 4 shows it as its border", pre.stroke.color === "4" && pre.stroke.stroke === "#08b94e" && pre.stroke.border === "rgb(8, 185, 78)" && pre.styles.Places?.color === "4", pre.stroke],
	["preset colour: a node filled with preset 6 shows it as its fill", pre.theme === "dark-ink" && pre.fill.color === "6" && pre.fill.fillVar === "#7852ee" && pre.fill.background === "rgb(120, 82, 238)" && pre.styles.Food?.fill === "6", pre.fill],
);

// Maps written by the command-line tool: their sizes are estimates, which the plugin replaces with
// measurements when it loads the canvas, whether on opening it or because the tool changed it.
execFileSync(process.execPath, ["esbuild.config.mjs", "--cli"], { cwd: join(here, "../.."), timeout: 60000 });
const mindmapTool = (args, input = "") => {
	const run = spawnSync(process.execPath, [join(here, "../../dist/cli/mindmap.mjs"), ...args], { cwd: vaultDir, input, encoding: "utf8" });
	return { status: run.status, output: `${run.stdout}${run.stderr}`.trim() };
};
const readCanvas = (path) => JSON.parse(readFileSync(join(vaultDir, path), "utf8"));
const TOOL_OUTLINE = [
	"- Trip",
	"\t- Food",
	"\t\t- Ramen",
	"\t\t- Sushi with a much longer name that has to wrap onto a second line in its node",
	"\t- Places",
	"\t\t- Kyoto",
	"\t\t- Compare the three ways of getting there against what we can spend, then book the one that leaves the most time on the ground and write down what would change our minds, so that nobody argues about it on the day we have to pay",
	"\t- Budget",
	"\t  in yen",
	"\t\t- **Flights**",
].join("\n");
const BIG_OUTLINE = [
	"- Big map",
	...Array.from({ length: 8 }, (_, i) => [
		`\t- Branch number ${i + 1}`,
		...Array.from({ length: 7 }, (_, j) => `\t\t- Item ${i + 1}.${j + 1} with some words`),
	]).flat(),
].join("\n");

/** Wait, in the app, for the canvas at `path` to have no estimated nodes left, then describe it. */
const fitted = (path, open) => `(async () => {
	const { sleep, canvas, boxes, overlaps, state } = mmE2E;
	await mmE2E.begin();
	try {
		for (let i = 0; i < 100 && !app.vault.getAbstractFileByPath(${JSON.stringify(path)}); i++) await sleep(50);
		if (${open}) await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${JSON.stringify(path)}), { active: true });
		const waiting = () => !canvas()?.nodes.size || canvas().getData().nodes.some((n) => n.mindmap?.estimated);
		// A reload takes a moment to arrive, so give it one before looking.
		await sleep(700);
		for (let i = 0; i < 150 && waiting(); i++) await sleep(40);
		await sleep(500);
		return JSON.stringify({ ok: true, estimated: canvas().getData().nodes.filter((n) => n.mindmap?.estimated).length, boxes: boxes(), overlaps: overlaps(), history: state().history, zoom: canvas().zoom });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
	} finally {
		await mmE2E.end();
	}
})()`;
const inApp = (code, timeout) => {
	const value = JSON.parse(evalInApp(code, timeout));
	if (value.ok === false) {
		console.error(value.error);
		cleanUp();
		process.exit(1);
	}
	return value;
};
const geometry = (box) => ({ x: box.x, y: box.y, width: box.width, height: box.height });
const sameGeometry = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => b[k] && JSON.stringify(geometry(a[k])) === JSON.stringify(geometry(b[k])));
const byText = (data) => Object.fromEntries(data.nodes.map((n) => [n.text, n]));

{
	const saved = JSON.parse(evalInApp(`JSON.stringify((({ defaultTheme, defaultLayout, autoFit, maxNodeWidth }) => ({ defaultTheme, defaultLayout, autoFit, maxNodeWidth }))(app.plugins.plugins["canvas-map"].settings))`));
	const settings = (values) => evalInApp(`Object.assign(app.plugins.plugins["canvas-map"].settings, ${JSON.stringify(values)}); "set"`);
	settings({ defaultTheme: "classic", defaultLayout: "balanced", autoFit: true, maxNodeWidth: 360 });
	try {
		const created = mindmapTool(["create", "--outline", "-", "-o", "E2E tool.canvas"], TOOL_OUTLINE);
		const asWritten = byText(readCanvas("E2E tool.canvas"));
		const opened = inApp(fitted("E2E tool.canvas", true), 60000);
		const undo = inApp(`(async () => {
			const { key, sleep, canvas, boxes, editorReady, state } = mmE2E;
			await mmE2E.begin();
			try {
				canvas().deselectAll(); canvas().wrapperEl.focus();
				await key("z", ["meta"]);
				await sleep(1500);
				const undone = boxes();
				const stillEstimated = canvas().getData().nodes.filter((n) => n.mindmap?.estimated).length;
				// Editing a node that is still an estimate measures it.
				const id = boxes()["Kyoto"].id;
				canvas().selectOnly(canvas().nodes.get(id));
				canvas().wrapperEl.focus();
				await key("F2"); await editorReady(); await mmE2E.type("Old "); await key("Escape"); await sleep(600);
				const edited = canvas().getData().nodes.find((n) => n.id === id);
				// The view saves a couple of seconds after a change; the tool reads the file.
				await sleep(2500);
				return JSON.stringify({ ok: true, undone, stillEstimated, edited });
			} catch (e) {
				return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
			} finally {
				await mmE2E.end();
			}
		})()`, 60000);

		// The common case for an agent: the tool changes a map that is open.
		const added = mindmapTool(["add", "E2E tool.canvas", "--under", "Places", "--outline", "-"], "- Osaka and its food streets\n\t- Dotonbori");
		const reloaded = inApp(fitted("E2E tool.canvas", false), 60000);
		const validated = mindmapTool(["validate", "E2E tool.canvas"]);

		// The same outline, pasted into a new map in Obsidian.
		const pasted = inApp(`(async () => {
			const { key, type, sleep, editorReady, boxes, canvas, state } = mmE2E;
			await mmE2E.begin();
			try {
				// Measure afresh, so that nothing is carried over from fitting the tool's map.
				app.plugins.plugins["canvas-map"].sizer.clear();
				app.commands.executeCommandById("canvas-map:new-mindmap");
				if (!(await editorReady())) throw new Error("the new map's root isn't being edited");
				const file = state().file;
				await type("Trip"); await key("Escape"); await sleep(500);
				const clip = new DataTransfer();
				clip.setData("text/plain", ${JSON.stringify(TOOL_OUTLINE.split("\n").slice(1).join("\n"))});
				canvas().wrapperEl.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true }));
				await sleep(600);
				canvas().zoomToFit(); await sleep(800);
				app.commands.executeCommandById("canvas-map:layout-canvas");
				await sleep(2500);
				// Text cut off: it reaches below the part of the node that shows it.
				const clipped = [...canvas().nodes.values()].filter((n) => {
					const preview = n.child?.previewMode?.renderer?.previewEl;
					const last = preview?.querySelector(".markdown-preview-sizer")?.lastElementChild;
					return last && last.getBoundingClientRect().bottom > preview.getBoundingClientRect().bottom + 0.5;
				}).map((n) => n.text);
				return JSON.stringify({ ok: true, file, boxes: boxes(), clipped });
			} catch (e) {
				return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
			} finally {
				await mmE2E.end();
			}
		})()`, 60000);
		const pastedValidated = mindmapTool(["validate", pasted.file]);

		// Most of a big map is off screen, or too small to show its text, when it is opened.
		mindmapTool(["create", "--outline", "-", "-o", "E2E big.canvas"], BIG_OUTLINE);
		const bigWritten = byText(readCanvas("E2E big.canvas"));
		const big = inApp(fitted("E2E big.canvas", true), 90000);
		const bigSaved = (evalInApp("mmE2E.sleep(2500).then(() => 'saved')"), readCanvas("E2E big.canvas"));

		const fittedBoxes = Object.values(opened.boxes);
		checks.push(
			["tool: create writes a map into the vault", created.status === 0 && Object.values(asWritten).every((n) => n.mindmap.estimated), created],
			["re-fit: opening the map measures every estimated node", opened.estimated === 0 && fittedBoxes.some((b) => b.width !== asWritten.Trip.width) , opened],
			["re-fit: nothing overlaps", opened.overlaps.length === 0, opened.overlaps],
			["re-fit: measured sizes are no bigger than the estimates", Object.entries(opened.boxes).every(([text, b]) => b.width <= asWritten[text].width && b.height <= asWritten[text].height), { opened: opened.boxes, asWritten }],
			["re-fit: the map matches the same outline pasted in Obsidian", sameGeometry(opened.boxes, pasted.boxes), { tool: opened.boxes, pasted: pasted.boxes }],
			["re-fit: one Cmd+Z restores the estimated layout, and it stays", undo.stillEstimated === Object.keys(asWritten).length && sameGeometry(undo.undone, asWritten), { undone: undo.undone, asWritten }],
			["re-fit: editing an estimated node measures it", undo.edited?.text === "Old Kyoto" && !undo.edited.mindmap?.estimated, undo.edited],
			["tool: add to the open map reloads it, and the new nodes are measured", added.status === 0 && reloaded.estimated === 0 && !!reloaded.boxes["Dotonbori"] && !!reloaded.boxes["Old Kyoto"] && reloaded.overlaps.length === 0, { added, reloaded }],
			["auto-fit: no fitted node cuts off its text", pasted.clipped.length === 0, pasted.clipped],
			["tool: the plugin's saved maps pass validate", validated.status === 0 && pastedValidated.status === 0, { validated, pastedValidated }],
			["re-fit: off-screen nodes of a big map are measured too", big.estimated === 0 && big.overlaps.length === 0 && Object.entries(big.boxes).every(([text, b]) => b.height >= 24 && b.width <= bigWritten[text].width && b.width > 60), { estimated: big.estimated, zoom: big.zoom, overlaps: big.overlaps }],
			["re-fit: the fitted sizes are saved to the file", bigSaved.nodes.every((n) => !n.mindmap?.estimated), bigSaved.nodes.slice(0, 3)],
		);
	} finally {
		settings(saved);
	}
}

// An ordinary canvas is left alone until it is converted.
const plain = {
	nodes: [
		{ id: "p", type: "text", text: "Parent", x: 0, y: 0, width: 160, height: 50 },
		{ id: "c", type: "text", text: "Child", x: 260, y: 0, width: 160, height: 50 },
	],
	edges: [{ id: "pc", fromNode: "p", toNode: "c" }],
};
const plainScenario = `(async () => {
	const { key, state, sleep, canvas } = mmE2E;
	await mmE2E.begin();
	try {
		const file = await app.vault.create("E2E plain.canvas", ${JSON.stringify(JSON.stringify(plain))});
		await app.workspace.getLeaf(false).openFile(file, { active: true });
		for (let i = 0; i < 40 && !canvas()?.nodes.has("p"); i++) await sleep(25);
		const c = canvas();
		c.selectOnly(c.nodes.get("p"));
		c.wrapperEl.focus();
		await key("Tab");
		const plainTab = state().nodes.length;
		await key("Enter");
		const plainEnter = state().nodes.length;
		const commandAvailable = app.commands.executeCommandById("canvas-map:convert-canvas");
		await sleep(100);
		const converted = state();
		c.selectOnly(c.nodes.get("c"));
		c.wrapperEl.focus();
		await key("Tab");
		const afterTab = state().nodes.length;
		await key("Escape");
		return JSON.stringify({ ok: true, plainTab, plainEnter, commandAvailable, top: converted.top, edges: converted.edges, afterTab });
	} catch (e) {
		return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
	} finally {
		await mmE2E.end();
		app.workspace.activeLeaf.detach();
		const f = app.vault.getAbstractFileByPath("E2E plain.canvas");
		if (f) await app.vault.delete(f);
	}
})()`;
const plainResult = JSON.parse(evalInApp(plainScenario, 60000));
if (!plainResult.ok) {
	console.error(plainResult.error);
	cleanUp();
	process.exit(1);
}
checks.push(
	["ordinary canvas: Tab does nothing", plainResult.plainTab === 2, plainResult.plainTab],
	["ordinary canvas: Enter adds nothing", plainResult.plainEnter === 2, plainResult.plainEnter],
	[
		"convert command marks the canvas and its tree edge",
		plainResult.commandAvailable === true && plainResult.top?.version === 1 && plainResult.edges[0]?.mindmap?.tree === true,
		plainResult,
	],
	["converted canvas: Tab adds a child", plainResult.afterTab === 3, plainResult.afterTab],
);

const saved = JSON.parse(readFileSync(join(vaultDir, result.file), "utf8"));
checks.push(["file on disk has the mindmap marks", !!saved.mindmap && saved.edges.every((e) => e.mindmap?.tree === true), saved.mindmap]);

let failed = 0;
for (const [name, pass, detail] of checks) {
	console.log(`${pass ? "PASS" : "FAIL"}  ${name}`);
	if (!pass) {
		failed++;
		console.log(String(typeof detail === "string" ? detail : JSON.stringify(detail)).replace(/^/gm, "      "));
	}
}
if (process.argv.includes("--verbose") || failed) console.log(JSON.stringify(result.log, null, 1));
cleanUp(process.argv.includes("--keep") ? [result.file] : []);
process.exit(failed ? 1 : 0);
