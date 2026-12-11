// Cutting a document's page texts into short passages for search
// (docs/nora-case-search.md). A passage never crosses a page, so every
// result can cite the exact page it came from. A long page is cut into
// overlapping windows of words so each passage fits the embedding model.

export type Passage = {
  /** 1-based page in the document as filed. */
  pageStart: number;
  pageEnd: number;
  body: string;
};

/** Words per passage: about 300 model tokens, under bge-small's 512. */
export const PASSAGE_WORDS = 220;
/** Words repeated between neighbouring passages of one page. */
export const PASSAGE_OVERLAP = 40;
/** A page with fewer letters than this is treated as empty. */
const MIN_LETTERS = 12;
/** Stored passages are capped (the column allows 4000 characters). */
const MAX_PASSAGE_CHARS = 3800;

function normalize(text: string): string {
  return text.replace(/\u0000/g, "").replace(/\s+/g, " ").trim();
}

export function passagesFromPages(
  pages: readonly string[],
  opts: { words?: number; overlap?: number } = {},
): Passage[] {
  const size = Math.max(20, opts.words ?? PASSAGE_WORDS);
  const overlap = Math.min(Math.max(0, opts.overlap ?? PASSAGE_OVERLAP), size - 1);
  const out: Passage[] = [];
  pages.forEach((raw, index) => {
    const text = normalize(raw ?? "");
    if ((text.match(/\p{L}/gu)?.length ?? 0) < MIN_LETTERS) return;
    const words = text.split(/\s+/);
    const page = index + 1;
    for (let start = 0; start < words.length; start += size - overlap) {
      const body = words.slice(start, start + size).join(" ").slice(0, MAX_PASSAGE_CHARS);
      out.push({ pageStart: page, pageEnd: page, body });
      if (start + size >= words.length) break;
    }
  });
  return out;
}
