// Ingestion hygiene on a case (docs/nora-ingest-hygiene.md): possible
// duplicate documents, and a dry run of a Dropbox import.
//
// Duplicates are computed when read, from the page signatures the search
// index job stores, over only the documents the reader may see (the same
// rule as the document list). They are findings for a person to look at:
// nothing is merged, hidden or withdrawn.
//
// The dry run reads the caller's Dropbox listing and this side's own
// import record. It downloads, queues and files nothing, and it says for
// each file what an import would do with it.

import { mapWithConcurrency } from "../../lib/concurrency";
import { inventoryDropboxFiles, type InventoryEntry, type InventoryReport, type KnownSource } from "../../lib/ingest/dropboxInventory";
import {
  findDuplicates,
  isPageSignature,
  SIGNATURE_VERSION,
  type DuplicateFinding,
  type SignedDocument,
} from "../../lib/ingest/nearDuplicates";
import {
  DropboxError,
  dropboxAccessToken,
  getDropboxMetadata,
  isDropboxId,
  listDropboxFolder,
  type DropboxEntry,
} from "../../lib/integrations/dropbox";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import { acceptsCaseFileName, MAX_CASE_FILE_BYTES, MAX_DROPBOX_IMPORT_FILES, readCaseDocuments } from "./cases.documents";
import { isRecord, requireMembership } from "./cases.shared";

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

export type CaseDuplicatesView = {
  findings: DuplicateFinding[];
  /** Live documents the caller may see. */
  documents: number;
  /** Of those, how many have signatures yet (the search index makes them). */
  signed: number;
  method: string;
};

export async function getCaseDuplicates(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<CaseDuplicatesView>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const docs = await readCaseDocuments(db, input.caseId, input.userId);
  if (!docs.ok) return docs;
  const live = docs.data.filter((d) => !d.withdrawn_at);
  const { data, error } = await db.rpc("nora_case_document_signatures_for", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
  });
  if (error) return internalFailure(error);
  const rows = (data ?? []) as Array<{
    case_document_id: string;
    content_sha256: string;
    method: string;
    page_count: number;
    pages: unknown;
  }>;
  const signedById = new Map(rows.filter((r) => r.method === SIGNATURE_VERSION).map((r) => [r.case_document_id, r]));
  const signed: SignedDocument[] = live.map((d) => {
    const row = signedById.get(d.id);
    const pages = row && Array.isArray(row.pages) ? row.pages.filter(isPageSignature) : [];
    return { id: d.id, sha256: d.content_sha256, pageCount: row?.page_count ?? d.page_count ?? 0, pages };
  });
  return ok({
    findings: findDuplicates(signed),
    documents: live.length,
    signed: live.filter((d) => signedById.has(d.id)).length,
    method: SIGNATURE_VERSION,
  });
}

// ---------------------------------------------------------------------------
// Dropbox import dry run
// ---------------------------------------------------------------------------

/** Most files one dry run lists (ten pages of Dropbox's listing). */
export const MAX_DRY_RUN_FILES = 5000;

export type DropboxDryRunView = InventoryReport & {
  /** True when the folder held more files than one dry run lists. */
  truncated: boolean;
  batch_limit: number;
};

function dropboxFailure(error: DropboxError) {
  if (error.kind === "dropbox.not_found") return failure("not_found", error.userMessage);
  if (error.kind === "dropbox.rate_limited") return failure("unavailable", error.userMessage);
  return failure("conflict", error.userMessage);
}

const toInventory = (e: DropboxEntry): InventoryEntry => ({
  id: e.id,
  name: e.name,
  path: e.path,
  size: e.size,
  contentHash: e.contentHash,
});

export async function dryRunCaseDropboxImport(
  db: Db,
  input: { userId: string; caseId: string; body: unknown },
): Promise<ServiceResult<DropboxDryRunView>> {
  const body = isRecord(input.body) ? input.body : {};
  const ids = body.file_ids;
  const folder = body.folder;
  const byIds = ids !== undefined;
  if (byIds === (folder !== undefined)) {
    return failure("validation", "A dry run takes either file_ids or a folder.");
  }
  if (
    byIds &&
    (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_DROPBOX_IMPORT_FILES || !ids.every(isDropboxId))
  ) {
    return failure("validation", `file_ids must list 1 to ${MAX_DROPBOX_IMPORT_FILES} Dropbox file ids.`);
  }
  if (
    !byIds &&
    (typeof folder !== "string" ||
      folder.length > 1024 ||
      !(folder === "" || folder.startsWith("/") || isDropboxId(folder)))
  ) {
    return failure("validation", 'folder must be "" (the root), a "/path" or an "id:..." folder id.');
  }
  const recursive = body.recursive !== false;

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  let entries: InventoryEntry[] = [];
  let truncated = false;
  try {
    const token = await dropboxAccessToken(db, input.userId);
    if (byIds) {
      const unique = [...new Set(ids as string[])];
      const found = await mapWithConcurrency(unique, 6, async (id) => {
        try {
          return await getDropboxMetadata(token, id);
        } catch (error) {
          if (error instanceof DropboxError && error.kind === "dropbox.not_found") return null;
          throw error;
        }
      });
      entries = found.filter((e): e is DropboxEntry => !!e && e.kind === "file").map(toInventory);
    } else {
      let cursor: string | undefined;
      for (;;) {
        const page = await listDropboxFolder(token, { path: folder as string, cursor, recursive });
        entries.push(...page.entries.filter((e) => e.kind === "file").map(toInventory));
        if (entries.length >= MAX_DRY_RUN_FILES) {
          truncated = page.hasMore || entries.length > MAX_DRY_RUN_FILES;
          entries = entries.slice(0, MAX_DRY_RUN_FILES);
          break;
        }
        if (!page.hasMore) break;
        cursor = page.cursor;
      }
    }
  } catch (error) {
    if (error instanceof DropboxError) return dropboxFailure(error);
    return internalFailure(error);
  }

  // What this side already holds from Dropbox, live documents only.
  const docs = await readCaseDocuments(db, input.caseId, input.userId);
  if (!docs.ok) return docs;
  const ours = docs.data.filter((d) => d.side_id === seat.data.side_id && !d.withdrawn_at && d.source === "dropbox");
  let known: KnownSource[] = ours.map((d) => ({ sourceRef: d.source_ref, contentHash: null }));
  if (ours.length > 0) {
    const { data, error } = await db
      .from("nora_case_document_sources")
      .select("case_document_id, dropbox_content_hash")
      .eq("case_id", input.caseId)
      .eq("side_id", seat.data.side_id);
    if (error) return internalFailure(error);
    const hashes = new Map(
      ((data ?? []) as Array<{ case_document_id: string; dropbox_content_hash: string }>).map((r) => [
        r.case_document_id,
        r.dropbox_content_hash,
      ]),
    );
    known = ours.map((d) => ({ sourceRef: d.source_ref, contentHash: hashes.get(d.id) ?? null }));
  }

  const report = inventoryDropboxFiles(entries, known, {
    maxBytes: MAX_CASE_FILE_BYTES,
    batchLimit: MAX_DROPBOX_IMPORT_FILES,
    accepts: acceptsCaseFileName,
  });
  return ok({ ...report, truncated, batch_limit: MAX_DROPBOX_IMPORT_FILES });
}
