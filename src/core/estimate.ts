/**
 * Guess how big a text node renders, for writing a mind map where there is no Obsidian to measure
 * it (the command-line tool). The guess follows what the plugin measures (`adapter/measure.ts`):
 * the smallest width up to a maximum at which the text wraps no more than it does at the maximum,
 * and the height that shows all of it.
 *
 * It errs on the large side: a box slightly too big looks fine, one too small clips its text. The
 * numbers were taken from Obsidian's default theme and the system font on macOS, and
 * `test/estimate.test.ts` holds them to sizes recorded there (`fixtures/measured-sizes.json`).
 * Nodes sized this way are marked `mindmap.estimated`, so the plugin measures them when it can.
 */

import type { Size } from "./layout";
import { hasEmbed } from "./media";
import { resolveStyles, type ResolvedStyle, type StyleOptions } from "./style";
import type { CanvasData } from "./types";

export interface EstimateOptions {
	minWidth?: number;
	maxWidth?: number;
	style?: StyleOptions;
}

/** The plugin's default limits for fitted text nodes. */
export const FIT_DEFAULTS = { minWidth: 40, maxWidth: 360 } as const;

/** The width of a node with no text: about a short word, so it is easy to see and click. */
export const EMPTY_WIDTH = 80;

/** Obsidian's text size when a style gives none. */
const BASE_FONT_SIZE = 15;
const LINE_HEIGHT = 1.5;
const HEADING_SIZES = [1.618, 1.462, 1.318, 1.188, 1.076, 1];
const HEADING_LINE_HEIGHT = 1.25;
const BLOCK_GAP = 16;
/** Left and right padding of the text, and the room kept for its scrollbar. */
const SIDE_CHROME = 32 + 15;
/** Extra padding a pill-shaped node gets (styles.css). */
const PILL_PADDING = 16;
/**
 * Allowance for fonts a little wider than the one the character widths were taken from. It widens
 * the box, not the text when wrapping it: a line that only just fits would be counted as two.
 */
const SLACK = 1.03;
const IMAGE_HEIGHT = 200;

/**
 * The height of a node holding `content` pixels of text inside `borders`. Obsidian pads the text by
 * more the taller the node is (see `adapter/measure.ts`), so the padding is added until it settles.
 */
function nodeHeight(content: number, borders: number): number {
	const needed = (height: number) => Math.ceil(content + Math.min(16, Math.max(0, height * 0.1 - 3))) + borders + 1;
	let height = needed(0);
	while (needed(height) > height) height = needed(height);
	return height;
}

/** Character widths in hundredths of an em, as the macOS system font draws them at text sizes. */
const WIDTHS: [number, string][] = [
	[24, "ijl"],
	[25, "|"],
	[26, "I"],
	[27, " "],
	[29, "',./:;\\’‘"],
	[30, "!"],
	[35, "ft"],
	[37, "()[]{}"],
	[38, "r"],
	[45, "1“”"],
	[46, "*-•"],
	[47, '"'],
	[49, "`"],
	[50, "?s"],
	[51, "x"],
	[53, "Jkvyz"],
	[54, "_a"],
	[55, "c"],
	[56, "FLe"],
	[57, "nu–"],
	[58, "7Eho"],
	[59, "2"],
	[60, "bdgpq"],
	[61, "5"],
	[62, "03#$+<=>PT^~"],
	[63, "4689S"],
	[64, "RY"],
	[65, "BKZ"],
	[66, "AV"],
	[67, "X"],
	[70, "&"],
	[71, "C"],
	[72, "D"],
	[73, "HNU"],
	[74, "G"],
	[76, "OQw"],
	[79, "…"],
	[86, "Mm"],
	[87, "—"],
	[90, "→"],
	[91, "%@"],
	[96, "W"],
];
const CHAR_WIDTHS = new Map(WIDTHS.flatMap(([width, chars]) => [...chars].map((c) => [c, width / 100] as const)));

/** Scripts written without spaces, which can wrap between any two characters, each about 1em wide. */
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const COMBINING = /[\p{Mn}\p{Me}‍️\u{1f3fb}-\u{1f3ff}]/u;

function charWidth(char: string): number {
	const known = CHAR_WIDTHS.get(char);
	if (known !== undefined) return known;
	if (COMBINING.test(char)) return 0;
	if (WIDE.test(char)) return 0.96;
	if (PICTOGRAPH.test(char)) return 1.1;
	// An accented letter is as wide as the letter.
	return CHAR_WIDTHS.get(char.normalize("NFD")[0] ?? "") ?? 0.64;
}

// ---------------------------------------------------------------------------
// Markdown

/** A run of text drawn one way: `scale` widens it (bold, code), `extra` adds ems (icons, padding). */
interface Run {
	text: string;
	scale: number;
	extra: number;
}

const INLINE = new RegExp(
	[
		String.raw`(?<image>!\[\[[^\]]*\.(?:png|jpe?g|gif|svg|webp|bmp|avif)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\([^)]*\))`,
		String.raw`!?\[\[(?<target>[^\]|]+)(?:\|(?<alias>[^\]]*))?\]\]`,
		String.raw`\[(?<label>[^\]]*)\]\((?<href>[^)]*)\)`,
		String.raw`(?<url>https?://\S+)`,
		String.raw`\x60(?<code>[^\x60]+)\x60`,
		String.raw`\*\*(?<bold>.+?)\*\*|__(?<bold2>.+?)__`,
		String.raw`~~(?<strike>.+?)~~|==(?<mark>.+?)==`,
		String.raw`(?<![\w*])\*(?<italic>[^*\s][^*]*?)\*(?![\w*])|(?<![\w_])_(?<italic2>[^_\s][^_]*?)_(?![\w_])`,
		String.raw`\\(?<escaped>[\\\x60*_{}\[\]()#+\-.!~=>|])`,
	].join("|"),
	"gi",
);

function parseInline(text: string, bold: number, scale = 1): { runs: Run[]; images: number } {
	const runs: Run[] = [];
	let images = 0;
	let end = 0;
	const push = (value: string, runScale = scale, extra = 0) => runs.push({ text: value, scale: runScale, extra });
	const nested = (value: string, runScale: number) => {
		const inner = parseInline(value, bold, runScale);
		runs.push(...inner.runs);
		images += inner.images;
	};
	for (const match of text.matchAll(INLINE)) {
		push(text.slice(end, match.index));
		end = match.index + match[0].length;
		const g = match.groups as Record<string, string | undefined>;
		if (g.image !== undefined) images++;
		else if (g.target !== undefined) push(g.alias || g.target.replace(/#\^?/g, " > "));
		else if (g.label !== undefined) {
			nested(g.label, scale);
			// External links are followed by a small icon.
			if (/^[a-z][a-z0-9+.-]*:/i.test(g.href ?? "")) push("", scale, 0.9);
		} else if (g.url !== undefined) push(g.url, scale, 0.9);
		// Smaller monospace type, with padding around it.
		else if (g.code !== undefined) runs.push({ text: g.code, scale: -0.55 * scale, extra: 0.5 });
		else if (g.escaped !== undefined) push(g.escaped);
		else if (g.bold !== undefined || g.bold2 !== undefined) nested((g.bold ?? g.bold2) as string, scale * bold);
		else nested((g.strike ?? g.mark ?? g.italic ?? g.italic2) as string, scale);
	}
	push(text.slice(end));
	return { runs: runs.filter((r) => r.text !== "" || r.extra > 0), images };
}

interface Block {
	/** Font size and line height, as multiples of the node's font size. */
	size: number;
	lineHeight: number;
	/** Room on the left (list markers, quote bars), in the node's ems. */
	indent: number;
	runs: Run[];
	/** A blank line or a heading separates this block from the one before. */
	gap: boolean;
	/** Extra height, in the node's ems (list item padding). */
	pad: number;
}

/** `bold` is how much wider bold text is than the node's own. */
function parseBlocks(markdown: string, bold: number): { blocks: Block[]; images: number } {
	const blocks: Block[] = [];
	let images = 0;
	let gap = false;
	let fenced = false;
	const text = markdown.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/g, "");
	for (const line of text.split("\n")) {
		if (/^\s*(```|~~~)/.test(line)) {
			fenced = !fenced;
			gap = blocks.length > 0;
			continue;
		}
		if (fenced) {
			blocks.push({ size: 0.875, lineHeight: LINE_HEIGHT, indent: 1.5, runs: [{ text: line || " ", scale: -0.62, extra: 0 }], gap, pad: 0 });
			gap = false;
			continue;
		}
		if (line.trim() === "") {
			gap = blocks.length > 0;
			continue;
		}
		const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
		const list = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+(?:\[.\]\s+)?(.*)$/.exec(line);
		const quote = /^\s*>\s?(.*)$/.exec(line);
		let block: Omit<Block, "runs" | "gap">;
		let content = line.trim();
		if (heading) {
			block = { size: HEADING_SIZES[(heading[1] as string).length - 1] as number, lineHeight: HEADING_LINE_HEIGHT, indent: 0, pad: 0 };
			content = heading[2] as string;
		} else if (list) {
			const level = 1 + Math.floor((list[1] as string).replace(/\t/g, "  ").length / 2);
			block = { size: 1, lineHeight: LINE_HEIGHT, indent: 1.9 * level, pad: 0.2 };
			content = list[2] as string;
		} else if (quote) {
			block = { size: 1, lineHeight: LINE_HEIGHT, indent: 1.75, pad: 0 };
			content = quote[1] as string;
		} else {
			block = { size: 1, lineHeight: LINE_HEIGHT, indent: 0, pad: 0 };
		}
		const inline = parseInline(content, bold, heading ? bold : 1);
		images += inline.images;
		if (inline.images > 0 && inline.runs.every((r) => r.text.trim() === "")) continue;
		blocks.push({ ...block, runs: inline.runs, gap: gap || (!!heading && blocks.length > 0) });
		gap = !!heading;
	}
	return { blocks, images };
}

// ---------------------------------------------------------------------------
// Wrapping

/** A piece of a line that isn't broken unless it is wider than the whole line. */
interface Word {
	width: number;
	/** The space before it, dropped if it starts a line. */
	space: number;
	/** The widths of its characters, for breaking it when it doesn't fit. */
	chars: number[];
}

/** The words of a block, in pixels. A negative run scale means a monospace font. */
function words(runs: Run[], fontSize: number): Word[] {
	const out: Word[] = [];
	let word: Word | null = null;
	let space = 0;
	const flush = () => {
		if (word) out.push(word);
		word = null;
	};
	const add = (width: number) => {
		word ??= { width: 0, space, chars: [] };
		space = 0;
		word.width += width;
		word.chars.push(width);
	};
	for (const run of runs) {
		const mono = run.scale < 0;
		const px = (em: number) => em * fontSize;
		for (const char of run.text) {
			if (/\s/.test(char)) {
				flush();
				space += px(mono ? -run.scale : charWidth(" ") * run.scale);
				continue;
			}
			const width = px(mono ? (WIDE.test(char) ? 1 : -run.scale) : charWidth(char) * run.scale);
			if (WIDE.test(char)) {
				flush();
				add(width);
				flush();
				continue;
			}
			add(width);
			// A line can also break after these. Longer words are split wherever the line ends.
			if (char === "-" || char === "?") flush();
		}
		if (run.extra > 0) add(run.extra * fontSize);
	}
	flush();
	return out;
}

/** Greedy wrapping: the number of lines, and the width of the longest. */
function wrap(list: Word[], available: number): { lines: number; longest: number } {
	let lines = 1;
	let line = 0;
	let longest = 0;
	const room = Math.max(1, available);
	const newLine = () => {
		longest = Math.max(longest, line);
		lines++;
		line = 0;
	};
	for (const word of list) {
		const lead = line === 0 ? 0 : word.space;
		if (line + lead + word.width <= room) {
			line += lead + word.width;
			continue;
		}
		if (line > 0) newLine();
		if (word.width <= room) {
			line = word.width;
			continue;
		}
		for (const width of word.chars) {
			if (line > 0 && line + width > room) newLine();
			line += width;
		}
	}
	return { lines, longest: Math.max(longest, line) };
}

/** How big a text node holding `text` in this style renders. */
function estimateText(text: string, style: ResolvedStyle, limits: { minWidth: number; maxWidth: number }): Size {
	const fontSize = style.fontSize ?? BASE_FONT_SIZE;
	const border = style.borderWidth ?? 1;
	const underline = style.shape === "underline";
	const sideChrome = SIDE_CHROME + (underline ? 0 : 2 * border) + (style.shape === "pill" ? PILL_PADDING : 0);
	const height = (content: number) => nodeHeight(content, underline ? border : 2 * border);

	if (text.trim() === "") {
		return { width: Math.min(limits.maxWidth, Math.max(limits.minWidth, EMPTY_WIDTH)), height: height(fontSize * LINE_HEIGHT) };
	}

	// Bold text is a little wider, unless the node is bold already.
	const { blocks, images } = parseBlocks(text, (style.fontWeight ?? 400) < 600 ? 1.04 : 1);
	const measured = blocks.map((block) => ({ block, words: words(block.runs, fontSize * block.size), indent: block.indent * fontSize }));
	const lay = (contentWidth: number) => measured.map((m) => wrap(m.words, contentWidth - m.indent));
	const count = (lines: { lines: number }[]) => lines.reduce((sum, l) => sum + l.lines, 0);

	const widest = limits.maxWidth - sideChrome;
	const atWidest = lay(widest);
	const lineCount = count(atWidest);
	let content: number;
	if (lineCount === measured.length) {
		content = Math.max(0, ...atWidest.map((l, i) => l.longest + (measured[i]?.indent ?? 0)));
	} else {
		// The narrowest width that takes no more lines than the widest.
		let lo = 0;
		let hi = widest;
		while (hi - lo > 1) {
			const mid = (lo + hi) / 2;
			if (count(lay(mid)) <= lineCount) hi = mid;
			else lo = mid;
		}
		content = hi;
	}

	let tall = 0;
	measured.forEach(({ block }, i) => {
		if (block.gap) tall += BLOCK_GAP;
		tall += (atWidest[i]?.lines ?? 1) * fontSize * block.size * block.lineHeight + block.pad * fontSize;
	});
	tall += images * IMAGE_HEIGHT;

	// A single character can't wrap, so Obsidian lets it into the padding and shrinks the node.
	const width = images > 0 ? limits.maxWidth : [...text.trim()].length === 1 ? limits.minWidth : Math.ceil(content * SLACK + sideChrome);
	return { width: Math.min(limits.maxWidth, Math.max(limits.minWidth, width)), height: height(tall) };
}

/**
 * The nodes whose size is still an estimate, waiting to be measured. A node that embeds an image
 * or PDF is never measured (see `hasEmbed`), so it keeps its estimate and isn't waiting.
 */
export function estimatedIds(data: CanvasData): string[] {
	return data.nodes.filter((n) => n.type === "text" && n.mindmap?.estimated === true && !hasEmbed(n.text ?? "")).map((n) => n.id);
}

/** Estimated sizes for the text nodes among `ids` that are in a tree. */
export function estimateSizes(data: CanvasData, ids: Iterable<string>, options: EstimateOptions = {}): Map<string, Size> {
	const limits = { minWidth: options.minWidth ?? FIT_DEFAULTS.minWidth, maxWidth: options.maxWidth ?? FIT_DEFAULTS.maxWidth };
	const styles = resolveStyles(data, options.style);
	const nodes = new Map(data.nodes.map((n) => [n.id, n]));
	const out = new Map<string, Size>();
	for (const id of ids) {
		const node = nodes.get(id);
		const info = styles.get(id);
		if (!node || !info || node.type !== "text") continue;
		out.set(id, estimateText(node.text ?? "", info.style, limits));
	}
	return out;
}
