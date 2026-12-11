// An inventory-only dry run of a Dropbox import (docs/nora-ingest-hygiene.md).
// Reads only Dropbox's file listing: nothing is downloaded, queued or filed.
// It says, for each file, what an import would do with it, and adds up the
// counts and bytes, so a person can see the shape of a folder before they
// bring it into a case.

export type InventoryEntry = {
  id: string;
  name: string;
  path: string;
  size: number | null;
  contentHash: string | null;
};

/** What the side already holds that came from Dropbox. */
export type KnownSource = {
  /** Dropbox file id the document was imported from. */
  sourceRef: string | null;
  /** Dropbox content hash of the bytes as imported. */
  contentHash: string | null;
};

export type InventoryVerdict =
  | "new"
  | "changed_since_import"
  | "previously_imported"
  | "already_filed"
  | "same_bytes_filed"
  | "repeat_in_selection"
  | "unsupported_type"
  | "too_large";

export type NameProblem =
  | "control_characters"
  | "leading_or_trailing_space"
  | "path_too_long"
  | "no_extension"
  | "reserved_characters";

export type InventoryFile = {
  id: string;
  name: string;
  path: string;
  size: number | null;
  verdict: InventoryVerdict;
  name_problems: NameProblem[];
};

export type InventoryReport = {
  files: InventoryFile[];
  totals: {
    files: number;
    bytes: number;
    would_import: number;
    would_import_bytes: number;
    by_verdict: Record<InventoryVerdict, number>;
    by_extension: Record<string, number>;
    name_problems: number;
  };
  /** Ids an import would take, in listing order; at most `batchLimit`. */
  import_file_ids: string[];
  /** True when more files would import than one import takes. */
  over_batch_limit: boolean;
};

const MAX_PATH = 260;

export function nameProblems(entry: Pick<InventoryEntry, "name" | "path">): NameProblem[] {
  const out: NameProblem[] = [];
  if (/[\u0000-\u001f\u007f]/.test(entry.name)) out.push("control_characters");
  if (entry.name !== entry.name.trim()) out.push("leading_or_trailing_space");
  if (entry.path.length > MAX_PATH) out.push("path_too_long");
  if (!/\.[A-Za-z0-9]{1,8}$/.test(entry.name)) out.push("no_extension");
  if (/[<>:"|?*\\]/.test(entry.name)) out.push("reserved_characters");
  return out;
}

export function extensionOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return m ? m[1].toLowerCase() : "(none)";
}

export function inventoryDropboxFiles(
  entries: readonly InventoryEntry[],
  known: readonly KnownSource[],
  opts: { maxBytes: number; batchLimit: number; accepts: (name: string) => boolean },
): InventoryReport {
  const filedHashes = new Set(known.map((k) => k.contentHash).filter((h): h is string => !!h));
  const filedById = new Map<string, Set<string | null>>();
  for (const k of known) {
    if (!k.sourceRef) continue;
    const set = filedById.get(k.sourceRef) ?? new Set<string | null>();
    set.add(k.contentHash);
    filedById.set(k.sourceRef, set);
  }

  const by_verdict: Record<InventoryVerdict, number> = {
    new: 0,
    changed_since_import: 0,
    previously_imported: 0,
    already_filed: 0,
    same_bytes_filed: 0,
    repeat_in_selection: 0,
    unsupported_type: 0,
    too_large: 0,
  };
  const by_extension: Record<string, number> = {};
  const seenIds = new Set<string>();
  const seenHashes = new Set<string>();
  const files: InventoryFile[] = [];
  const wouldImport: InventoryFile[] = [];
  let bytes = 0;
  let wouldBytes = 0;
  let problems = 0;

  for (const e of entries) {
    const ext = extensionOf(e.name);
    by_extension[ext] = (by_extension[ext] ?? 0) + 1;
    bytes += e.size ?? 0;
    const name_problems = nameProblems(e);
    if (name_problems.length > 0) problems++;

    let verdict: InventoryVerdict;
    const priorHashes = filedById.get(e.id);
    if (!opts.accepts(e.name)) verdict = "unsupported_type";
    else if (e.size !== null && e.size > opts.maxBytes) verdict = "too_large";
    else if (seenIds.has(e.id) || (e.contentHash && seenHashes.has(e.contentHash))) verdict = "repeat_in_selection";
    else if (priorHashes && e.contentHash && priorHashes.has(e.contentHash)) verdict = "already_filed";
    else if (e.contentHash && filedHashes.has(e.contentHash)) verdict = "same_bytes_filed";
    // Imported before without a kept hash: the import downloads it again and
    // its SHA-256 decides whether it is new.
    else if (priorHashes && priorHashes.has(null)) verdict = "previously_imported";
    else if (priorHashes) verdict = "changed_since_import";
    else verdict = "new";

    seenIds.add(e.id);
    if (e.contentHash) seenHashes.add(e.contentHash);
    by_verdict[verdict]++;
    const file: InventoryFile = { id: e.id, name: e.name, path: e.path, size: e.size, verdict, name_problems };
    files.push(file);
    if (verdict === "new" || verdict === "changed_since_import" || verdict === "previously_imported") {
      wouldImport.push(file);
      wouldBytes += e.size ?? 0;
    }
  }

  return {
    files,
    totals: {
      files: files.length,
      bytes,
      would_import: wouldImport.length,
      would_import_bytes: wouldBytes,
      by_verdict,
      by_extension,
      name_problems: problems,
    },
    import_file_ids: wouldImport.slice(0, opts.batchLimit).map((f) => f.id),
    over_batch_limit: wouldImport.length > opts.batchLimit,
  };
}
