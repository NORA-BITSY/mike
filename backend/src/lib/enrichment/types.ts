// Shared shapes for case enrichment (docs/nora-case-enrichment.md).

/** What an enrichment item says. key_fact comes only from the model pass. */
export const ENRICHMENT_KINDS = [
  "person",
  "court",
  "date",
  "case_number",
  "citation",
  "statute",
  "document_type",
  "key_fact",
] as const;
export type EnrichmentKind = (typeof ENRICHMENT_KINDS)[number];

export function isEnrichmentKind(value: unknown): value is EnrichmentKind {
  return typeof value === "string" && (ENRICHMENT_KINDS as readonly string[]).includes(value);
}

/**
 * One finding in one passage. quote is the exact text of the passage at
 * quoteStart; value is the finding in normal form (an ISO date, a case
 * number without spaces, a name).
 */
export type EnrichmentCandidate = {
  kind: EnrichmentKind;
  value: string;
  quote: string;
  quoteStart: number;
  /** Rule or prompt that found it, e.g. "rules:case_number". */
  method: string;
  detail?: Record<string, string>;
};

/** A stored passage: the source text every quote is checked against. */
export type SourcePassage = {
  id: number;
  page: number;
  body: string;
};

export const MAX_VALUE_CHARS = 500;
export const MAX_QUOTE_CHARS = 1000;
