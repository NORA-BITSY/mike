// A case's shared documents, their passages and their verified enrichment
// as one JSON Lines file (docs/nora-case-enrichment.md).
//
// Record shapes follow LocalRAG Studio's nora-collection-export/2 (MIT):
// chunk, entity, mention and claim carry that format's field names, so a
// reader of one can read the other. Differences: one .jsonl file instead of
// a zip, no original files or embeddings, a page on every quoted record, and
// a final seal record.
//
// The seal is the Phase 6 report export's: SHA-256 over canonical JSON,
// Ed25519-signed when MANIFEST_SIGNING_KEY is set (lib/manifestSigning).
// It covers the exact bytes of every line before it, so any edit, added
// line or dropped line breaks it. verifyCaseExportJsonl checks the seal,
// the signature when present, and that every quote is in its chunk.

import crypto from "crypto";

import { canonicalize, digestManifestBody, sealManifest } from "../manifestSigning";

export const CASE_EXPORT_SCHEMA = "nora-case-export/1";
export const CASE_EXPORT_FOLLOWS = "nora-collection-export/2";
const SIGNING_CONTEXT = "mike-project-manifest-v1";

export type ExportDocument = {
  id: string;
  title: string;
  filed_on: string | null;
  side_id: string;
  /** "shared", or "side" for the exporting side's own private document. */
  visibility: string;
  content_sha256: string;
};

export type ExportPassage = {
  id: number;
  case_document_id: string;
  page_start: number;
  page_end: number;
  passage_index: number;
  body: string;
};

export type ExportItem = {
  id: number;
  case_document_id: string;
  passage_id: number;
  page: number;
  kind: string;
  value: string;
  detail: Record<string, unknown> | null;
  quote: string;
  quote_start: number;
  source: "rules" | "model";
  method: string;
  model: string | null;
};

export type CaseExportInput = {
  case: { id: string; case_number: string | null; title: string };
  exportedAt: string;
  /**
   * Set when the exporter opted in to their own side's private documents:
   * the side they belong to. The manifest records it and every private
   * document is marked, so the seal covers the fact.
   */
  ownPrivateOf?: string | null;
  documents: ExportDocument[];
  passages: ExportPassage[];
  items: ExportItem[];
};

type Rec = Record<string, unknown> & { record: string };

const chunkId = (passageId: number) => `chunk:${passageId}`;

function entityId(type: string, normalized: string): string {
  return `entity:${crypto.createHash("sha256").update(`${type}\u0000${normalized}`).digest("hex").slice(0, 16)}`;
}

function byId<T extends { id: string | number }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The records, in file order, before the seal. */
export function caseExportRecords(input: CaseExportInput): Rec[] {
  if (!input.ownPrivateOf && input.documents.some((d) => d.visibility !== "shared")) {
    throw new Error("private document in a shared-only export");
  }
  if (input.ownPrivateOf && input.documents.some((d) => d.visibility !== "shared" && d.side_id !== input.ownPrivateOf)) {
    throw new Error("another side's private document in an export");
  }
  const docIds = new Set(input.documents.map((d) => d.id));
  const passages = input.passages.filter((p) => docIds.has(p.case_document_id));
  const passageIds = new Set(passages.map((p) => p.id));
  const items = input.items.filter((i) => passageIds.has(i.passage_id) && docIds.has(i.case_document_id));

  const entities = new Map<string, { id: string; label: string; normalized: string; type: string; mentions_count: number }>();
  const mentions: Rec[] = [];
  const claims: Rec[] = [];
  const attributes: Rec[] = [];
  for (const i of [...items].sort(byId)) {
    const quoted = {
      chunk_id: chunkId(i.passage_id),
      document_id: i.case_document_id,
      page: i.page,
      quote: i.quote,
      start_char: i.quote_start,
      end_char: i.quote_start + i.quote.length,
      method: i.method,
      source: i.source,
      model: i.model,
    };
    if (i.kind === "key_fact") {
      claims.push({ record: "claim", id: `claim:${i.id}`, claim_text: i.value, status: "source_asserted", ...quoted });
    } else if (i.kind === "document_type") {
      attributes.push({ record: "attribute", id: `attribute:${i.id}`, name: "document_type", value: i.value, ...quoted });
    } else {
      const id = entityId(i.kind, i.value);
      const e = entities.get(id) ?? { id, label: i.value, normalized: i.value, type: i.kind, mentions_count: 0 };
      e.mentions_count++;
      entities.set(id, e);
      mentions.push({
        record: "mention",
        id: `mention:${i.id}`,
        entity_id: id,
        confidence: null,
        detail: i.detail ?? {},
        ...quoted,
      });
    }
  }

  const documents = [...input.documents].sort(byId).map((d) => ({ record: "document", ...d }));
  const chunks = [...passages].sort(byId).map((p) => ({
    record: "chunk",
    id: chunkId(p.id),
    document_id: p.case_document_id,
    ordinal: p.passage_index,
    text: p.body,
    locator: p.page_start === p.page_end ? `page ${p.page_start}` : `pages ${p.page_start}-${p.page_end}`,
    page_start: p.page_start,
    page_end: p.page_end,
  }));

  const manifest: Rec = {
    record: "manifest",
    export_schema: CASE_EXPORT_SCHEMA,
    follows: CASE_EXPORT_FOLLOWS,
    case: input.case,
    exported_at: input.exportedAt,
    scope: input.ownPrivateOf ? "shared_and_own_side_private" : "shared_documents_only",
    private_material: input.ownPrivateOf
      ? {
          included: true,
          side_id: input.ownPrivateOf,
          documents: input.documents.filter((d) => d.visibility !== "shared").length,
          warning: "Contains this side's private documents. Do not hand this file to another side.",
        }
      : { included: false },
    counts: {
      documents: documents.length,
      chunks: chunks.length,
      entities: entities.size,
      mentions: mentions.length,
      claims: claims.length,
      attributes: attributes.length,
    },
    note:
      "Every quote was found verbatim in its chunk, which is the document's text layer for that page with white space collapsed. " +
      "Values drawn from quotes (dates, names, types) are readings, not verified facts. Embeddings and original files are not exported.",
  };

  return [
    manifest,
    ...documents,
    ...chunks,
    ...[...entities.values()].sort(byId).map((e) => ({ record: "entity", ...e })),
    ...mentions,
    ...claims,
    ...attributes,
  ];
}

function sealBody(lines: string[]) {
  const recordsSha = crypto.createHash("sha256");
  for (const line of lines) recordsSha.update(`${line}\n`, "utf8");
  return { export_schema: CASE_EXPORT_SCHEMA, record_count: lines.length, records_sha256: recordsSha.digest("hex") };
}

/** The whole file: one canonical JSON record per line, the seal last. */
export function buildCaseExportJsonl(input: CaseExportInput): string {
  const lines = caseExportRecords(input).map(canonicalize);
  const seal = { record: "seal", ...sealManifest(sealBody(lines)) };
  return `${lines.join("\n")}\n${canonicalize(seal)}\n`;
}

export type ExportCheck =
  | { ok: true; signed: boolean; records: number }
  | { ok: false; reason: string };

/**
 * Check a file made by buildCaseExportJsonl. A signature proves who sealed
 * it only if the public key came from the deployment, not from the file.
 */
export function verifyCaseExportJsonl(text: string, opts: { publicKeyHex?: string } = {}): ExportCheck {
  const all = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  if (all.length < 2) return { ok: false, reason: "too_short" };
  const lines = all.slice(0, -1);
  let seal: Record<string, unknown>;
  try {
    seal = JSON.parse(all[all.length - 1]) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "seal_unreadable" };
  }
  if (seal.record !== "seal") return { ok: false, reason: "seal_missing" };
  const body = sealBody(lines);
  if (seal.records_sha256 !== body.records_sha256 || seal.record_count !== body.record_count) {
    return { ok: false, reason: "records_changed" };
  }
  const digest = digestManifestBody(body);
  if ((seal.digest as { value?: string } | undefined)?.value !== digest.value) return { ok: false, reason: "digest_mismatch" };
  const sig = seal.signature as { public_key?: string; value?: string } | null | undefined;
  if (opts.publicKeyHex && !sig) return { ok: false, reason: "unsigned" };
  if (sig) {
    const keyHex = opts.publicKeyHex ?? sig.public_key ?? "";
    if (opts.publicKeyHex && sig.public_key !== opts.publicKeyHex) return { ok: false, reason: "other_key" };
    try {
      const key = crypto.createPublicKey({
        key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(keyHex, "hex")]),
        format: "der",
        type: "spki",
      });
      const payload = Buffer.concat([Buffer.from(`${SIGNING_CONTEXT}\0`, "utf8"), Buffer.from(digest.value, "hex")]);
      if (!crypto.verify(null, payload, key, Buffer.from(sig.value ?? "", "hex"))) {
        return { ok: false, reason: "bad_signature" };
      }
    } catch {
      return { ok: false, reason: "bad_signature" };
    }
  }
  // Every quote is in its chunk at the offsets given.
  const chunks = new Map<string, string>();
  const records = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  for (const r of records) if (r.record === "chunk") chunks.set(r.id as string, r.text as string);
  for (const r of records) {
    if (typeof r.quote !== "string") continue;
    const text = chunks.get(r.chunk_id as string);
    if (text === undefined || text.slice(r.start_char as number, r.end_char as number) !== r.quote) {
      return { ok: false, reason: "quote_not_in_chunk" };
    }
  }
  return { ok: true, signed: Boolean(sig), records: lines.length };
}
