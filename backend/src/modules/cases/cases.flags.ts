// Derivation for phase 3 (docs/phase3-manifest-flags.md): turn what the
// reader can see on the record into the input of a jurisdiction pack's
// evaluation, and say where the sides disagree.
//
// The pack (backend/src/lib/jurisdictionPacks) knows the law: which documents
// a case needs, which clocks run, which checks become flags. This file knows
// the record: which facts the sides have stated, which filed document each
// side says is which, which requirements are live and how far they have got,
// what is waiting on an answer, and which flags someone has resolved with a
// reason. Nothing here is stored; like cases.board.ts it is pure (no
// database, no clock, no I/O), so every rule can be tested case by case.

import type {
  CaseDocument as PackCaseDocument,
  CaseInput,
  CaseItem,
  CaseRequest,
  ConflictCheck,
  FactDefinition,
  FactValue,
  FlagResolution,
  JurisdictionPack,
  RequirementCheck,
  Role,
  TrackCheck,
} from "../../lib/jurisdictionPacks";
import { stancesOn, type DerivationContext } from "./cases.board";
import type { CaseBoard, EntryRow } from "./cases.requirements";
import type { CaseSideKind } from "./cases.shared";

/** A stance-bearing statement as the manifest view returns it. */
export type ManifestStatement = {
  entry_id: string;
  side_id: string;
  visibility: "shared" | "side";
  created_at: string;
  stances: Record<string, "confirm" | "dispute">;
};

export type FactStatement = ManifestStatement & { value: unknown; detail: string | null };

export type ResolvedFact = {
  /** "removedOn", or "placementChanges/pc-1/kind" for an item field. */
  key: string;
  fact: string;
  collection: string | null;
  item_key: string | null;
  /** The value the evaluation used: null when nobody has stated it. */
  value: unknown;
  source: "stated" | "derived" | null;
  /** Live shared statements, one per side (its latest). */
  statements: FactStatement[];
  /** The reader's own side's private drafts. */
  drafts: FactStatement[];
  conflict: boolean;
};

export type DocumentTypeRow = {
  id: string;
  case_id: string;
  case_document_id: string;
  entry_id: string;
  pack_id: string;
  document_type_id: string;
  instance_key: string;
  created_at: string;
};

export type FiledDocument = {
  id: string;
  title: string;
  visibility: "shared" | "side";
  withdrawn_at: string | null;
};

export type Classification = ManifestStatement & {
  case_document_id: string;
  document_type_id: string;
  instance_key: string;
  confirmed: boolean;
};

export type ResolutionStatement = ManifestStatement & {
  flag_key: string;
  state: "not_applicable" | "resolved";
  reason: string;
  /** Applied to the flag: shared, live, and no other side disputes it. */
  applied: boolean;
};

export type RequestView = ManifestStatement & {
  title: string;
  sent_on: string;
  to_side_id: string | null;
  responded_on: string | null;
  /** "request" for a request entry; otherwise what is waiting on an answer. */
  source: "request" | "order_version" | "requirement" | "stage_claim";
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SETTLED = new Set(["confirmed", "verified", "not_applicable"]);

function isLive(ctx: DerivationContext, entry: EntryRow): boolean {
  return !entry.withdrawn_at && !ctx.superseded.has(entry.id);
}

function statementOf(ctx: DerivationContext, entry: EntryRow): ManifestStatement {
  return {
    entry_id: entry.id,
    side_id: entry.side_id,
    visibility: entry.visibility,
    created_at: entry.created_at,
    stances: Object.fromEntries(stancesOn(ctx, entry.id)),
  };
}

function hasDispute(statement: ManifestStatement): boolean {
  return Object.values(statement.stances).includes("dispute");
}

function byCreated<T extends { created_at: string }>(a: T, b: T): number {
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
}

/** Latest statement per side. */
function latestPerSide<T extends ManifestStatement>(statements: T[]): T[] {
  const bySide = new Map<string, T>();
  for (const statement of [...statements].sort(byCreated)) bySide.set(statement.side_id, statement);
  return [...bySide.values()].sort(byCreated);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Group statements by value, for a conflict's evidence. */
function valueGroups(statements: Array<{ value: unknown; side_id: string }>) {
  const groups: Array<{ value: unknown; sideIds: string[] }> = [];
  for (const statement of statements) {
    const group = groups.find((g) => sameValue(g.value, statement.value));
    if (group) group.sideIds.push(statement.side_id);
    else groups.push({ value: statement.value, sideIds: [statement.side_id] });
  }
  return groups;
}

export function factKey(fact: string, collection: string | null, itemKey: string | null): string {
  return collection && itemKey ? `${collection}/${itemKey}/${fact}` : fact;
}

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

/**
 * The value of every fact anyone has stated. A court side's latest word wins;
 * otherwise the latest statement. When sides state different values, or any
 * side disputes a statement, the fact is in conflict: the evaluation still
 * runs on the chosen value, and a "contradictory" flag says which.
 */
export function resolveFacts(input: {
  ctx: DerivationContext;
  entries: EntryRow[];
  readerSideId: string;
}): ResolvedFact[] {
  const groups = new Map<string, { fact: string; collection: string | null; item: string | null; live: FactStatement[]; drafts: FactStatement[] }>();
  for (const entry of input.entries) {
    if (entry.kind !== "case_fact" || !isLive(input.ctx, entry)) continue;
    const body = entry.body as Record<string, unknown>;
    const fact = typeof body.fact === "string" ? body.fact : null;
    if (!fact) continue;
    const collection = typeof body.collection === "string" ? body.collection : null;
    const item = typeof body.item_key === "string" ? body.item_key : null;
    if (entry.visibility !== "shared" && entry.side_id !== input.readerSideId) continue;
    const key = factKey(fact, collection, item);
    const group = groups.get(key) ?? { fact, collection, item, live: [], drafts: [] };
    groups.set(key, group);
    const statement: FactStatement = {
      ...statementOf(input.ctx, entry),
      value: body.value,
      detail: typeof body.detail === "string" ? body.detail : null,
    };
    if (entry.visibility === "shared") group.live.push(statement);
    else if (entry.side_id === input.readerSideId) group.drafts.push(statement);
  }

  const out: ResolvedFact[] = [];
  for (const [key, group] of groups) {
    const statements = latestPerSide(group.live);
    const court = statements.filter((s) => input.ctx.sides.get(s.side_id)?.kind === "court").at(-1);
    const chosen = court ?? statements.at(-1);
    const conflict =
      statements.length > 0 &&
      (valueGroups(statements).length > 1 || statements.some(hasDispute));
    out.push({
      key,
      fact: group.fact,
      collection: group.collection,
      item_key: group.item,
      value: chosen ? chosen.value : null,
      source: chosen ? "stated" : null,
      statements,
      drafts: group.drafts.sort(byCreated),
      conflict,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * Facts the record already holds, used only where no side has stated them:
 * an operative dispositional order says disposition was entered (and when),
 * and a closed case is closed.
 */
export function derivedFacts(board: CaseBoard): Record<string, FactValue> {
  const out: Record<string, FactValue> = {};
  const dispositional = board.orders
    .filter((order) => order.order_kind === "dispositional" && order.operative_version_id)
    .map((order) => order.versions.find((v) => v.id === order.operative_version_id))
    .filter((v): v is NonNullable<typeof v> => Boolean(v));
  if (dispositional.length > 0) {
    out.dispositionEntered = true;
    const signed = dispositional
      .map((v) => v.signed_on)
      .filter((d): d is string => Boolean(d))
      .sort();
    if (signed.length) out.dispositionalOrderOn = signed[0];
  }
  if (board.case.status === "closed") out.caseClosed = true;
  return out;
}

// ---------------------------------------------------------------------------
// Document types
// ---------------------------------------------------------------------------

/**
 * Which filed document is which. A classification counts when its entry and
 * its document are shared and live. It is confirmed when a court side made
 * it, when another side has confirmed it and none disputes it, or when no
 * other side has members to answer. Sides that type one document differently,
 * or a dispute, put the document in conflict.
 */
export function resolveDocumentTypes(input: {
  ctx: DerivationContext;
  rows: DocumentTypeRow[];
  documents: FiledDocument[];
  packId: string;
  readerSideId: string;
}): { classifications: Classification[]; drafts: Classification[]; conflicts: ConflictCheck[] } {
  const docs = new Map(input.documents.map((d) => [d.id, d]));
  const otherMembers = (sideId: string) =>
    [...input.ctx.sides.values()].some((side) => side.has_members && side.id !== sideId);
  const live: Classification[] = [];
  const drafts: Classification[] = [];
  for (const row of input.rows) {
    const entry = input.ctx.entries.get(row.entry_id);
    const doc = docs.get(row.case_document_id);
    if (!entry || !doc || doc.withdrawn_at || row.pack_id !== input.packId) continue;
    if (entry.withdrawn_at || input.ctx.superseded.has(entry.id)) continue;
    const statement = statementOf(input.ctx, entry as EntryRow);
    const stances = Object.values(statement.stances);
    const author = input.ctx.sides.get(entry.side_id);
    const classification: Classification = {
      ...statement,
      case_document_id: row.case_document_id,
      document_type_id: row.document_type_id,
      instance_key: row.instance_key,
      confirmed:
        !stances.includes("dispute") &&
        (author?.kind === "court" || stances.includes("confirm") || !otherMembers(entry.side_id)),
    };
    if (entry.visibility === "shared" && doc.visibility === "shared") live.push(classification);
    else if (entry.side_id === input.readerSideId) drafts.push(classification);
  }

  const classifications: Classification[] = [];
  const conflicts: ConflictCheck[] = [];
  const byDoc = new Map<string, Classification[]>();
  for (const c of live) byDoc.set(c.case_document_id, [...(byDoc.get(c.case_document_id) ?? []), c]);
  for (const [docId, list] of byDoc) {
    const latest = latestPerSide(list);
    classifications.push(...latest);
    const values = latest.map((c) => ({
      side_id: c.side_id,
      value: c.instance_key ? `${c.document_type_id}/${c.instance_key}` : c.document_type_id,
    }));
    const groups = valueGroups(values);
    if (groups.length > 1 || latest.some(hasDispute)) {
      conflicts.push({
        subject: "document",
        id: docId,
        title: `what "${docs.get(docId)?.title ?? "a document"}" is`,
        values: groups,
        entryIds: latest.map((c) => c.entry_id),
      });
    }
  }
  return { classifications: classifications.sort(byCreated), drafts: drafts.sort(byCreated), conflicts };
}

// ---------------------------------------------------------------------------
// Requirements
// ---------------------------------------------------------------------------

const OWNER_OF: Record<CaseSideKind, Role> = {
  parent: "parent",
  agency: "agency",
  court: "court",
  child: "any",
};

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Live, shared requirements, reduced to what the flag rules read. */
export function requirementChecks(board: CaseBoard): RequirementCheck[] {
  const signedOn = new Map<string, string | null>();
  for (const order of board.orders) {
    const operative = order.versions.find((v) => v.id === order.operative_version_id);
    signedOn.set(order.id, operative?.signed_on ?? null);
  }
  const out: RequirementCheck[] = [];
  for (const requirement of board.requirements) {
    if (requirement.status !== "live" || requirement.terms.visibility !== "shared") continue;
    const terms = requirement.terms.body;
    const missing: string[] = [];
    if (!terms.standard) missing.push("standard");
    if (!terms.due) missing.push("due");
    if (!terms.verifier_side_kind) missing.push("verifier");

    let dueOn: string | null = null;
    if (terms.due?.kind === "date" && ISO_DATE.test(terms.due.on)) dueOn = terms.due.on;
    if (terms.due?.kind === "relative" && terms.due.after === "order_signed" && requirement.order_id) {
      const signed = signedOn.get(requirement.order_id);
      if (signed) dueOn = addDays(signed, terms.due.days);
    }
    const state = (stage: string) => requirement.stages.find((cell) => cell.stage === stage)?.state ?? "open";
    out.push({
      id: requirement.id,
      title: terms.action.length > 120 ? `${terms.action.slice(0, 117)}...` : terms.action,
      owner: OWNER_OF[terms.obligor_kind] ?? "any",
      missingTerms: missing,
      clauseChanged: requirement.clause_changed,
      dueOn,
      done: SETTLED.has(state("completed")) || SETTLED.has(state("verified")),
      gaps: requirement.gaps,
      disputedStages: requirement.stages.filter((cell) => cell.state === "disputed").map((cell) => cell.stage),
    });
  }
  return out;
}

/**
 * Collection items drawn from requirements (pack.collections[*].fromRequirements):
 * one item per live shared requirement of the category, keyed by its id.
 */
export function requirementItems(pack: JurisdictionPack, board: CaseBoard): Record<string, CaseItem[]> {
  const out: Record<string, CaseItem[]> = {};
  for (const [name, def] of Object.entries(pack.collections ?? {})) {
    const from = def.fromRequirements;
    if (!from) continue;
    out[name] = board.requirements
      .filter((r) => r.status === "live" && r.terms.visibility === "shared" && r.category === from.category)
      .map((r) => {
        const item: CaseItem = { key: r.id, title: r.terms.body.action };
        for (const [field, stage] of Object.entries(from.fields)) {
          item[field] = SETTLED.has(r.stages.find((cell) => cell.stage === stage)?.state ?? "open");
        }
        return item;
      });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Requests and answers
// ---------------------------------------------------------------------------

/**
 * What is waiting on another side: request entries, and shared order
 * versions, requirement terms and stage claims that no other side has
 * confirmed or disputed. Silence is never consent (phase 2 decision 4), so
 * these become "pending" flags once the pack's window passes.
 */
export function pendingRequests(input: {
  ctx: DerivationContext;
  entries: EntryRow[];
  board: CaseBoard;
}): RequestView[] {
  const { ctx } = input;
  const others = (sideId: string) =>
    [...ctx.sides.values()].some((side) => side.has_members && side.id !== sideId);
  const day = (iso: string) => iso.slice(0, 10);
  const out: RequestView[] = [];

  for (const entry of input.entries) {
    if (entry.kind !== "request" || entry.visibility !== "shared" || !isLive(ctx, entry)) continue;
    const body = entry.body as Record<string, unknown>;
    const to = typeof body.to_side_id === "string" ? body.to_side_id : null;
    const answers = (ctx.responses.get(entry.id) ?? [])
      .filter((r) => r.side_id !== entry.side_id && (!to || r.side_id === to))
      .sort(byCreated);
    out.push({
      ...statementOf(ctx, entry),
      title: typeof body.title === "string" ? body.title : "Request",
      sent_on: typeof body.sent_on === "string" && ISO_DATE.test(body.sent_on) ? body.sent_on : day(entry.created_at),
      to_side_id: to,
      responded_on: answers[0] ? day(answers[0].created_at) : null,
      source: "request",
    });
  }

  const awaiting = (
    entryId: string,
    title: string,
    source: RequestView["source"],
  ) => {
    const entry = ctx.entries.get(entryId) as EntryRow | undefined;
    if (!entry || entry.visibility !== "shared" || !isLive(ctx, entry)) return;
    if (ctx.sides.get(entry.side_id)?.kind === "court" || !others(entry.side_id)) return;
    if (stancesOn(ctx, entryId).size > 0) return;
    out.push({
      ...statementOf(ctx, entry),
      title,
      sent_on: day(entry.created_at),
      to_side_id: null,
      responded_on: null,
      source,
    });
  };
  for (const order of input.board.orders) {
    for (const version of order.versions) {
      awaiting(version.entry_id, `Answer ${order.title}, version ${version.version_no}`, "order_version");
    }
  }
  for (const requirement of input.board.requirements) {
    if (requirement.status === "withdrawn") continue;
    const action = requirement.terms.body.action;
    awaiting(requirement.terms.entry_id, `Answer the terms: ${action}`, "requirement");
    for (const claim of requirement.claims) {
      awaiting(claim.entry_id, `Answer the ${claim.stage} claim: ${action}`, "stage_claim");
    }
  }
  return out.sort(byCreated);
}

/** Requests in the pack's shape. The id is the entry id. */
export function packRequests(requests: RequestView[], sideKinds: Map<string, CaseSideKind>): CaseRequest[] {
  return requests.map((r) => ({
    id: r.entry_id,
    title: r.title,
    sentOn: r.sent_on,
    respondedOn: r.responded_on,
    owner: r.to_side_id ? (OWNER_OF[sideKinds.get(r.to_side_id) ?? "child"] ?? "any") : "any",
  }));
}

// ---------------------------------------------------------------------------
// Resolutions
// ---------------------------------------------------------------------------

/**
 * Each flag's latest live resolution per side. A resolution applies when it
 * is shared and no other side disputes it; when several sides resolved the
 * same flag, the latest applied one is used.
 */
export function resolveResolutions(input: {
  ctx: DerivationContext;
  entries: EntryRow[];
  readerSideId: string;
}): { resolutions: ResolutionStatement[]; drafts: ResolutionStatement[]; applied: FlagResolution[] } {
  const live: ResolutionStatement[] = [];
  const drafts: ResolutionStatement[] = [];
  for (const entry of input.entries) {
    if (entry.kind !== "flag_resolution" || !isLive(input.ctx, entry)) continue;
    const body = entry.body as Record<string, unknown>;
    if (typeof body.flag_key !== "string" || (body.state !== "not_applicable" && body.state !== "resolved")) continue;
    const statement = statementOf(input.ctx, entry);
    const resolution: ResolutionStatement = {
      ...statement,
      flag_key: body.flag_key,
      state: body.state,
      reason: typeof body.reason === "string" ? body.reason : "",
      applied: entry.visibility === "shared" && !hasDispute(statement),
    };
    if (entry.visibility === "shared") live.push(resolution);
    else if (entry.side_id === input.readerSideId) drafts.push(resolution);
  }
  const applied = new Map<string, FlagResolution>();
  for (const r of live.filter((r) => r.applied).sort(byCreated)) {
    applied.set(r.flag_key, { flagKey: r.flag_key, state: r.state, reason: r.reason });
  }
  return { resolutions: live.sort(byCreated), drafts: drafts.sort(byCreated), applied: [...applied.values()] };
}

// ---------------------------------------------------------------------------
// The evaluation input
// ---------------------------------------------------------------------------

/**
 * Assemble the pack's input. Stated facts win over derived ones; item facts
 * fill or override the fields of requirement-derived items with the same key.
 * Only facts the pack declares are passed on.
 */
export function buildCaseInput(input: {
  pack: JurisdictionPack;
  asOf: string;
  facts: ResolvedFact[];
  derived: Record<string, FactValue>;
  classifications: Classification[];
  requirementItems: Record<string, CaseItem[]>;
  requirements: RequirementCheck[];
  requests: CaseRequest[];
  conflicts: ConflictCheck[];
  resolutions: FlagResolution[];
  /** Phase 4: checks from the tracks (cases.tracks.ts). */
  tracks?: TrackCheck[];
}): CaseInput {
  const declared = new Map<string, FactDefinition>(input.pack.facts.map((f) => [f.id, f]));
  const facts: Record<string, FactValue> = {};
  for (const [name, value] of Object.entries(input.derived)) if (declared.has(name)) facts[name] = value;
  let isIndianChild: boolean | undefined;

  const collections: Record<string, CaseItem[]> = {};
  for (const [name, items] of Object.entries(input.requirementItems)) collections[name] = items.map((i) => ({ ...i }));

  for (const fact of input.facts) {
    if (fact.source !== "stated") continue;
    if (fact.collection && fact.item_key) {
      const def = input.pack.collections?.[fact.collection];
      if (!def || !def.fields.some((f) => f.id === fact.fact)) continue;
      const items = (collections[fact.collection] ??= []);
      let item = items.find((i) => i.key === fact.item_key);
      if (!item) {
        item = { key: fact.item_key };
        items.push(item);
      }
      item[fact.fact] = fact.value;
    } else if (fact.fact === "isIndianChild") {
      isIndianChild = fact.value === true;
    } else if (declared.has(fact.fact)) {
      facts[fact.fact] = fact.value as FactValue;
    }
  }

  return {
    asOf: input.asOf,
    ...(isIndianChild !== undefined ? { isIndianChild } : {}),
    facts,
    collections,
    documents: input.classifications.map((c): PackCaseDocument => ({
      documentTypeId: c.document_type_id,
      ...(c.instance_key ? { instanceKey: c.instance_key } : {}),
      uploadedOn: c.created_at.slice(0, 10),
      confirmed: c.confirmed,
    })),
    requests: input.requests,
    requirements: input.requirements,
    conflicts: input.conflicts,
    tracks: input.tracks ?? [],
    resolutions: input.resolutions,
  };
}

/**
 * The case facts and placement changes the tracks read (phase 4), from the
 * stated facts and the derived ones, without a pack: the tracks work for a
 * case whose jurisdiction has no pack yet. A stated value wins.
 */
export function trackFacts(
  facts: ResolvedFact[],
  derived: Record<string, FactValue>,
): { facts: Record<string, FactValue>; placementChanges: CaseItem[] } {
  const out: Record<string, FactValue> = { ...derived };
  const changes = new Map<string, CaseItem>();
  for (const fact of facts) {
    if (fact.source !== "stated") continue;
    if (!fact.collection) {
      out[fact.fact] = fact.value as FactValue;
    } else if (fact.collection === "placementChanges" && fact.item_key) {
      const item = changes.get(fact.item_key) ?? { key: fact.item_key };
      item[fact.fact] = fact.value;
      changes.set(fact.item_key, item);
    }
  }
  return { facts: out, placementChanges: [...changes.values()] };
}

/** Facts in conflict, as checks for the flag table. */
export function factConflicts(pack: JurisdictionPack, facts: ResolvedFact[]): ConflictCheck[] {
  const titles = new Map(pack.facts.map((f) => [f.id, f.title]));
  return facts
    .filter((f) => f.conflict)
    .map((f) => ({
      subject: "fact",
      id: f.key,
      title: f.collection
        ? `${f.fact} of ${f.collection} item ${f.item_key}`
        : (titles.get(f.fact) ?? f.fact),
      values: valueGroups(f.statements),
      entryIds: f.statements.map((s) => s.entry_id),
    }));
}
