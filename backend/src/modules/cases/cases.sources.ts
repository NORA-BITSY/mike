// Where a case document's bytes came from, kept beside the append-only
// filing record (docs/nora-ingest-hygiene.md): the Dropbox content hash of
// each import, so an unchanged file is not downloaded again and a dry run
// can say what an import would do.

import type { Db } from "../../lib/supabase";

/** This side's case documents imported from bytes with this Dropbox hash. */
export async function findImportedByDropboxHash(
  db: Db,
  caseId: string,
  sideId: string,
  contentHash: string,
): Promise<string[]> {
  if (!/^[0-9a-f]{64}$/.test(contentHash)) return [];
  const { data, error } = await db
    .from("nora_case_document_sources")
    .select("case_document_id")
    .eq("case_id", caseId)
    .eq("side_id", sideId)
    .eq("dropbox_content_hash", contentHash);
  if (error) throw error;
  return ((data ?? []) as Array<{ case_document_id: string }>).map((r) => r.case_document_id);
}

/**
 * Keep the Dropbox hash of a filed import. Derived and best effort: without
 * it a later import of the same file downloads it again and is still caught
 * as a duplicate by its SHA-256.
 */
export async function recordDropboxSource(
  db: Db,
  input: { caseDocumentId: string; caseId: string; sideId: string; contentHash: string },
): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(input.contentHash)) return;
  const { error } = await db.from("nora_case_document_sources").upsert(
    {
      case_document_id: input.caseDocumentId,
      case_id: input.caseId,
      side_id: input.sideId,
      dropbox_content_hash: input.contentHash,
    },
    { onConflict: "case_document_id" },
  );
  if (error) {
    console.error("[case-import] could not record the Dropbox source hash", {
      kind: (error as { code?: string }).code ?? "insert.failed",
    });
  }
}
