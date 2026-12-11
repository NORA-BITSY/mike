// Phase 3 (docs/phase3-manifest-flags.md): the document manifest and flags of
// a case, and the four statements that feed them.
//
// Reading: the case's jurisdiction pack is chosen from nora_cases.jurisdiction;
// the record is read through the reader-scoped nora_*_for functions (the same
// reads as the phase 2 board, plus document types); cases.flags.ts turns it
// into the pack's input; the pack evaluates. Nothing is stored. Two readers on
// different sides see the same flags unless they can see different shared
// documents, which they cannot: private drafts are listed for their author
// but never counted.
//
// Writing: facts, flag resolutions and requests are entries written through
// nora_add_case_statement; a document type is an entry plus a link row,
// written through nora_classify_case_document. Every body is validated here,
// against the pack, before any query.

import {
  evaluateCase,
  packForJurisdiction,
  type ApplicableDocument,
  type CaseInput,
  type CaseItem,
  type ClockStatus,
  type EvaluationResult,
  type FactValue,
  type CollectionDefinition,
  type FactDefinition,
  type Flag,
  type LoadedPack,
} from "../../lib/jurisdictionPacks";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import {
  failure,
  internalFailure,
  ok,
  type ServiceResult,
} from "../../lib/serviceResult";
import { auditCaseAction } from "./cases.audit";
import { caseTypeOf } from "./cases.caseTypes";
import { expectedItemsOf } from "./cases.requestItems";
import {
  buildCaseInput,
  derivedFacts,
  factConflicts,
  packRequests,
  pendingRequests,
  requirementChecks,
  requirementItems,
  resolveDocumentTypes,
  resolveFacts,
  resolveResolutions,
  trackFacts,
  type Classification,
  type DocumentTypeRow,
  type FiledDocument,
  type RequestView,
  type ResolutionStatement,
  type ResolvedFact,
} from "./cases.flags";
import { deriveTracks, trackFlagInput, type CaseTracks, type TrackFlagInput } from "./cases.tracks";
import {
  evidenceOf,
  loadCaseRecord,
  optionalDate,
  optionalText,
  optionalUuid,
  requiredText,
  visibilityOf,
  type CaseBoard,
  type EntryRow,
  type ResponseRow,
  type Visibility,
} from "./cases.requirements";
import type { DerivationContext } from "./cases.board";
import {
  DATE_RE,
  isOneOf,
  isRecord,
  mapRefusal,
  requireMembership,
  type CaseMembership,
} from "./cases.shared";

export const FLAG_RESOLUTION_STATES = ["not_applicable", "resolved"] as const;

const NO_PACK =
  "No jurisdiction pack covers this case's jurisdiction yet, so there is no manifest to check against.";
const CLOSED = "The case is closed and takes no new entries.";
const MAX_TEXT = 10_000;
const MAX_DATES = 100;
/** Visit window when no pack says otherwise. */
const DEFAULT_VISIT_WINDOW_DAYS = 30;
const FACT_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const ITEM_KEY = /^[A-Za-z0-9._-]{1,80}$/;

export type ManifestDocument = ApplicableDocument & {
  /** Filed documents a side has typed as this one (and item). */
  case_document_ids: string[];
};

export type CaseManifest = {
  case: CaseMembership;
  /** Null when no pack covers the jurisdiction; everything else is then empty. */
  pack: { id: string; version: string; status: string; title: string } | null;
  as_of: string;
  facts: Array<FactDefinition & { resolved: ResolvedFact | null; derived_value: unknown }>;
  collections: Array<{
    name: string;
    title: string;
    fields: CollectionDefinition["fields"];
    from_requirements: string | null;
    items: Array<{ key: string; title: string | null; fields: Record<string, unknown> }>;
  }>;
  item_facts: ResolvedFact[];
  document_types: Array<{
    id: string;
    title: string;
    stage: string;
    level: string;
    forms: string[];
    /** The collection a per-item type belongs to, if any. */
    collection: string | null;
  }>;
  documents: ManifestDocument[];
  classifications: Classification[];
  classification_drafts: Classification[];
  clocks: ClockStatus[];
  flags: Array<Flag & { resolution_entry_ids: string[] }>;
  resolutions: ResolutionStatement[];
  resolution_drafts: ResolutionStatement[];
  requests: RequestView[];
};

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

async function rpcRows<T>(db: Db, name: string, caseId: string, userId: string): Promise<ServiceResult<T[]>> {
  const { data, error } = await db.rpc(name, { p_case_id: caseId, p_user_id: userId });
  if (error) return internalFailure(error);
  return ok((data ?? []) as T[]);
}

/** Which collection each per-item document type is drawn from. */
export function typeCollections(loaded: LoadedPack): Map<string, string> {
  const out = new Map<string, string>();
  const rules = (loaded.manifestDecision as {
    nodes: Array<{ type: string; content?: { rules: Array<{ scope?: string; documentId?: string }> } }>;
  }).nodes.find((n) => n.type === "decisionTableNode")?.content?.rules ?? [];
  for (const rule of rules) {
    const scope = rule.scope ? (JSON.parse(rule.scope) as string) : "";
    const doc = rule.documentId ? (JSON.parse(rule.documentId) as string) : "";
    const collection = loaded.pack.scopes[scope];
    if (collection && doc) out.set(doc, collection);
  }
  return out;
}

/**
 * Everything one reader's evaluation of a case rests on: the record, the
 * tracks (phase 4) and, when a pack covers the jurisdiction, the pack's
 * evaluation. The manifest and the tracks views are both cut from this, so
 * the two can never disagree about a flag.
 */
export type CaseEvaluation = {
  board: CaseBoard;
  day: string;
  loaded: LoadedPack | null;
  facts: ResolvedFact[];
  derived: Record<string, FactValue>;
  types: ReturnType<typeof resolveDocumentTypes> | null;
  items: Record<string, CaseItem[]>;
  requests: RequestView[];
  resolutions: ReturnType<typeof resolveResolutions>;
  tracks: CaseTracks;
  trackInput: TrackFlagInput;
  caseInput: CaseInput | null;
  result: EvaluationResult | null;
  /** The entries and responses the reader may see, and how they relate (phase 6 reports). */
  entries: EntryRow[];
  responses: ResponseRow[];
  ctx: DerivationContext;
};

export async function evaluateCaseRecord(
  db: Db,
  input: { userId: string; caseId: string; asOf?: unknown },
  /** Evaluate with this pack instead of the bundled one (pack-editor preview); must be the same pack id. */
  packOverride?: LoadedPack,
): Promise<ServiceResult<CaseEvaluation>> {
  const asOf = optionalDate(input.asOf, "as_of");
  if (!asOf.ok) return failure("validation", asOf.message);
  const record = await loadCaseRecord(db, input);
  if (!record.ok) return record;
  const { board, ctx, entries, responses } = record.data;
  const seat = board.case;
  const day = asOf.value ?? todayUtc();
  const bundled = packForJurisdiction(seat.jurisdiction, caseTypeOf(seat.case_type));
  if (packOverride && bundled?.pack.id !== packOverride.pack.id) {
    return failure("validation", "This case does not use that jurisdiction pack.");
  }
  const loaded = packOverride ?? bundled;

  const facts = resolveFacts({ ctx, entries, readerSideId: seat.side_id });
  const derived = derivedFacts(board);
  const resolutions = resolveResolutions({ ctx, entries, readerSideId: seat.side_id });
  const requests = pendingRequests({ ctx, entries, board });
  const known = trackFacts(facts, derived);
  const tracks = deriveTracks({
    ctx,
    entries,
    board,
    readerSideId: seat.side_id,
    asOf: day,
    facts: known.facts,
    placementChanges: known.placementChanges,
    visitWindowDays: loaded?.pack.settings.visitWindowDays ?? DEFAULT_VISIT_WINDOW_DAYS,
  });
  const trackInput = trackFlagInput({
    tracks,
    board,
    trackCollections: Object.entries(loaded?.pack.collections ?? {})
      .filter(([, def]) => def.fromTrack === "visitation")
      .map(([name]) => ({ name, track: "visitation" as const })),
  });

  if (!loaded) {
    return ok({
      board, day, loaded: null, facts, derived, types: null, items: {}, requests, resolutions,
      tracks, trackInput, caseInput: null, result: null, entries, responses, ctx,
    });
  }
  const { pack } = loaded;

  const filed = await rpcRows<FiledDocument>(db, "nora_case_documents_for", input.caseId, input.userId);
  if (!filed.ok) return filed;
  const typeRows = await rpcRows<DocumentTypeRow>(db, "nora_case_document_types_for", input.caseId, input.userId);
  if (!typeRows.ok) return typeRows;

  const types = resolveDocumentTypes({
    ctx,
    rows: typeRows.data,
    documents: filed.data,
    packId: pack.id,
    readerSideId: seat.side_id,
  });
  const requirements = requirementChecks(board);
  const items = { ...requirementItems(pack, board), ...trackInput.items };
  const sideKinds = new Map(board.sides.map((side) => [side.id, side.kind]));

  const caseInput = buildCaseInput({
    pack,
    asOf: day,
    facts,
    derived,
    classifications: types.classifications,
    requirementItems: items,
    requirements,
    requests: [...packRequests(requests, sideKinds), ...trackInput.requests],
    conflicts: [...factConflicts(pack, facts), ...types.conflicts, ...trackInput.conflicts],
    resolutions: resolutions.applied,
    tracks: trackInput.checks,
  });
  let result: EvaluationResult;
  try {
    result = await evaluateCase(loaded, caseInput);
  } catch (error) {
    // A draft's rules may not run; that is the draft's problem, not a fault.
    if (packOverride) return failure("validation", "The draft's rules could not be evaluated for this case.");
    return internalFailure(error);
  }
  return ok({
    board, day, loaded, facts, derived, types, items, requests, resolutions,
    tracks, trackInput, caseInput, result, entries, responses, ctx,
  });
}

/** Flags with the resolution entries that name them. */
export function flagsWithResolutions(evaluation: CaseEvaluation): Array<Flag & { resolution_entry_ids: string[] }> {
  return (evaluation.result?.flags ?? []).map((flag) => ({
    ...flag,
    resolution_entry_ids: evaluation.resolutions.resolutions
      .filter((r) => r.flag_key === flag.key)
      .map((r) => r.entry_id),
  }));
}

/** The manifest, clocks and flags of one case, as the caller's side sees it. */
export async function getCaseManifest(
  db: Db,
  input: { userId: string; caseId: string; asOf?: unknown },
): Promise<ServiceResult<CaseManifest>> {
  const evaluation = await evaluateCaseRecord(db, input);
  if (!evaluation.ok) return evaluation;
  const { board, day, loaded, facts, derived, types, items, requests, resolutions, caseInput, result } = evaluation.data;
  const seat = board.case;
  if (!loaded || !types || !caseInput || !result) {
    return ok({
      case: seat,
      pack: null,
      as_of: day,
      facts: [],
      collections: [],
      item_facts: [],
      document_types: [],
      documents: [],
      classifications: [],
      classification_drafts: [],
      clocks: [],
      flags: [],
      resolutions: [],
      resolution_drafts: [],
      requests: [],
    });
  }
  const { pack } = loaded;

  const collectionOf = typeCollections(loaded);
  const caseFacts = new Map(facts.filter((f) => !f.collection).map((f) => [f.fact, f]));
  const itemTitles = new Map<string, string>();
  for (const list of Object.values(items)) for (const item of list) itemTitles.set(item.key, String(item.title ?? ""));

  return ok({
    case: seat,
    pack: {
      id: pack.id,
      version: pack.version,
      status: pack.status,
      title: `${pack.jurisdiction.state} ${pack.jurisdiction.caseType} (${pack.jurisdiction.chapter})`,
    },
    as_of: day,
    facts: pack.facts.map((def) => ({
      ...def,
      resolved: caseFacts.get(def.id) ?? null,
      derived_value: derived[def.id] ?? null,
    })),
    collections: Object.entries(pack.collections).map(([name, def]) => ({
      name,
      title: def.title,
      fields: def.fields,
      from_requirements: def.fromRequirements?.category ?? null,
      items: (caseInput.collections?.[name] ?? []).map((item) => {
        const { key, title, ...fields } = item;
        return {
          key,
          title: typeof title === "string" ? title : (itemTitles.get(key) ?? null),
          fields,
        };
      }),
    })),
    item_facts: facts.filter((f) => f.collection),
    document_types: pack.documents.map((d) => ({
      id: d.id,
      title: d.title,
      stage: d.stage,
      level: d.level,
      forms: d.forms.map((f) => f.number),
      collection: collectionOf.get(d.id) ?? null,
    })),
    documents: result.documents.map((doc) => ({
      ...doc,
      case_document_ids: types.classifications
        .filter(
          (c) =>
            c.document_type_id === doc.documentTypeId &&
            (doc.instanceKey === null || c.instance_key === doc.instanceKey),
        )
        .map((c) => c.case_document_id),
    })),
    classifications: types.classifications,
    classification_drafts: types.drafts,
    clocks: result.clocks,
    flags: flagsWithResolutions(evaluation.data),
    resolutions: resolutions.resolutions,
    resolution_drafts: resolutions.drafts,
    requests,
  });
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export type Seated = { seat: CaseMembership; loaded: LoadedPack };

export async function seatWithPack(db: Db, userId: string, caseId: string): Promise<ServiceResult<Seated>> {
  const seat = await requireMembership(db, userId, caseId);
  if (!seat.ok) return seat;
  const loaded = packForJurisdiction(seat.data.jurisdiction, caseTypeOf(seat.data.case_type));
  if (!loaded) return failure("conflict", NO_PACK);
  return ok({ seat: seat.data, loaded });
}

/** Check a value against a fact or field definition. */
export function factValueOf(def: Pick<FactDefinition, "id" | "type" | "values">, value: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  // Round-trip, so 2024-02-30 is refused rather than read as March 1.
  const isDate = (v: unknown) =>
    typeof v === "string" &&
    DATE_RE.test(v) &&
    !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
    new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
  switch (def.type) {
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : bad(`${def.id} must be true or false.`);
    case "date":
      return isDate(value) ? { ok: true, value } : bad(`${def.id} must be a date as YYYY-MM-DD.`);
    case "dates":
      if (!Array.isArray(value) || value.length > MAX_DATES || !value.every(isDate)) {
        return bad(`${def.id} must be a list of at most ${MAX_DATES} dates as YYYY-MM-DD.`);
      }
      return { ok: true, value: [...new Set(value as string[])].sort() };
    case "number":
      return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100_000
        ? { ok: true, value }
        : bad(`${def.id} must be a number from 0 to 100000.`);
    case "enum":
      return isOneOf(def.values ?? [], value)
        ? { ok: true, value }
        : bad(`${def.id} must be one of: ${(def.values ?? []).join(", ")}.`);
    case "text": {
      const text = typeof value === "string" ? value.trim() : "";
      return text.length >= 1 && text.length <= 200 ? { ok: true, value: text } : bad(`${def.id} must be 1 to 200 characters.`);
    }
  }
}

export async function addStatement(
  db: Db,
  input: { userId: string; caseId: string; visibility: Visibility; kind: string; body: Record<string, unknown>; supersedesId: string | null },
  sentences: { conflict: string; invalid: string },
): Promise<ServiceResult<string>> {
  const { data, error } = await db.rpc("nora_add_case_statement", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_visibility: input.visibility,
    p_kind: input.kind,
    p_body: input.body,
    p_supersedes_id: input.supersedesId,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", "A cited document is not on this case."),
      conflict: sentences.conflict,
      state: CLOSED,
      invalid: sentences.invalid,
    });
  }
  if (typeof data !== "string") return internalFailure(new Error("nora_add_case_statement returned no id"));
  return ok(data);
}

/**
 * State a fact the pack reads, about the case or about one item of a
 * collection. A correction supersedes the side's own earlier statement of
 * the same fact.
 */
export async function recordCaseFact(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "A fact needs a name and a value.");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  if (typeof body.fact !== "string" || !FACT_NAME.test(body.fact)) {
    return failure("validation", "fact must name one of the pack's facts.");
  }
  const collection = body.collection === undefined || body.collection === null ? null : body.collection;
  if (collection !== null && (typeof collection !== "string" || !FACT_NAME.test(collection))) {
    return failure("validation", "collection must name one of the pack's collections.");
  }
  const itemKey = body.item_key === undefined || body.item_key === null ? null : body.item_key;
  if ((collection === null) !== (itemKey === null)) {
    return failure("validation", "An item fact needs both collection and item_key.");
  }
  if (itemKey !== null && (typeof itemKey !== "string" || !ITEM_KEY.test(itemKey))) {
    return failure("validation", "item_key must be 1 to 80 letters, digits, dots, dashes or underscores.");
  }
  const detail = optionalText(body.detail, "detail", MAX_TEXT);
  if (!detail.ok) return failure("validation", detail.message);
  const evidence = evidenceOf(body.evidence);
  if (!evidence.ok) return failure("validation", evidence.message);
  const supersedes = optionalUuid(body.supersedes_id, "supersedes_id");
  if (!supersedes.ok) return failure("validation", supersedes.message);

  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  const { pack } = seated.data.loaded;
  const def =
    collection === null
      ? pack.facts.find((f) => f.id === body.fact)
      : pack.collections[collection as string]?.fields.find((f) => f.id === body.fact);
  if (!def) {
    return failure(
      "validation",
      collection === null
        ? `${pack.id} has no fact named ${body.fact}.`
        : `${pack.id} has no field ${body.fact} on ${collection}.`,
    );
  }
  const value = factValueOf(def, body.value);
  if (!value.ok) return failure("validation", value.message);

  const entryBody: Record<string, unknown> = {
    text: `${def.title}: ${Array.isArray(value.value) ? value.value.join(", ") : String(value.value)}`,
    pack_id: pack.id,
    fact: body.fact,
    value: value.value,
    evidence: evidence.value,
  };
  if (collection !== null) {
    entryBody.collection = collection;
    entryBody.item_key = itemKey;
  }
  if (detail.value) entryBody.detail = detail.value;

  const entry = await addStatement(
    db,
    { userId: input.userId, caseId: input.caseId, visibility: visibility.value, kind: "case_fact", body: entryBody, supersedesId: supersedes.value },
    {
      conflict: "That fact has already been corrected. Correct the newest statement instead.",
      invalid: "That fact does not fit: a correction must be your side's statement of the same fact, with the same visibility, and a shared fact can cite only shared documents.",
    },
  );
  if (!entry.ok) return entry;
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.fact.recorded",
    title: seated.data.seat.title,
    detail: {
      case_id: input.caseId,
      side_id: seated.data.seat.side_id,
      entry_id: entry.data,
      supersedes_id: supersedes.value,
      visibility: visibility.value,
      fact: body.fact,
      count: evidence.value.length,
    },
  });
  return ok({ entry_id: entry.data });
}

/** Say which of the pack's document types a filed document is. */
export async function classifyCaseDocument(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; caseDocumentId: string; body: unknown },
): Promise<ServiceResult<{ document_type_row_id: string; entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "Name the document type.");
  if (!isUuid(input.caseDocumentId)) return failure("not_found", "Document not found");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  const typeId = requiredText(body.document_type_id, "document_type_id", 80);
  if (!typeId.ok) return failure("validation", typeId.message);
  const instance = optionalText(body.instance_key, "instance_key", 80);
  if (!instance.ok) return failure("validation", instance.message);
  if (instance.value && !ITEM_KEY.test(instance.value)) {
    return failure("validation", "instance_key must be letters, digits, dots, dashes or underscores.");
  }
  const detail = optionalText(body.detail, "detail", MAX_TEXT);
  if (!detail.ok) return failure("validation", detail.message);
  const supersedes = optionalUuid(body.supersedes_id, "supersedes_id");
  if (!supersedes.ok) return failure("validation", supersedes.message);

  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  const { pack } = seated.data.loaded;
  const type = pack.documents.find((d) => d.id === typeId.value);
  if (!type) return failure("validation", `${pack.id} has no document type ${typeId.value}.`);
  const perItem = typeCollections(seated.data.loaded).has(type.id);
  if (perItem && !instance.value) {
    return failure("validation", `${type.title} is filed once per item: say which item in instance_key.`);
  }
  if (!perItem && instance.value) {
    return failure("validation", `${type.title} is filed once per case: leave instance_key out.`);
  }

  const { data, error } = await db.rpc("nora_classify_case_document", {
    p_case_document_id: input.caseDocumentId.toLowerCase(),
    p_user_id: input.userId,
    p_visibility: visibility.value,
    p_pack_id: pack.id,
    p_document_type_id: type.id,
    p_instance_key: instance.value ?? "",
    p_body: {
      text: `${type.title}${type.forms.length ? ` (${type.forms.map((f) => f.number).join(", ")})` : ""}`,
      ...(detail.value ? { detail: detail.value } : {}),
    },
    p_supersedes_id: supersedes.value,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", "Document not found"),
      conflict: "That statement has already been corrected. Correct the newest one instead.",
      state: "The document is withdrawn, or the case is closed.",
      invalid:
        "That does not fit: a shared statement needs a shared document, and a correction must be your side's statement about the same document.",
    });
  }
  const row = ((data ?? []) as Array<{ document_type_row_id: string; entry_id: string }>)[0];
  if (!row) return internalFailure(new Error("nora_classify_case_document returned no row"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.document.typed",
    title: seated.data.seat.title,
    detail: {
      case_id: input.caseId,
      side_id: seated.data.seat.side_id,
      entry_id: row.entry_id,
      supersedes_id: supersedes.value,
      visibility: visibility.value,
      case_document_id: input.caseDocumentId.toLowerCase(),
      document_type_id: type.id,
    },
  });
  return ok(row);
}

/**
 * Say why a flag does not apply, or that it has been dealt with. The reason
 * is required and every side sees it; another side that disagrees disputes
 * the resolution, and the flag opens again.
 */
export async function resolveCaseFlag(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "A resolution needs a flag, a state and a reason.");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  const flagKey = requiredText(body.flag_key, "flag_key", 400);
  if (!flagKey.ok) return failure("validation", flagKey.message);
  if (!isOneOf(FLAG_RESOLUTION_STATES, body.state)) {
    return failure("validation", `state must be one of: ${FLAG_RESOLUTION_STATES.join(", ")}.`);
  }
  const reason = requiredText(body.reason, "reason", MAX_TEXT);
  if (!reason.ok) return failure("validation", "Give the reason, so every side can see why.");
  const evidence = evidenceOf(body.evidence);
  if (!evidence.ok) return failure("validation", evidence.message);
  const supersedes = optionalUuid(body.supersedes_id, "supersedes_id");
  if (!supersedes.ok) return failure("validation", supersedes.message);

  const seated = await seatWithPack(db, input.userId, input.caseId);
  if (!seated.ok) return seated;
  const flagType = flagKey.value.split(":")[0];
  if (!seated.data.loaded.pack.flagTypes.some((t) => t.id === flagType)) {
    return failure("validation", "flag_key must be the key of a flag on this case.");
  }

  const entry = await addStatement(
    db,
    {
      userId: input.userId,
      caseId: input.caseId,
      visibility: visibility.value,
      kind: "flag_resolution",
      body: {
        text: reason.value,
        flag_key: flagKey.value,
        state: body.state,
        reason: reason.value,
        evidence: evidence.value,
      },
      supersedesId: supersedes.value,
    },
    {
      conflict: "That resolution has already been corrected. Correct the newest one instead.",
      invalid: "That resolution does not fit: a correction must be your side's resolution of the same flag.",
    },
  );
  if (!entry.ok) return entry;
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.flag.resolved",
    title: seated.data.seat.title,
    detail: {
      case_id: input.caseId,
      side_id: seated.data.seat.side_id,
      entry_id: entry.data,
      supersedes_id: supersedes.value,
      visibility: visibility.value,
      kind: flagType,
      state: body.state,
    },
  });
  return ok({ entry_id: entry.data });
}

/**
 * Record a request made to another side (records, a referral, a release).
 * It stays pending until that side answers it on the record.
 */
export async function recordCaseRequest(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "A request needs a title.");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  const title = requiredText(body.title, "title", 300);
  if (!title.ok) return failure("validation", title.message);
  const sentOn = optionalDate(body.sent_on, "sent_on");
  if (!sentOn.ok) return failure("validation", sentOn.message);
  const toSide = optionalUuid(body.to_side_id, "to_side_id");
  if (!toSide.ok) return failure("validation", toSide.message);
  const detail = optionalText(body.detail, "detail", MAX_TEXT);
  if (!detail.ok) return failure("validation", detail.message);
  const evidence = evidenceOf(body.evidence);
  if (!evidence.ok) return failure("validation", evidence.message);
  const expected = expectedItemsOf(body.expected);
  if (!expected.ok) return failure("validation", expected.message);
  const supersedes = optionalUuid(body.supersedes_id, "supersedes_id");
  if (!supersedes.ok) return failure("validation", supersedes.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (toSide.value) {
    const side = await db
      .from("nora_case_sides")
      .select("id")
      .eq("case_id", input.caseId)
      .eq("id", toSide.value)
      .maybeSingle();
    if (side.error) return internalFailure(side.error);
    if (!side.data) return failure("validation", "to_side_id must be a side of this case.");
    if (toSide.value === seat.data.side_id) return failure("validation", "A request goes to another side.");
  }

  const entryBody: Record<string, unknown> = { text: title.value, title: title.value, evidence: evidence.value };
  if (sentOn.value) entryBody.sent_on = sentOn.value;
  if (toSide.value) entryBody.to_side_id = toSide.value;
  if (detail.value) entryBody.detail = detail.value;
  if (expected.value.length) entryBody.expected = expected.value;
  const entry = await addStatement(
    db,
    {
      userId: input.userId,
      caseId: input.caseId,
      visibility: visibility.value,
      kind: "request",
      body: entryBody,
      supersedesId: supersedes.value,
    },
    {
      conflict: "That already exists.",
      invalid:
        "That request does not fit: a shared request can cite only shared documents, and a correction must be " +
        "your own side's request with the same visibility.",
    },
  );
  if (!entry.ok) return entry;
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.request.recorded",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      entry_id: entry.data,
      supersedes_id: supersedes.value,
      visibility: visibility.value,
      count: evidence.value.length,
    },
  });
  return ok({ entry_id: entry.data });
}

/**
 * One case evaluated twice, as the caller's side sees it: with the bundled
 * pack and with a draft of the same pack (the pack editor's preview). Nothing
 * is written; the case keeps running on the bundled pack.
 */
export async function evaluateCaseWithDraftPack(
  db: Db,
  input: { userId: string; caseId: string; asOf?: unknown },
  draft: LoadedPack,
): Promise<ServiceResult<{ as_of: string; current: EvaluationResult; draft: EvaluationResult }>> {
  const current = await evaluateCaseRecord(db, input);
  if (!current.ok) return current;
  if (!current.data.result) return failure("validation", "This case has no jurisdiction pack.");
  const drafted = await evaluateCaseRecord(db, { ...input, asOf: current.data.day }, draft);
  if (!drafted.ok) return drafted;
  if (!drafted.data.result) return failure("validation", "This case has no jurisdiction pack.");
  return ok({ as_of: current.data.day, current: current.data.result, draft: drafted.data.result });
}
