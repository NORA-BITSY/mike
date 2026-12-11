// Near-duplicate and attached-copy detection for case documents
// (docs/nora-ingest-hygiene.md). A rewrite in TypeScript of the MinHash
// approach used in the earlier LitDB work, adapted to page-cited records.
//
// Each page with enough text gets a MinHash signature over its 5-word
// shingles. A document's signature is the element-wise minimum of its page
// signatures, which is exactly the MinHash of all its pages' shingles. From
// those, two findings:
//
//   near_duplicate  two documents with mostly the same text (estimated
//                   Jaccard >= 0.80): the same filing scanned twice, a
//                   re-filed copy with a new stamp, a proposed and a signed
//                   order with the same body.
//   contained       most pages of a shorter document match pages of a
//                   longer one: a filing re-attached as an exhibit, or a
//                   docket bundle that holds a document also filed alone.
//
// Exact copies (same SHA-256) are reported as same_bytes. Nothing here
// changes or hides a document: findings are for a person to look at.
//
// Candidates come from locality-sensitive hashing (16 bands of 4 rows), so
// the work grows with the number of pages, not with its square. A bucket
// shared by very many pages is boilerplate (a court's cover sheet, a blank
// form) and is skipped rather than compared.

export const SIGNATURE_VERSION = "minhash-page-2026-12-11.1";
export const NUM_PERM = 64;
export const SHINGLE_WORDS = 5;
const BANDS = 16;
const ROWS = NUM_PERM / BANDS;
/** A page needs this many shingles (about 40 words) to be compared. */
export const MIN_PAGE_SHINGLES = 36;
export const NEAR_DUPLICATE_THRESHOLD = 0.8;
export const PAGE_MATCH_THRESHOLD = 0.85;
/** Share of the shorter document's text pages that must match. */
export const CONTAINED_SHARE = 0.8;
/** Buckets larger than this are boilerplate and are not expanded. */
const MAX_BUCKET = 40;

export type PageSignature = {
  /** 1-based page in the document as filed. */
  page: number;
  /** Distinct shingles on the page. */
  shingles: number;
  sig: number[];
};

export type SignedDocument = {
  id: string;
  sha256: string;
  /** Pages of the document in all, text or not. */
  pageCount: number;
  pages: PageSignature[];
};

export type DuplicateFinding =
  | { kind: "same_bytes"; documents: [string, string] }
  | { kind: "near_duplicate"; documents: [string, string]; similarity: number }
  | {
      kind: "contained";
      /** The shorter document. */
      part: string;
      /** The longer document it appears in. */
      within: string;
      /** Pages of `within` where the matched pages are. */
      pages: { from: number; to: number };
      matchedPages: number;
      partPages: number;
      similarity: number;
    };

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function fmix32(input: number): number {
  let h = input;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// Fixed per-permutation coefficients, so signatures stay comparable across
// processes and releases (a change here needs a SIGNATURE_VERSION bump).
const COEFF_A: number[] = [];
const COEFF_B: number[] = [];
for (let i = 0; i < NUM_PERM; i++) {
  COEFF_A.push((fmix32(0x9e3779b9 + i * 2) | 1) >>> 0);
  COEFF_B.push(fmix32(0x7f4a7c15 + i * 2 + 1));
}

export function shingles(text: string, size = SHINGLE_WORDS): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  if (words.length === 0) return out;
  if (words.length < size) {
    out.add(words.join(" "));
    return out;
  }
  for (let i = 0; i + size <= words.length; i++) out.add(words.slice(i, i + size).join(" "));
  return out;
}

export function minhash(set: Set<string>): number[] {
  const sig = new Array<number>(NUM_PERM).fill(0xffffffff);
  for (const s of set) {
    const h = fnv1a(s);
    for (let i = 0; i < NUM_PERM; i++) {
      const v = fmix32((Math.imul(COEFF_A[i], h) + COEFF_B[i]) >>> 0);
      if (v < sig[i]) sig[i] = v;
    }
  }
  return sig;
}

/** Signatures for the pages with enough text to compare. */
export function pageSignatures(pages: readonly string[]): PageSignature[] {
  const out: PageSignature[] = [];
  pages.forEach((text, index) => {
    const set = shingles(text ?? "");
    if (set.size < MIN_PAGE_SHINGLES) return;
    out.push({ page: index + 1, shingles: set.size, sig: minhash(set) });
  });
  return out;
}

export function documentSignature(pages: readonly PageSignature[]): number[] | null {
  if (pages.length === 0) return null;
  const sig = pages[0].sig.slice();
  for (const p of pages.slice(1)) {
    for (let i = 0; i < NUM_PERM; i++) if (p.sig[i] < sig[i]) sig[i] = p.sig[i];
  }
  return sig;
}

export function estimateJaccard(a: readonly number[], b: readonly number[]): number {
  let same = 0;
  for (let i = 0; i < NUM_PERM; i++) if (a[i] === b[i]) same++;
  return same / NUM_PERM;
}

/** Whether a stored signature has the shape this code makes. */
export function isPageSignature(value: unknown): value is PageSignature {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<PageSignature>;
  return (
    Number.isInteger(v.page) &&
    (v.page as number) >= 1 &&
    Number.isInteger(v.shingles) &&
    Array.isArray(v.sig) &&
    v.sig.length === NUM_PERM &&
    v.sig.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff)
  );
}

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

function candidatePairs<T>(items: readonly T[], sigOf: (item: T) => readonly number[]): Array<[number, number]> {
  const seen = new Set<string>();
  const pairs: Array<[number, number]> = [];
  for (let band = 0; band < BANDS; band++) {
    const buckets = new Map<string, number[]>();
    items.forEach((item, idx) => {
      const sig = sigOf(item);
      const key = sig.slice(band * ROWS, band * ROWS + ROWS).join(".");
      const bucket = buckets.get(key);
      if (bucket) bucket.push(idx);
      else buckets.set(key, [idx]);
    });
    for (const bucket of buckets.values()) {
      if (bucket.length < 2 || bucket.length > MAX_BUCKET) continue;
      for (let i = 0; i < bucket.length; i++) {
        for (let j = i + 1; j < bucket.length; j++) {
          const k = `${bucket[i]}:${bucket[j]}`;
          if (seen.has(k)) continue;
          seen.add(k);
          pairs.push([bucket[i], bucket[j]]);
        }
      }
    }
  }
  return pairs;
}

const round = (n: number) => Math.round(n * 100) / 100;
const ordered = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export function findDuplicates(docs: readonly SignedDocument[]): DuplicateFinding[] {
  const findings: DuplicateFinding[] = [];
  const paired = new Set<string>();

  // Exact copies (possible across sides: each side may file the same bytes).
  const bySha = new Map<string, string[]>();
  for (const d of docs) bySha.set(d.sha256, [...(bySha.get(d.sha256) ?? []), d.id]);
  for (const ids of bySha.values()) {
    const sorted = [...ids].sort();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        findings.push({ kind: "same_bytes", documents: [sorted[i], sorted[j]] });
        paired.add(`${sorted[i]}|${sorted[j]}`);
      }
    }
  }

  // Whole-document near duplicates.
  const signed = docs
    .map((d) => ({ doc: d, sig: documentSignature(d.pages) }))
    .filter((x): x is { doc: SignedDocument; sig: number[] } => x.sig !== null);
  for (const [i, j] of candidatePairs(signed, (x) => x.sig)) {
    const [a, b] = ordered(signed[i].doc.id, signed[j].doc.id);
    if (paired.has(`${a}|${b}`)) continue;
    const similarity = estimateJaccard(signed[i].sig, signed[j].sig);
    if (similarity < NEAR_DUPLICATE_THRESHOLD) continue;
    paired.add(`${a}|${b}`);
    findings.push({ kind: "near_duplicate", documents: [a, b], similarity: round(similarity) });
  }

  // Pages of one document matching pages of another.
  const pages: Array<{ doc: number; page: PageSignature }> = [];
  docs.forEach((d, doc) => d.pages.forEach((page) => pages.push({ doc, page })));
  // best[part][within] = page of `part` -> best { page of within, score }
  const best = new Map<string, Map<number, { page: number; score: number }>>();
  const note = (part: number, within: number, partPage: number, withinPage: number, score: number) => {
    const key = `${part}>${within}`;
    const m = best.get(key) ?? new Map<number, { page: number; score: number }>();
    const prior = m.get(partPage);
    if (!prior || score > prior.score) m.set(partPage, { page: withinPage, score });
    best.set(key, m);
  };
  for (const [i, j] of candidatePairs(pages, (x) => x.page.sig)) {
    const a = pages[i];
    const b = pages[j];
    if (a.doc === b.doc) continue;
    const score = estimateJaccard(a.page.sig, b.page.sig);
    if (score < PAGE_MATCH_THRESHOLD) continue;
    note(a.doc, b.doc, a.page.page, b.page.page, score);
    note(b.doc, a.doc, b.page.page, a.page.page, score);
  }
  for (const [key, matches] of best) {
    const [partIdx, withinIdx] = key.split(">").map(Number);
    const part = docs[partIdx];
    const within = docs[withinIdx];
    // The part must be the shorter one; equal lengths are near duplicates.
    if (part.pages.length >= within.pages.length) continue;
    if (part.pageCount >= within.pageCount) continue;
    const [a, b] = ordered(part.id, within.id);
    if (paired.has(`${a}|${b}`)) continue;
    const needed = Math.max(1, Math.ceil(part.pages.length * CONTAINED_SHARE));
    if (matches.size < needed) continue;
    const hits = [...matches.values()];
    findings.push({
      kind: "contained",
      part: part.id,
      within: within.id,
      pages: { from: Math.min(...hits.map((h) => h.page)), to: Math.max(...hits.map((h) => h.page)) },
      matchedPages: matches.size,
      partPages: part.pages.length,
      similarity: round(hits.reduce((s, h) => s + h.score, 0) / hits.length),
    });
    paired.add(`${a}|${b}`);
  }

  const rank = { same_bytes: 0, near_duplicate: 1, contained: 2 } as const;
  return findings.sort((x, y) => rank[x.kind] - rank[y.kind] || firstId(x).localeCompare(firstId(y)));
}

function firstId(f: DuplicateFinding): string {
  return f.kind === "contained" ? f.part : f.documents[0];
}
