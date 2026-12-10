/**
 * Images, PDFs and other attachments in a mind map.
 *
 * An embed written inside a text node (`![[photo.png]]`) renders, but the plugin fits text nodes to
 * their text, which shrinks the node to its minimum and undoes any resize. So an outline item that
 * is nothing but an embed becomes a standard JSON Canvas `file` node instead, which Obsidian draws
 * as the image or PDF viewer and which keeps the size it is given.
 *
 * - `parseEmbed` recognises an item that is a single embed: `![[path]]`, `![[path#page=3]]`,
 *   `![[path|300]]` (a width), or `![alt](path)` with a local path.
 * - `imageSize` reads an image's pixel size from the start of its bytes (PNG, JPEG, GIF, WebP).
 * - `mediaSize` is the size a new file node gets.
 */

import type { Size } from "./layout";

export interface EmbedRef {
	/** The link as written, without its subpath: a vault path, a relative path or a file name. */
	link: string;
	/** `#page=3`, `#Heading` or `#^block`, including the `#`. */
	subpath?: string;
	/** A width asked for in the embed (`|300` or `|300x200`). */
	width?: number;
	height?: number;
}

export interface ResolvedEmbed {
	/** The file's path in the vault. */
	path: string;
	/** The image's size in pixels, when known. */
	natural?: Size;
}

/** Finds the vault file an embed names, or null if there is none. */
export type EmbedResolver = (embed: EmbedRef) => ResolvedEmbed | null;

const WIKI = /^!\[\[([^\]|#]*)(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/;
const MARKDOWN = /^!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const DIMENSIONS = /^(\d{1,5})(?:x(\d{1,5}))?$/;

function dimensions(hint: string | undefined): Pick<EmbedRef, "width" | "height"> {
	const match = DIMENSIONS.exec((hint ?? "").trim());
	if (!match) return {};
	const width = Number(match[1]);
	const height = match[2] === undefined ? undefined : Number(match[2]);
	return width > 0 ? { width, ...(height ? { height } : {}) } : {};
}

function splitSubpath(target: string): { link: string; subpath?: string } {
	const hash = target.indexOf("#");
	if (hash < 0) return { link: target };
	const subpath = target.slice(hash);
	return { link: target.slice(0, hash), ...(subpath.length > 1 ? { subpath } : {}) };
}

/** The embed an outline item consists of, or null if it is anything more (or less) than one. */
export function parseEmbed(text: string): EmbedRef | null {
	const trimmed = text.trim();
	const wiki = WIKI.exec(trimmed);
	if (wiki) {
		const link = (wiki[1] ?? "").trim();
		if (link === "") return null;
		const subpath = wiki[2] && wiki[2].length > 1 ? wiki[2] : undefined;
		return { link, ...(subpath ? { subpath } : {}), ...dimensions(wiki[3]) };
	}
	const md = MARKDOWN.exec(trimmed);
	if (md) {
		const raw = (md[2] ?? md[3] ?? "").trim();
		if (raw === "" || SCHEME.test(raw)) return null;
		let target = raw;
		try {
			target = decodeURI(raw);
		} catch {
			// Not percent-encoded after all: keep it as written.
		}
		const { link, subpath } = splitSubpath(target);
		if (link === "") return null;
		const alt = md[1] ?? "";
		const hint = alt.includes("|") ? alt.slice(alt.lastIndexOf("|") + 1) : alt;
		return { link, ...(subpath ? { subpath } : {}), ...dimensions(hint) };
	}
	return null;
}

const ANY_EMBED = /!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]+\)/;

/**
 * Whether text embeds something (`![[file]]` or `![alt](path)`). The plugin doesn't fit such a text
 * node to its text: the embed loads after the text renders, so fitting would shrink the node and
 * undo any resize.
 */
export function hasEmbed(text: string): boolean {
	return ANY_EMBED.test(text);
}

/** How a file node is written back into an outline: as an embed, so it reads back as a file node. */
export function embedText(file: string, subpath?: string): string {
	return `![[${file}${subpath ?? ""}]]`;
}

const IMAGE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i;

export function isImagePath(path: string): boolean {
	return IMAGE.test(path);
}

/** Default sizes for new file nodes, in canvas units. */
export const MEDIA_SIZES = {
	imageWidth: 400,
	/** A tall image is narrowed so the node is no taller than this. */
	imageMaxHeight: 600,
	pdf: { width: 400, height: 520 },
	other: { width: 400, height: 300 },
} as const;

/** The size a new file node for `path` gets. */
export function mediaSize(path: string, embed: Pick<EmbedRef, "width" | "height"> = {}, natural?: Size): Size {
	const lower = path.toLowerCase();
	if (isImagePath(lower)) {
		const ratio = natural && natural.width > 0 && natural.height > 0 ? natural.height / natural.width : 3 / 4;
		if (embed.width !== undefined) {
			return { width: embed.width, height: embed.height ?? Math.max(1, Math.round(embed.width * ratio)) };
		}
		let width: number = MEDIA_SIZES.imageWidth;
		let height = Math.round(width * ratio);
		if (height > MEDIA_SIZES.imageMaxHeight) {
			height = MEDIA_SIZES.imageMaxHeight;
			width = Math.max(1, Math.round(height / ratio));
		}
		return { width, height };
	}
	const base = lower.endsWith(".pdf") ? MEDIA_SIZES.pdf : MEDIA_SIZES.other;
	return { width: embed.width ?? base.width, height: embed.height ?? base.height };
}

// ---------------------------------------------------------------------------
// Image headers

const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
const u16be = (b: Uint8Array, i: number) => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number) => u16le(b, i) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number) => (b[i] ?? 0) * 2 ** 24 + u16be(b, i + 1) * 256 + (b[i + 3] ?? 0);

function jpegSize(b: Uint8Array): Size | null {
	let i = 2;
	while (i + 9 < b.length) {
		if (b[i] !== 0xff) return null;
		const marker = b[i + 1] as number;
		if (marker === 0xff) {
			i++;
			continue;
		}
		// Start of frame markers (baseline, progressive, ...), but not DHT, JPG or DAC.
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return { width: u16be(b, i + 7), height: u16be(b, i + 5) };
		}
		i += 2 + u16be(b, i + 2);
	}
	return null;
}

/** An image's size in pixels, from its first bytes (64 KiB is plenty), or null if it can't tell. */
export function imageSize(bytes: Uint8Array): Size | null {
	const b = bytes;
	let size: Size | null = null;
	if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && ascii(b, 12, 4) === "IHDR") {
		size = { width: u32be(b, 16), height: u32be(b, 20) };
	} else if (b.length >= 10 && ascii(b, 0, 3) === "GIF") {
		size = { width: u16le(b, 6), height: u16le(b, 8) };
	} else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
		size = jpegSize(b);
	} else if (b.length >= 30 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
		const chunk = ascii(b, 12, 4);
		if (chunk === "VP8X") size = { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
		else if (chunk === "VP8L") {
			const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
			size = { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
		} else if (chunk === "VP8 ") size = { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
	}
	return size && size.width > 0 && size.height > 0 ? size : null;
}
