/**
 * The `mindmap` command: create, read and extend Canvas Map mind maps without Obsidian.
 * Arguments and files are handled here; what each command does is in `commands.ts`.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import type { CanvasData } from "../core/types";
import { add, convert, create, createFromNote, outline, relayout, validate, type Result } from "./commands";
import { findVault, noteLinkText, vaultHeadings, vaultResolver } from "./media";

/** Replaced with the plugin's version when the tool is bundled. */
declare const __VERSION__: string;

const USAGE = `Create, read and extend Canvas Map mind maps (.canvas files).

  mindmap create   --outline <file|-> -o <map.canvas> [--root <text>] [--layout <name>] [--theme <id>] [--vault <dir>] [--force]
  mindmap create   --note <note.md> -o <map.canvas> [--layout <name>] [--theme <id>] [--vault <dir>] [--force]
  mindmap outline  <map.canvas> [--node <id|text>] [--ids | --json | --opml [--title <text>]]
  mindmap add      <map.canvas> --under <id|text> --outline <file|-> [--vault <dir>]
  mindmap convert  <plain.canvas> [--layout <name>] [--theme <id>] [-o <map.canvas>] [--force]
  mindmap relayout <map.canvas> [--layout <name>] [--theme <id>] [--unpin]
  mindmap validate <map.canvas> [--vault <dir>]

An outline is a Markdown bulleted list. "-" reads it from standard input.
An item that is only an embed, ![[photo.png]] or ![[report.pdf]], becomes a file node showing
the image or PDF. Its file is looked up in the vault: the nearest folder above the map holding
.obsidian, or --vault.
--note makes a branch for each of the note's headings, linking back to its section
([[Note#Heading|↗]]), with the section's bulleted lists under it.
validate also checks that links to a note's heading lead to one, when the map is in a vault.
--opml prints the map as an OPML 2.0 document, titled after the file unless --title is given.
--unpin releases nodes pinned in place, so relayout places them too.
Layouts: balanced (default), right, left, down. Themes: classic (default), minimal, dark-ink, high-contrast.`;

class UsageError extends Error {}

type Options = NonNullable<ParseArgsConfig["options"]>;

const OPTIONS: Record<string, Options> = {
	create: {
		outline: { type: "string" },
		note: { type: "string" },
		output: { type: "string", short: "o" },
		root: { type: "string" },
		layout: { type: "string" },
		theme: { type: "string" },
		vault: { type: "string" },
		force: { type: "boolean" },
	},
	outline: { node: { type: "string" }, ids: { type: "boolean" }, json: { type: "boolean" }, opml: { type: "boolean" }, title: { type: "string" } },
	add: { under: { type: "string" }, outline: { type: "string" }, vault: { type: "string" } },
	convert: { layout: { type: "string" }, theme: { type: "string" }, output: { type: "string", short: "o" }, force: { type: "boolean" } },
	relayout: { layout: { type: "string" }, theme: { type: "string" }, unpin: { type: "boolean" } },
	validate: { vault: { type: "string" } },
};

type Values = Record<string, string | boolean | undefined>;

function required(values: Values, name: string, command: string): string {
	const value = values[name];
	if (typeof value !== "string") throw new UsageError(`\`mindmap ${command}\` needs --${name}.`);
	return value;
}

async function readText(path: string): Promise<string> {
	if (path !== "-") return readFileSync(path, "utf8");
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString("utf8");
}

function readCanvas(path: string): CanvasData {
	const text = readFileSync(path, "utf8").replace(/^﻿/, "");
	let data: unknown;
	try {
		// Obsidian writes a new, empty canvas as an empty file or `{}`.
		data = JSON.parse(text.trim() || "{}");
	} catch (e) {
		throw new UsageError(`${path} isn't JSON: ${(e as Error).message}`);
	}
	if (typeof data !== "object" || data === null || Array.isArray(data)) throw new UsageError(`${path} isn't a canvas.`);
	const canvas = data as CanvasData;
	canvas.nodes ??= [];
	canvas.edges ??= [];
	if (!Array.isArray(canvas.nodes) || !Array.isArray(canvas.edges)) throw new UsageError(`${path} isn't a canvas.`);
	return canvas;
}

/** Write next to the file and rename over it, so a reader never sees half a canvas. */
function writeCanvas(path: string, data: CanvasData): void {
	// Write through a link rather than replace it with a file.
	const target = existsSync(path) ? realpathSync(path) : resolve(path);
	mkdirSync(dirname(target), { recursive: true });
	const temporary = `${target}.${process.pid}.tmp`;
	try {
		writeFileSync(temporary, JSON.stringify(data, null, "\t"));
		renameSync(temporary, target);
	} finally {
		rmSync(temporary, { force: true });
	}
}

function refuseOverwrite(path: string, force: boolean): void {
	if (!force && existsSync(path)) throw new UsageError(`${path} already exists. Use --force to replace it.`);
}

/** The vault a map at `canvasPath` is in: --vault, else the nearest folder above it holding .obsidian. */
function vaultOf(canvasPath: string, vaultOption: string | undefined): string | null {
	if (vaultOption !== undefined && !existsSync(vaultOption)) throw new UsageError(`--vault ${vaultOption}: no such folder.`);
	return vaultOption !== undefined ? resolve(vaultOption) : findVault(dirname(resolve(canvasPath)));
}

/**
 * Where to look up embedded files for a map at `canvasPath`. Without a vault, links are written as
 * they are, which is only right if they are already paths from the vault's top.
 */
function embedResolver(canvasPath: string, vaultOption: string | undefined) {
	const vault = vaultOf(canvasPath, vaultOption);
	if (vault === null) return undefined;
	return vaultResolver(vault, canvasPath);
}

/** Say when embeds were written unchecked, because no vault was found. */
function noteUnchecked(result: Result, resolved: boolean): Result {
	if (resolved || !result.data?.nodes.some((n) => n.type === "file")) return result;
	const note = "No Obsidian vault (a folder with .obsidian) above the map, so embedded files were written as linked, unchecked. Pass --vault to look them up.";
	return { ...result, stderr: result.stderr ? `${result.stderr}\n${note}` : note };
}

/** Run a command, writing its canvas to `to`. */
function finish(result: Result, to?: string): number {
	if (result.data && to !== undefined) {
		writeCanvas(to, result.data);
		process.stdout.write(`Wrote ${to}. `);
	}
	if (result.stdout) process.stdout.write(`${result.stdout}\n`);
	if (result.stderr) process.stderr.write(`${result.stderr}\n`);
	return result.exitCode;
}

async function run(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (command === "--version") return finish({ stdout: __VERSION__, stderr: "", exitCode: 0 });
	if (command === undefined || command === "help" || command === "--help" || command === "-h" || rest.includes("--help")) {
		process.stdout.write(`${USAGE}\n`);
		return command === undefined ? 2 : 0;
	}
	const options = OPTIONS[command];
	if (!options) throw new UsageError(`Unknown command "${command}".`);
	const parsed = parseArgs({ args: rest, options, allowPositionals: true, strict: true });
	const values = parsed.values as Values;
	const text = (name: string) => values[name] as string | undefined;
	const file = (): string => {
		const [path, extra] = parsed.positionals;
		if (path === undefined || extra !== undefined) throw new UsageError(`\`mindmap ${command}\` takes one canvas file.`);
		return path;
	};

	switch (command) {
		case "create": {
			if (parsed.positionals.length > 0) throw new UsageError("`mindmap create` takes no file argument. Name the new map with -o.");
			const output = required(values, "output", command);
			refuseOverwrite(output, values.force === true);
			const notePath = text("note");
			if (notePath !== undefined) {
				if (text("outline") !== undefined) throw new UsageError("`mindmap create` takes --outline or --note, not both.");
				if (text("root") !== undefined) throw new UsageError("--root is only for `mindmap create --outline`: a map made from a note has the note as its root.");
				if (!existsSync(notePath)) throw new UsageError(`--note ${notePath}: no such file.`);
				const resolveEmbed = embedResolver(output, text("vault"));
				const note = noteLinkText(vaultOf(output, text("vault")), notePath);
				const result = createFromNote(readFileSync(notePath, "utf8"), note, { layout: text("layout"), theme: text("theme"), resolveEmbed });
				return finish(noteUnchecked(result, resolveEmbed !== undefined), output);
			}
			const list = await readText(required(values, "outline", command));
			const resolveEmbed = embedResolver(output, text("vault"));
			const result = create(list, { root: text("root"), layout: text("layout"), theme: text("theme"), resolveEmbed });
			return finish(noteUnchecked(result, resolveEmbed !== undefined), output);
		}
		case "outline": {
			const path = file();
			const opml = values.opml === true;
			if (opml && (values.ids === true || values.json === true)) throw new UsageError("`mindmap outline --opml` can't be combined with --ids or --json.");
			if (!opml && text("title") !== undefined) throw new UsageError("--title is only for `mindmap outline --opml`.");
			const title = text("title") ?? basename(path).replace(/\.canvas$/, "");
			return finish(outline(readCanvas(path), { node: text("node"), ids: values.ids === true, json: values.json === true, opml, title }));
		}
		case "add": {
			const path = file();
			const under = required(values, "under", command);
			const list = await readText(required(values, "outline", command));
			const resolveEmbed = embedResolver(path, text("vault"));
			// Read after the outline, which may take a while to arrive.
			return finish(noteUnchecked(add(readCanvas(path), under, list, { resolveEmbed }), resolveEmbed !== undefined), path);
		}
		case "convert": {
			const path = file();
			const output = text("output") ?? path;
			if (resolve(output) !== resolve(path)) refuseOverwrite(output, values.force === true);
			return finish(convert(readCanvas(path), { layout: text("layout"), theme: text("theme") }), output);
		}
		case "relayout": {
			const path = file();
			return finish(relayout(readCanvas(path), { layout: text("layout"), theme: text("theme"), unpin: values.unpin === true }), path);
		}
		default: {
			const path = file();
			const vault = vaultOf(path, text("vault"));
			return finish(validate(readCanvas(path), vault === null ? {} : { headingsOf: vaultHeadings(vault, path) }));
		}
	}
}

run(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(error: Error & { code?: string }) => {
		const usage = error instanceof UsageError || error.code?.startsWith("ERR_PARSE_ARGS");
		process.stderr.write(`${error.message}\n${usage ? "Run `mindmap help` for the commands.\n" : ""}`);
		process.exitCode = 2;
	},
);
