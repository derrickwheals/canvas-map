/**
 * Mind maps made from a note: its headings become branches, each linking back to its section.
 *
 * - `noteOutline` turns a note into one outline item: the root `**[[Note]]**`, a child per heading
 *   (nested by level) labelled `Heading [[Note#Heading|↗]]`, and each section's bulleted lists under
 *   its heading. Prose, tables, quotes and code are left out. A first heading that is the note's
 *   title (the only top-level heading, or one with the note's name) isn't a branch: what is under it
 *   goes straight under the root, which already links to the note.
 * - `noteHeadings` and `headingAnchor` say which headings a note has and how a link names one, so
 *   that `sectionLinks` found in a map's labels can be checked against the note.
 *
 * How Obsidian names a heading in a link was confirmed in the app (docs/spike-findings.md).
 */

import { parseOutline, type OutlineItem } from "./outline";

export interface NoteHeading {
	level: number;
	text: string;
}

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const BULLET = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

/** The note's lines without its front matter. */
function bodyLines(markdown: string): string[] {
	const lines = markdown.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
	if (lines[0]?.trim() === "---") {
		const end = lines.findIndex((line, i) => i > 0 && (line.trim() === "---" || line.trim() === "..."));
		if (end > 0) return lines.slice(end + 1);
	}
	return lines;
}

interface Block {
	heading?: NoteHeading;
	lines: string[];
}

/** The note split at its headings, outside code blocks. The first block is whatever comes before the first heading. */
function blocks(markdown: string): Block[] {
	const out: Block[] = [{ lines: [] }];
	let fence: string | null = null;
	for (const line of bodyLines(markdown)) {
		const current = out.at(-1) as Block;
		const opens = FENCE.exec(line);
		if (fence !== null) {
			if (opens && (opens[1] as string)[0] === fence[0] && (opens[1] as string).length >= fence.length && line.trim() === opens[1]) fence = null;
			current.lines.push("");
			continue;
		}
		if (opens) {
			fence = opens[1] as string;
			// A code block ends any list before it.
			current.lines.push("");
			current.lines.push("```");
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading && (heading[2] ?? "").trim() !== "") {
			out.push({ heading: { level: (heading[1] as string).length, text: (heading[2] as string).trim() }, lines: [] });
			continue;
		}
		current.lines.push(line);
	}
	return out;
}

/** Every heading in the note, in order, skipping code blocks and front matter. */
export function noteHeadings(markdown: string): NoteHeading[] {
	return blocks(markdown).flatMap((b) => (b.heading ? [b.heading] : []));
}

/** How a link names a heading: the characters a link can't hold become spaces. */
export function headingAnchor(text: string): string {
	return text
		.replace(/%%/g, " ")
		.replace(/[#|^:[\]\\]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** `[[note#Heading|↗]]`, the link a branch made from a heading carries. */
export function sectionLink(note: string, heading: string): string {
	return `[[${note}#${headingAnchor(heading)}|↗]]`;
}

/**
 * The bulleted lists in a section's lines, as outline items. A list runs from a bullet until a line
 * that is neither a bullet, indented under one, nor blank.
 */
function sectionItems(lines: string[]): OutlineItem[] {
	const items: OutlineItem[] = [];
	let run: string[] = [];
	const flush = () => {
		// A continuation line indented oddly makes the list unreadable as a whole: keep its bullets.
		if (run.length > 0) items.push(...(parseOutline(run.join("\n")) ?? parseOutline(run.filter((l) => BULLET.test(l)).join("\n")) ?? []));
		run = [];
	};
	for (const line of lines) {
		if (BULLET.test(line)) run.push(line);
		else if (run.length > 0 && line.trim() === "") run.push(line);
		else if (run.length > 0 && /^[ \t]+\S/.test(line)) run.push(line);
		else flush();
	}
	flush();
	return items;
}

/**
 * A note as an outline: the root links to the note, each heading becomes a branch linking to its
 * section, and each section's lists go under its heading. `note` is the link text for the note,
 * as `[[note]]` would name it from the map.
 */
export function noteOutline(markdown: string, note: string): OutlineItem {
	const parts = blocks(markdown);
	const intro = parts[0] as Block;
	const sections = parts.slice(1);
	const root: OutlineItem = { text: `**[[${note}]]**`, children: sectionItems(intro.lines) };

	// The note's title, when it is a heading, is what the root stands for: a first heading that is
	// the only one at the top level, or that has the note's name.
	const levels = sections.map((s) => (s.heading as NoteHeading).level);
	const top = Math.min(...levels);
	const first = sections[0]?.heading;
	const name = note.slice(note.lastIndexOf("/") + 1);
	const titled =
		first !== undefined &&
		first.level === top &&
		(levels.filter((l) => l === top).length === 1 || headingAnchor(first.text).toLowerCase() === headingAnchor(name).toLowerCase());

	const stack: Array<{ level: number; item: OutlineItem }> = [{ level: 0, item: root }];
	sections.forEach((section, i) => {
		const heading = section.heading as NoteHeading;
		if (titled && i === 0) {
			root.children.push(...sectionItems(section.lines));
			stack[0] = { level: heading.level, item: root };
			return;
		}
		const item: OutlineItem = { text: `${heading.text} ${sectionLink(note, heading.text)}`, children: sectionItems(section.lines) };
		while (stack.length > 1 && (stack.at(-1) as { level: number }).level >= heading.level) stack.pop();
		(stack.at(-1) as { item: OutlineItem }).item.children.push(item);
		stack.push({ level: heading.level, item });
	});
	return root;
}

export interface SectionLink {
	/** The note, as the link names it. */
	note: string;
	/** The heading, as the link names it (the last part of a nested `#A#B`). */
	heading: string;
}

/** Links to a heading of a note in a label: `[[Note#Heading]]` and `[[Note#Heading|text]]`, not embeds or block links. */
export function sectionLinks(text: string): SectionLink[] {
	const out: SectionLink[] = [];
	for (const match of text.matchAll(/(!?)\[\[([^\]|#]*)#([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
		if (match[1] === "!") continue;
		const heading = (match[3] as string).split("#").filter((p) => p.trim() !== "").at(-1);
		if (heading === undefined || heading.startsWith("^")) continue;
		out.push({ note: (match[2] as string).trim(), heading: heading.trim() });
	}
	return out;
}

/** Whether the note has a heading that the link's heading names, as Obsidian matches them (ignoring case). */
export function hasHeading(headings: readonly NoteHeading[], linked: string): boolean {
	const wanted = headingAnchor(linked).toLowerCase();
	return headings.some((h) => headingAnchor(h.text).toLowerCase() === wanted);
}
