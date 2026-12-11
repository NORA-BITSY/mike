// Business logic + data access for the jurisdiction-pack editor
// (docs/jurisdiction-pack-editor.md).
//
// The bundled packs are read-only here: a case always runs on a bundled
// version. A draft is the base version plus the caller's append-only edits;
// its files, its problems and its effect on a case are derived on every
// read and never stored. A finished draft is exported as a version directory
// and shipped through a pull request, which is where it becomes a pack.
//
// Drafts are private to the user who started them: every query filters by
// that user, and a draft of somebody else is "not found".

import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import {
  PACK_FILES,
  compareVersions,
  diffEvaluations,
  exportFiles,
  getPack,
  isReservedPath,
  listPacks,
  parsePointer,
  replayDraft,
  validatePack,
  type CaseDiff,
  type LoadedPack,
  type PackEdit,
  type PackFile,
  type PackProblem,
  type RejectedEdit,
} from "../../lib/jurisdictionPacks";
import { evaluateCaseWithDraftPack } from "../cases/cases.service";

const DRAFT_NOT_FOUND = "Draft not found.";
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const MAX_REASON = 2000;
const MAX_VALUE_BYTES = 60_000;

export interface PackDraftRow {
  id: string;
  pack_id: string;
  base_version: string;
  version: string;
  note: string;
  discarded_at: string | null;
  created_at: string;
}

export interface PackDraftEditRow extends PackEdit {
  reason: string;
  created_at: string;
}

export interface PackDraftView {
  draft: PackDraftRow;
  edits: Array<PackDraftEditRow & { state: "applied" | "rejected" | "reverted" | "revert" }>;
  rejected: RejectedEdit[];
  files: { pack: unknown; manifest: unknown; flags: unknown };
  problems: PackProblem[];
  /** The base version's own problems, so a draft is not blamed for them. */
  base_problems: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const trimmedString = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 && text.length <= max ? text : null;
};

/** The bundled packs, newest version first within each id. */
export function listJurisdictionPacks() {
  return listPacks().sort((a, b) => a.id.localeCompare(b.id) || compareVersions(b.version, a.version));
}

export function getJurisdictionPackFiles(packId: string, version: string): ServiceResult<{
  pack: unknown;
  manifest: unknown;
  flags: unknown;
}> {
  const loaded = getPack(packId, version);
  if (!loaded) return failure("not_found", "Jurisdiction pack not found.");
  return ok({ pack: loaded.pack, manifest: loaded.manifestDecision, flags: loaded.flagsDecision });
}

const DRAFT_COLUMNS = "id, pack_id, base_version, version, note, discarded_at, created_at";
const EDIT_COLUMNS = "id, file, op, path, value, reverts_id, reason, created_at";

export async function listPackDrafts(db: Db, input: { userId: string }): Promise<ServiceResult<PackDraftRow[]>> {
  const { data, error } = await db
    .from("nora_pack_drafts")
    .select(DRAFT_COLUMNS)
    .eq("owner_user_id", input.userId)
    .is("discarded_at", null)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) return internalFailure(error);
  return ok((data ?? []) as PackDraftRow[]);
}

export async function createPackDraft(
  db: Db,
  input: { userId: string; body: unknown },
): Promise<ServiceResult<PackDraftRow>> {
  const body = isRecord(input.body) ? input.body : {};
  const packId = trimmedString(body.pack_id, 60);
  const base = trimmedString(body.base_version, 20);
  const version = trimmedString(body.version, 20);
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (!packId || !base) return failure("validation", "Name the pack and the version to start from.");
  if (!version || !VERSION_RE.test(version)) return failure("validation", "The new version must be MAJOR.MINOR.PATCH.");
  if (note.length > MAX_REASON) return failure("validation", "The note is too long.");
  if (!getPack(packId, base)) return failure("validation", "That pack version is not bundled.");
  if (compareVersions(version, base) <= 0) return failure("validation", "The new version must be higher than the one it starts from.");
  if (getPack(packId, version)) return failure("conflict", "That version is already bundled; versions are never changed once shipped.");

  const { data, error } = await db
    .from("nora_pack_drafts")
    .insert({ owner_user_id: input.userId, pack_id: packId, base_version: base, version, note })
    .select(DRAFT_COLUMNS)
    .single();
  if (error) return internalFailure(error);
  return ok(data as PackDraftRow);
}

async function loadDraft(
  db: Db,
  input: { userId: string; draftId: string },
): Promise<ServiceResult<{ draft: PackDraftRow; edits: PackDraftEditRow[]; base: LoadedPack }>> {
  if (!isUuid(input.draftId)) return failure("not_found", DRAFT_NOT_FOUND);
  const { data: draft, error } = await db
    .from("nora_pack_drafts")
    .select(DRAFT_COLUMNS)
    .eq("id", input.draftId)
    .eq("owner_user_id", input.userId)
    .maybeSingle();
  if (error) return internalFailure(error);
  if (!draft) return failure("not_found", DRAFT_NOT_FOUND);
  const row = draft as PackDraftRow;
  const base = getPack(row.pack_id, row.base_version);
  if (!base) return failure("unavailable", "The version this draft starts from is no longer bundled.");
  const { data: edits, error: editsError } = await db
    .from("nora_pack_draft_edits")
    .select(EDIT_COLUMNS)
    .eq("draft_id", row.id)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (editsError) return internalFailure(editsError);
  return ok({ draft: row, edits: (edits ?? []) as PackDraftEditRow[], base });
}

function derive(draft: PackDraftRow, edits: PackDraftEditRow[], base: LoadedPack) {
  const replayed = replayDraft(base, draft.version, edits);
  const problems = validatePack(replayed.loaded);
  return { ...replayed, problems };
}

export async function getPackDraft(
  db: Db,
  input: { userId: string; draftId: string },
): Promise<ServiceResult<PackDraftView>> {
  const loaded = await loadDraft(db, input);
  if (!loaded.ok) return loaded;
  const { draft, edits, base } = loaded.data;
  const { loaded: files, applied, rejected, problems } = derive(draft, edits, base);
  const appliedIds = new Set(applied);
  const reverted = new Set(edits.filter((e) => e.op === "revert").map((e) => e.reverts_id));
  return ok({
    draft,
    edits: edits.map((edit) => ({
      ...edit,
      state:
        edit.op === "revert" ? "revert" : reverted.has(edit.id) ? "reverted" : appliedIds.has(edit.id) ? "applied" : "rejected",
    })),
    rejected,
    files: { pack: files.pack, manifest: files.manifestDecision, flags: files.flagsDecision },
    problems,
    base_problems: validatePack(base).length,
  });
}

export async function addPackDraftEdit(
  db: Db,
  input: { userId: string; draftId: string; body: unknown },
): Promise<ServiceResult<{ edit_id: string; problems: PackProblem[]; rejected: RejectedEdit[] }>> {
  const body = isRecord(input.body) ? input.body : {};
  const file = body.file as PackFile;
  const op = body.op;
  const path = typeof body.path === "string" ? body.path : "";
  const reason = trimmedString(body.reason, MAX_REASON);
  if (!(PACK_FILES as readonly string[]).includes(file)) return failure("validation", "Name the file: pack, manifest or flags.");
  if (op !== "set" && op !== "remove") return failure("validation", "An edit sets or removes a value.");
  if (!parsePointer(path) || path.length > 300) return failure("validation", "The path must be a JSON pointer such as /documents/0/title.");
  if (isReservedPath(file, path)) return failure("validation", "The pack's id, version and jurisdiction are set by the draft.");
  if (!reason) return failure("validation", "Say why the change is made.");
  if (op === "set" && !("value" in body)) return failure("validation", "A set needs a value.");
  if (op === "set" && JSON.stringify(body.value).length > MAX_VALUE_BYTES) return failure("validation", "The value is too large.");

  const loaded = await loadDraft(db, input);
  if (!loaded.ok) return loaded;
  const { draft, edits, base } = loaded.data;
  if (draft.discarded_at) return failure("conflict", "The draft was discarded.");

  // The edit must apply to the draft as it stands now.
  const candidate: PackDraftEditRow = {
    id: "candidate",
    file,
    op,
    path,
    value: op === "set" ? body.value : null,
    reverts_id: null,
    reason,
    created_at: "",
  };
  const trial = derive(draft, [...edits, candidate], base);
  const own = trial.rejected.find((r) => r.edit_id === "candidate");
  if (own) return failure("validation", own.message);

  const { data, error } = await db
    .from("nora_pack_draft_edits")
    .insert({
      draft_id: draft.id,
      author_user_id: input.userId,
      file,
      op,
      path,
      value: op === "set" ? body.value : null,
      reason,
    })
    .select("id")
    .single();
  if (error) return internalFailure(error);
  return ok({ edit_id: (data as { id: string }).id, problems: trial.problems, rejected: trial.rejected });
}

export async function revertPackDraftEdit(
  db: Db,
  input: { userId: string; draftId: string; editId: string; body: unknown },
): Promise<ServiceResult<{ edit_id: string }>> {
  const body = isRecord(input.body) ? input.body : {};
  const reason = trimmedString(body.reason, MAX_REASON) ?? "Reverted.";
  const loaded = await loadDraft(db, input);
  if (!loaded.ok) return loaded;
  const { draft, edits } = loaded.data;
  if (draft.discarded_at) return failure("conflict", "The draft was discarded.");
  const target = edits.find((e) => e.id === input.editId);
  if (!target || target.op === "revert") return failure("not_found", "Edit not found.");
  if (edits.some((e) => e.op === "revert" && e.reverts_id === target.id)) {
    return failure("conflict", "That edit is already reverted.");
  }
  const { data, error } = await db
    .from("nora_pack_draft_edits")
    .insert({
      draft_id: draft.id,
      author_user_id: input.userId,
      file: target.file,
      op: "revert",
      path: "",
      value: null,
      reverts_id: target.id,
      reason,
    })
    .select("id")
    .single();
  if (error) return internalFailure(error);
  return ok({ edit_id: (data as { id: string }).id });
}

export async function discardPackDraft(
  db: Db,
  input: { userId: string; draftId: string },
): Promise<ServiceResult<{ discarded: true }>> {
  const loaded = await loadDraft(db, input);
  if (!loaded.ok) return loaded;
  if (loaded.data.draft.discarded_at) return ok({ discarded: true });
  const { error } = await db
    .from("nora_pack_drafts")
    .update({ discarded_at: new Date().toISOString() })
    .eq("id", loaded.data.draft.id)
    .eq("owner_user_id", input.userId);
  if (error) return internalFailure(error);
  return ok({ discarded: true });
}

/** What the draft would change for one of the caller's cases. */
export async function previewPackDraft(
  db: Db,
  input: { userId: string; draftId: string; caseId: unknown; asOf?: unknown },
): Promise<ServiceResult<{ case_id: string; as_of: string; diff: CaseDiff }>> {
  if (typeof input.caseId !== "string" || !isUuid(input.caseId)) return failure("validation", "Choose a case.");
  const loaded = await loadDraft(db, input);
  if (!loaded.ok) return loaded;
  const { draft, edits, base } = loaded.data;
  const derived = derive(draft, edits, base);
  if (derived.problems.some((p) => p.check === "engine" || p.check === "manifest" || p.check === "flags")) {
    return failure("validation", "Fix the draft's rule problems before previewing it on a case.");
  }
  const compared = await evaluateCaseWithDraftPack(
    db,
    { userId: input.userId, caseId: input.caseId, asOf: input.asOf },
    derived.loaded,
  );
  if (!compared.ok) return compared;
  return ok({
    case_id: input.caseId,
    as_of: compared.data.as_of,
    diff: diffEvaluations(compared.data.current, compared.data.draft),
  });
}

/**
 * The draft's version directory, ready to commit. Refused while the draft
 * has problems of its own, because the integrity test would refuse it too.
 */
export async function exportPackDraft(
  db: Db,
  input: { userId: string; draftId: string },
): Promise<
  ServiceResult<{ directory: string; files: Array<{ name: string; content: string }>; registry_note: string }>
> {
  const loaded = await loadDraft(db, input);
  if (!loaded.ok) return loaded;
  const { draft, edits, base } = loaded.data;
  const derived = derive(draft, edits, base);
  if (derived.problems.length > 0) {
    return failure("validation", `The draft has ${derived.problems.length} problem(s) to fix before export.`);
  }
  return ok({
    directory: `backend/src/lib/jurisdictionPacks/packs/${draft.pack_id}/${draft.version}/`,
    files: exportFiles(derived.loaded),
    registry_note: `Register ${draft.pack_id}@${draft.version} in backend/src/lib/jurisdictionPacks/registry.ts, then run npm test --prefix backend -- src/lib/jurisdictionPacks.`,
  });
}
