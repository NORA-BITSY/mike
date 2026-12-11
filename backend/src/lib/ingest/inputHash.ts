// Input hashes for derived outputs (docs/nora-ingest-hygiene.md).
//
// Every derived row (a search index, a case-number check, an enrichment
// pass) records one hash of everything that decided its content: the bytes
// it was made from, the settings that mattered, and the version of the code
// that made it. A job recomputes the hash before doing any work and skips
// when the stored one is equal. Changing an input, or bumping a stage's
// version when its code changes, makes exactly the affected rows stale.
//
// The hash is SHA-256 over a canonical JSON form (object keys sorted, no
// whitespace), so the order in which inputs are listed never matters.

import crypto from "node:crypto";

/** Each stage's version. Bump one when its code changes what it produces. */
export const STAGE_VERSIONS = {
  /** Passages (lib/search/passages.ts), embeddings and page signatures. */
  search_index: "search-index-2026-12-11.1",
  /** The case-number check (lib/caseNumber.ts) and its second OCR pass. */
  case_number_check: "case-number-check-2026-12-11.1",
} as const;

export type Stage = keyof typeof STAGE_VERSIONS | "enrichment_rules" | "enrichment_model";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json | undefined };

export function canonicalJson(value: Json | undefined): string {
  if (value === undefined || value === null) return "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("input hashes take finite numbers only");
  }
  return JSON.stringify(value);
}

/** The input hash of one stage run: 64 lowercase hex characters. */
export function inputHash(stage: Stage, version: string, inputs: { [key: string]: Json | undefined }): string {
  return crypto
    .createHash("sha256")
    .update(canonicalJson({ stage, version, inputs }))
    .digest("hex");
}

/**
 * Whether a stored derived row is still current. A row with no hash (made
 * before hashes were kept) or a failed row is never current.
 */
export function isCurrent(stored: { input_hash?: string | null; status?: string | null } | null, expected: string): boolean {
  if (!stored || !stored.input_hash) return false;
  if (stored.status === "failed") return false;
  return stored.input_hash === expected;
}
