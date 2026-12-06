/** A 16-character hex id, the same shape Obsidian gives canvas nodes and edges. */
export function randomId(): string {
	const bytes = new Uint8Array(8);
	globalThis.crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Deterministic ids for tests: `${prefix}1`, `${prefix}2`, ... */
export function sequentialIds(prefix = "n"): () => string {
	let next = 1;
	return () => `${prefix}${next++}`;
}
