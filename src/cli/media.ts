/**
 * Finding the vault files that embeds in an outline name, for the `mindmap` tool.
 *
 * A file node holds the file's path in the vault, so `![[photo.png]]` has to be turned into, say,
 * `Attachments/photo.png`. The vault is the nearest folder above the canvas holding `.obsidian`,
 * unless `--vault` names it. Links are resolved the way Obsidian does: a path from the vault's top,
 * then a path from the canvas's folder, then any file whose path ends with the link (a bare file
 * name), the one nearest the canvas winning. Matching ignores case, as Obsidian's does.
 */

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { imageSize, isImagePath, type EmbedRef, type EmbedResolver, type ResolvedEmbed } from "../core/media";
import { noteHeadings, type NoteHeading } from "../core/note";

/** The nearest folder at or above `from` that holds `.obsidian`, or null. */
export function findVault(from: string): string | null {
	let dir = resolve(from);
	for (;;) {
		if (existsSync(join(dir, ".obsidian"))) return dir;
		const up = dirname(dir);
		if (up === dir) return null;
		dir = up;
	}
}

const SKIP = new Set([".obsidian", ".git", ".trash", "node_modules"]);

/** Every file in the vault, as vault paths with `/`. */
function listFiles(vault: string): string[] {
	const out: string[] = [];
	const walk = (dir: string, prefix: string) => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (SKIP.has(entry.name)) continue;
			const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
			if (entry.isDirectory()) walk(join(dir, entry.name), path);
			else if (entry.isFile()) out.push(path);
		}
	};
	walk(vault, "");
	return out;
}

/** Collapse `.` and `..` in a `/` path. Null if it climbs out of the vault. */
function normalizePath(path: string): string | null {
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (parts.length === 0) return null;
			parts.pop();
		} else parts.push(part);
	}
	return parts.join("/");
}

function readImageSize(file: string): ResolvedEmbed["natural"] {
	let fd: number | undefined;
	try {
		fd = openSync(file, "r");
		const buffer = new Uint8Array(Math.min(65536, statSync(file).size));
		readSync(fd, buffer, 0, buffer.length, 0);
		return imageSize(buffer) ?? undefined;
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** Folders two vault paths share, from the top: more means nearer. */
function sharedFolders(a: string, b: string): number {
	const x = a.split("/").slice(0, -1);
	const y = b.split("/").slice(0, -1);
	let n = 0;
	while (n < x.length && n < y.length && x[n] === y[n]) n++;
	return n;
}

/** A resolver for embeds in an outline for the canvas at `canvasPath`, in `vault`. */
export function vaultResolver(vault: string, canvasPath: string): EmbedResolver {
	const canvasInVault = relative(vault, resolve(canvasPath)).split(sep).join("/");
	const canvasDir = canvasInVault.includes("/") ? canvasInVault.slice(0, canvasInVault.lastIndexOf("/")) : "";
	let files: string[] | null = null;
	let byLower: Map<string, string> | null = null;
	const index = () => {
		files ??= listFiles(vault);
		byLower ??= new Map(files.map((f) => [f.toLowerCase(), f]));
		return { files, byLower };
	};

	const find = (link: string): string | null => {
		const { files, byLower } = index();
		const exact = (path: string | null) => (path === null ? null : (byLower.get(path.toLowerCase()) ?? null));
		const fromTop = normalizePath(link);
		const fromCanvas = normalizePath(canvasDir === "" ? link : `${canvasDir}/${link}`);
		const direct = exact(fromTop) ?? exact(fromCanvas);
		if (direct) return direct;
		if (link.startsWith("./") || link.startsWith("../")) return null;
		const tail = `/${(fromTop ?? link).toLowerCase()}`;
		const matches = files.filter((f) => `/${f.toLowerCase()}`.endsWith(tail));
		if (matches.length === 0) return null;
		// Nearest the canvas first, then the shortest path, then alphabetical.
		matches.sort((a, b) => sharedFolders(b, canvasInVault) - sharedFolders(a, canvasInVault) || a.length - b.length || a.localeCompare(b));
		return matches[0] as string;
	};

	return (embed: EmbedRef): ResolvedEmbed | null => {
		const link = embed.link.replace(/\\/g, "/").replace(/^\/+/, "");
		// Obsidian links to notes without their extension.
		const path = find(link) ?? (/\.[^/.]+$/.test(link) ? null : find(`${link}.md`));
		if (path === null) return null;
		const natural = isImagePath(path) ? readImageSize(join(vault, ...path.split("/"))) : undefined;
		return natural ? { path, natural } : { path };
	};
}

/**
 * The text that names the note at `notePath` in a link: its name, or its path from the vault's top
 * when another note shares the name. Outside a vault, its name.
 */
export function noteLinkText(vault: string | null, notePath: string): string {
	const name = basename(notePath).replace(/\.md$/i, "");
	if (vault === null) return name;
	const inVault = relative(vault, resolve(notePath)).split(sep).join("/");
	if (inVault.startsWith("../")) return name;
	const lower = `${name.toLowerCase()}.md`;
	const shared = listFiles(vault).filter((f) => (f.includes("/") ? f.slice(f.lastIndexOf("/") + 1) : f).toLowerCase() === lower).length > 1;
	return shared ? inVault.replace(/\.md$/i, "") : name;
}

/** The headings of the note a link names, found as an embed's file is, or null if it isn't a note in the vault. */
export function vaultHeadings(vault: string, canvasPath: string): (note: string) => NoteHeading[] | null {
	const find = vaultResolver(vault, canvasPath);
	return (note) => {
		const found = find({ link: note });
		if (!found || !/\.md$/i.test(found.path)) return null;
		try {
			return noteHeadings(readFileSync(join(vault, ...found.path.split("/")), "utf8"));
		} catch {
			return null;
		}
	};
}
