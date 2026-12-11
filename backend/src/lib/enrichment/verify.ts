// The quote check: every enrichment item must quote its source exactly.
//
// The source is a stored search passage: the text layer of one page of the
// filed PDF (or of its OCR copy), with runs of white space made single
// spaces. An item is kept only when the passage holds its quote, character
// for character, at the offset the item names. The database repeats this
// check in a trigger, so an item that slips past this file still cannot be
// stored. What the check proves: the words are in the document's text
// layer on that page. What it cannot prove: that the text layer matches
// what the page shows (OCR errors pass through), or that the value drawn
// from the quote is the right reading of it.

import {
  MAX_QUOTE_CHARS,
  MAX_VALUE_CHARS,
  type EnrichmentCandidate,
  type SourcePassage,
} from "./types";

/** True when the passage holds the quote exactly at quoteStart. */
export function quoteHolds(c: Pick<EnrichmentCandidate, "quote" | "quoteStart">, body: string): boolean {
  if (!c.quote || c.quote.length > MAX_QUOTE_CHARS) return false;
  if (!Number.isInteger(c.quoteStart) || c.quoteStart < 0) return false;
  return body.slice(c.quoteStart, c.quoteStart + c.quote.length) === c.quote;
}

export function candidateValid(c: EnrichmentCandidate, body: string): boolean {
  const value = c.value?.trim();
  return Boolean(value) && value.length <= MAX_VALUE_CHARS && quoteHolds(c, body);
}

function escapeRx(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Where a quote from a model sits in a passage. An exact match wins; else
 * the same words with any white space between them (models re-space text).
 * Nothing else is forgiven: a changed word, letter case or punctuation mark
 * is not found. The quote returned is the passage's own text.
 */
export function locateQuote(quote: string, body: string): { quote: string; quoteStart: number } | null {
  const q = quote.trim();
  if (!q || q.length > MAX_QUOTE_CHARS) return null;
  const exact = body.indexOf(q);
  if (exact >= 0) return { quote: q, quoteStart: exact };
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  const m = new RegExp(words.map(escapeRx).join("\\s+")).exec(body);
  return m ? { quote: m[0], quoteStart: m.index } : null;
}

export type Verified = { accepted: Array<EnrichmentCandidate & { passageId: number; page: number }>; rejected: number };

/**
 * Keep the candidates whose quote holds in their passage, once each:
 * neighbouring passages of a page overlap, so the same finding on the same
 * page is kept from the first passage that has it.
 */
export function verifyCandidates(
  found: Array<{ passage: SourcePassage; candidates: EnrichmentCandidate[] }>,
): Verified {
  const accepted: Verified["accepted"] = [];
  const seen = new Set<string>();
  let rejected = 0;
  for (const { passage, candidates } of found) {
    for (const c of candidates) {
      if (!candidateValid(c, passage.body)) {
        rejected++;
        continue;
      }
      const key = `${c.kind}\u0000${c.value}\u0000${passage.page}\u0000${c.quote}`;
      if (seen.has(key)) continue;
      seen.add(key);
      accepted.push({ ...c, value: c.value.trim(), passageId: passage.id, page: passage.page });
    }
  }
  return { accepted, rejected };
}
