/**
 * Colour helpers for styling: parsing hex colours, tinting, and matching a colour to JSON Canvas's
 * six preset colours (proposal section 2.3).
 */

export interface Rgb {
	r: number;
	g: number;
	b: number;
}

/**
 * The spec's preset colours ("1" to "6"). Viewers choose their own shades, so these are nominal:
 * Obsidian's light-theme values, used only to decide whether a colour is close enough to a preset.
 */
export const PRESETS: Readonly<Record<string, string>> = {
	"1": "#e93147", // red
	"2": "#ec7500", // orange
	"3": "#e0ac00", // yellow
	"4": "#08b94e", // green
	"5": "#00bfbc", // cyan
	"6": "#7852ee", // purple
};

/** How far (Euclidean, in RGB units) a colour may be from a preset and still be written as one. */
export const PRESET_TOLERANCE = 48;

/** Whether `value` is one of the preset names. Own keys only: `"toString"` and the like are not presets. */
export function isPreset(value: string): boolean {
	return Object.hasOwn(PRESETS, value);
}

export function parseColor(value: string): Rgb | null {
	if (isPreset(value)) return parseColor(PRESETS[value] as string);
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
	if (!m) return null;
	let hex = m[1] as string;
	if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
	const n = Number.parseInt(hex, 16);
	return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function isColor(value: unknown): value is string {
	return typeof value === "string" && parseColor(value) !== null;
}

export function toHex({ r, g, b }: Rgb): string {
	const part = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
	return `#${part(r)}${part(g)}${part(b)}`;
}

/**
 * A colour as CSS can use it: a preset becomes its hex value (a bare "4" is not a CSS colour), and
 * anything else is returned as it is. For CSS variables only; the file keeps presets as presets.
 */
export function cssColor(value: string): string {
	return isPreset(value) ? (PRESETS[value] as string) : value;
}

/** Mix `color` towards `towards` by `amount` (0: unchanged, 1: `towards`). Returns hex. */
export function mix(color: string, towards: string, amount: number): string {
	const a = parseColor(color);
	const b = parseColor(towards);
	if (!a || !b) return color;
	const t = Math.min(1, Math.max(0, amount));
	return toHex({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
}

function distance(a: Rgb, b: Rgb): number {
	return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

/**
 * The JSON Canvas `color` value for a colour: a preset ("1" to "6") when one is within
 * `PRESET_TOLERANCE`, otherwise lowercase hex. Presets stay presets. Unparseable input: undefined.
 */
export function canvasColor(value: string): string | undefined {
	if (isPreset(value)) return value;
	const rgb = parseColor(value);
	if (!rgb) return undefined;
	let best: string | undefined;
	let bestDistance = Infinity;
	for (const [preset, hex] of Object.entries(PRESETS)) {
		const d = distance(rgb, parseColor(hex) as Rgb);
		if (d < bestDistance) {
			best = preset;
			bestDistance = d;
		}
	}
	return bestDistance <= PRESET_TOLERANCE ? best : toHex(rgb);
}
