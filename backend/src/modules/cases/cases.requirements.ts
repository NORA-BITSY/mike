// Phase 2 of the cases module: court orders, the requirements drawn from
// them, and claims about the six stages of each requirement
// (docs/phase2-requirements.md).
//
// The same three duties as cases.service.ts, and nothing else:
//
//   1. validate the payload before any query;
//   2. pass every call through `requireMembership`, so a case the caller is
//      not on is "not found" before anything is read;
//   3. reach orders, requirements and claims only through the nora_*
//      functions, which take the acting user, derive that user's side, and
//      return only what that side may see. Nothing here selects from the
//      phase 2 tables or from nora_case_entries directly.
//
// Standing, the operative version of an order, whether a requirement is in
// force and the state of each stage are derived in cases.board.ts from what
// the reader can see, never stored.

import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import {
  failure,
  internalFailure,
  ok,
  type ServiceResult,
} from "../../lib/serviceResult";
import { auditCaseAction } from "./cases.audit";
import {
  CLAIM_STAGES,
  CLAIM_VALUES,
  buildContext,
  claimStageState,
  clauseStatus,
  operativeVersion,
  progressOf,
  requiredStageState,
  standingOf,
  stancesOn,
  type BoardClaim,
  type BoardClause,
  type BoardEntry,
  type BoardResponse,
  type BoardSide,
  type BoardVersion,
  type ClaimStage,
  type ClaimValue,
  type DerivationContext,
  type RequirementStatus,
  type Stage,
  type StageCell,
  type Standing,
} from "./cases.board";
import {
  CASE_SIDE_KINDS,
  DATE_RE,
  isOneOf,
  isRecord,
  mapRefusal,
  requireMembership,
  trimmed,
  type CaseMembership,
  type CaseSideKind,
} from "./cases.shared";
import {
  REQUIREMENT_CONTROLS,
  requirementDetailGaps,
  type RequirementControl,
  type RequirementDetailGap,
} from "./cases.requirementDetails";

export const ORDER_KINDS = [
  "temporary_custody",
  "dispositional",
  "permanency",
  "revision",
  "change_of_placement",
  "visitation",
  "other",
] as const;
export type OrderKind = (typeof ORDER_KINDS)[number];

export const REQUIREMENT_BASES = ["order", "case_plan", "statute", "agreement", "other"] as const;
export type RequirementBasis = (typeof REQUIREMENT_BASES)[number];

export const REQUIREMENT_CATEGORIES = [
  "condition_for_return",
  "service",
  "visitation",
  "testing",
  "assessment",
  "communication",
  "court_action",
  "other",
] as const;
export type RequirementCategory = (typeof REQUIREMENT_CATEGORIES)[number];

const VISIBILITIES = ["shared", "side"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const MAX_CLAUSES = 500;
export const MAX_CLAUSE_TEXT = 20_000;
export const MAX_EVIDENCE = 20;
const MAX_TEXT = 10_000;

const ORDER_NOT_FOUND = "Order not found";
const REQUIREMENT_NOT_FOUND = "Requirement not found";

// ---------------------------------------------------------------------------
// Rows as the nora_*_for functions return them
// ---------------------------------------------------------------------------

type OrderRow = {
  id: string;
  case_id: string;
  order_kind: OrderKind;
  title: string;
  entry_id: string;
  created_at: string;
};

type VersionRow = BoardVersion & {
  case_id: string;
  signed_on: string | null;
  effective_on: string | null;
  case_document_id: string | null;
  created_at: string;
};

type ClauseRow = BoardClause & {
  case_id: string;
  clause_key: string;
  position: number;
  text: string;
  created_at: string;
};

type RequirementRow = {
  id: string;
  case_id: string;
  clause_id: string | null;
  basis: RequirementBasis;
  category: RequirementCategory;
  origin_entry_id: string;
  created_at: string;
};

type TermsRow = { id: string; requirement_id: string; entry_id: string; created_at: string };

type ClaimRow = BoardClaim & { case_id: string; created_at: string };

export type EntryRow = BoardEntry & {
  case_id: string;
  author_user_id: string | null;
  kind: string;
  body: Record<string, unknown>;
  withdrawn_by: string | null;
};

export type ResponseRow = BoardResponse & {
  id: string;
  case_id: string;
  author_user_id: string | null;
  body: { text?: string };
};

// ---------------------------------------------------------------------------
// What the API returns
// ---------------------------------------------------------------------------

export type RecordStatement = {
  entry_id: string;
  side_id: string;
  author_user_id: string | null;
  visibility: Visibility;
  created_at: string;
  withdrawn_at: string | null;
  standing: Standing;
  /** Each other side's latest confirm or dispute, by side id. */
  stances: Record<string, "confirm" | "dispute">;
  responses: ResponseRow[];
};

export type CaseOrderClause = {
  id: string;
  clause_key: string;
  position: number;
  text: string;
  change: BoardClause["change"];
  prior_clause_id: string | null;
};

export type CaseOrderVersion = RecordStatement & {
  id: string;
  version_no: number;
  prior_version_id: string | null;
  signed_on: string | null;
  effective_on: string | null;
  case_document_id: string | null;
  clauses: CaseOrderClause[];
};

export type CaseOrder = {
  id: string;
  order_kind: OrderKind;
  title: string;
  created_at: string;
  operative_version_id: string | null;
  versions: CaseOrderVersion[];
};

export type RequirementTerms = {
  action: string;
  obligor_kind: CaseSideKind;
  obligor_side_id?: string;
  standard?: string;
  verifier_side_kind?: CaseSideKind;
  due?:
    | { kind: "date"; on: string }
    | { kind: "relative"; days: number; after: string }
    | { kind: "ongoing" };
  recurrence?: string;
  clause_quote?: string;
  notes?: string;
  /** Where the requirement comes from, when it rests on no order clause. */
  authority_ref?: string;
  /** Whose control finishing it depends on. */
  control?: RequirementControl;
  /** Who arranges or carries it out, when that is not the obligor itself. */
  implementation_owner?: string;
  /** How it is paid for, as the author records it. */
  funding?: string;
  /** What counts as proof that it was done. */
  completion_proof?: string;
};

export type CaseStageClaim = RecordStatement & {
  id: string;
  stage: ClaimStage;
  claim: ClaimValue;
  occurrence: string;
  as_of: string | null;
  detail: string | null;
  evidence: Evidence[];
  supersedes_id: string | null;
};

export type CaseRequirement = {
  id: string;
  clause_id: string | null;
  order_id: string | null;
  basis: RequirementBasis;
  category: RequirementCategory;
  created_at: string;
  status: RequirementStatus;
  /** The clause it rests on changed in a later operative version. */
  clause_changed: boolean;
  terms: RecordStatement & { body: RequirementTerms };
  /** Earlier terms entries, oldest first. */
  prior_terms_entry_ids: string[];
  stages: StageCell[];
  reached: Stage | null;
  gaps: Stage[];
  /** One set of claimed stages per occurrence of a recurring requirement. */
  occurrences: Array<{
    occurrence: string;
    stages: StageCell[];
    reached: Stage | null;
    gaps: Stage[];
  }>;
  claims: CaseStageClaim[];
  /** Details the record does not yet say (cases.requirementDetails.ts). */
  detail_gaps: RequirementDetailGap[];
};

export type CaseBoard = {
  case: CaseMembership;
  sides: Array<BoardSide & { label: string }>;
  orders: CaseOrder[];
  requirements: CaseRequirement[];
};

export type Evidence = {
  case_document_id: string;
  page?: number;
  start?: number;
  end?: number;
  note?: string;
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type Check<T> = { ok: true; value: T } | { ok: false; message: string };
const good = <T>(value: T): Check<T> => ({ ok: true, value });
const bad = <T>(message: string): Check<T> => ({ ok: false, message });

export function optionalDate(value: unknown, name: string): Check<string | null> {
  if (value === undefined || value === null || value === "") return good(null);
  if (
    typeof value !== "string" ||
    !DATE_RE.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  ) {
    return bad(`${name} must be a date as YYYY-MM-DD.`);
  }
  return good(value);
}

export function optionalUuid(value: unknown, name: string): Check<string | null> {
  if (value === undefined || value === null || value === "") return good(null);
  if (typeof value !== "string" || !isUuid(value)) return bad(`${name} must be an id.`);
  return good(value.toLowerCase());
}

export function optionalText(value: unknown, name: string, max: number): Check<string | null> {
  if (value === undefined || value === null) return good(null);
  const text = trimmed(value);
  if (text === null || text.length > max) return bad(`${name} must be text of at most ${max} characters.`);
  return good(text.length ? text : null);
}

export function requiredText(value: unknown, name: string, max: number): Check<string> {
  const text = trimmed(value);
  if (!text || text.length > max) return bad(`${name} must be 1 to ${max} characters.`);
  return good(text);
}

export function visibilityOf(value: unknown): Check<Visibility> {
  return isOneOf(VISIBILITIES, value)
    ? good(value)
    : bad(`visibility must be one of: ${VISIBILITIES.join(", ")}.`);
}

type ClauseInput = { clause_key: string; text: string; prior_clause_key?: string };

function clausesOf(value: unknown, allowPrior: boolean): Check<ClauseInput[]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CLAUSES) {
    return bad(`clauses must be a list of 1 to ${MAX_CLAUSES} clauses.`);
  }
  const keys = new Set<string>();
  const out: ClauseInput[] = [];
  for (const [index, raw] of value.entries()) {
    if (!isRecord(raw)) return bad(`clauses[${index}] must be an object.`);
    const key = requiredText(raw.clause_key, `clauses[${index}].clause_key`, 40);
    if (!key.ok) return key;
    if (key.value.startsWith("removed:")) {
      return bad(`clauses[${index}].clause_key cannot start with "removed:".`);
    }
    if (keys.has(key.value)) return bad(`clause_key ${key.value} appears twice.`);
    keys.add(key.value);
    const text = requiredText(raw.text, `clauses[${index}].text`, MAX_CLAUSE_TEXT);
    if (!text.ok) return text;
    const clause: ClauseInput = { clause_key: key.value, text: text.value };
    if (raw.prior_clause_key !== undefined && raw.prior_clause_key !== null) {
      if (!allowPrior) return bad("A first version has no prior clauses to pair with.");
      const prior = requiredText(raw.prior_clause_key, `clauses[${index}].prior_clause_key`, 40);
      if (!prior.ok) return prior;
      clause.prior_clause_key = prior.value;
    }
    out.push(clause);
  }
  return good(out);
}

function sideKind(value: unknown, name: string, required: boolean): Check<CaseSideKind | null> {
  if (!required && (value === undefined || value === null || value === "")) return good(null);
  return isOneOf(CASE_SIDE_KINDS, value)
    ? good(value)
    : bad(`${name} must be one of: ${CASE_SIDE_KINDS.join(", ")}.`);
}

function termsOf(value: unknown): Check<RequirementTerms> {
  if (!isRecord(value)) return bad("terms must be an object with at least action and obligor_kind.");
  const action = requiredText(value.action, "terms.action", 2000);
  if (!action.ok) return action;
  const obligor = sideKind(value.obligor_kind, "terms.obligor_kind", true);
  if (!obligor.ok) return obligor;
  const obligorSide = optionalUuid(value.obligor_side_id, "terms.obligor_side_id");
  if (!obligorSide.ok) return obligorSide;
  const standard = optionalText(value.standard, "terms.standard", 2000);
  if (!standard.ok) return standard;
  const verifier = sideKind(value.verifier_side_kind, "terms.verifier_side_kind", false);
  if (!verifier.ok) return verifier;
  const recurrence = optionalText(value.recurrence, "terms.recurrence", 80);
  if (!recurrence.ok) return recurrence;
  const quote = optionalText(value.clause_quote, "terms.clause_quote", 5000);
  if (!quote.ok) return quote;
  const notes = optionalText(value.notes, "terms.notes", 5000);
  if (!notes.ok) return notes;
  const authorityRef = optionalText(value.authority_ref, "terms.authority_ref", 2000);
  if (!authorityRef.ok) return authorityRef;
  if (value.control !== undefined && value.control !== null && !isOneOf(REQUIREMENT_CONTROLS, value.control)) {
    return bad(`terms.control must be one of: ${REQUIREMENT_CONTROLS.join(", ")}.`);
  }
  const owner = optionalText(value.implementation_owner, "terms.implementation_owner", 300);
  if (!owner.ok) return owner;
  const funding = optionalText(value.funding, "terms.funding", 2000);
  if (!funding.ok) return funding;
  const proof = optionalText(value.completion_proof, "terms.completion_proof", 2000);
  if (!proof.ok) return proof;

  const terms: RequirementTerms = { action: action.value, obligor_kind: obligor.value as CaseSideKind };
  if (obligorSide.value) terms.obligor_side_id = obligorSide.value;
  if (standard.value) terms.standard = standard.value;
  if (verifier.value) terms.verifier_side_kind = verifier.value;
  if (recurrence.value) terms.recurrence = recurrence.value;
  if (quote.value) terms.clause_quote = quote.value;
  if (notes.value) terms.notes = notes.value;
  if (authorityRef.value) terms.authority_ref = authorityRef.value;
  if (isOneOf(REQUIREMENT_CONTROLS, value.control)) terms.control = value.control;
  if (owner.value) terms.implementation_owner = owner.value;
  if (funding.value) terms.funding = funding.value;
  if (proof.value) terms.completion_proof = proof.value;

  const due = value.due;
  if (due !== undefined && due !== null) {
    if (!isRecord(due)) return bad("terms.due must be an object.");
    if (due.kind === "date") {
      const on = optionalDate(due.on, "terms.due.on");
      if (!on.ok) return on;
      if (!on.value) return bad("terms.due.on is required for a fixed date.");
      terms.due = { kind: "date", on: on.value };
    } else if (due.kind === "relative") {
      const days = due.days;
      if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650) {
        return bad("terms.due.days must be a whole number from 1 to 3650.");
      }
      const after = requiredText(due.after, "terms.due.after", 80);
      if (!after.ok) return after;
      terms.due = { kind: "relative", days, after: after.value };
    } else if (due.kind === "ongoing") {
      terms.due = { kind: "ongoing" };
    } else {
      return bad("terms.due.kind must be one of: date, relative, ongoing.");
    }
  }
  return good(terms);
}

/** The terms as an entry body. `text` lets the plain record view show it. */
function termsBody(terms: RequirementTerms): Record<string, unknown> {
  return { text: terms.action, ...terms };
}

export function evidenceOf(value: unknown): Check<Evidence[]> {
  if (value === undefined || value === null) return good([]);
  if (!Array.isArray(value) || value.length > MAX_EVIDENCE) {
    return bad(`evidence must be a list of at most ${MAX_EVIDENCE} items.`);
  }
  const out: Evidence[] = [];
  for (const [index, raw] of value.entries()) {
    if (!isRecord(raw)) return bad(`evidence[${index}] must be an object.`);
    const doc = optionalUuid(raw.case_document_id, `evidence[${index}].case_document_id`);
    if (!doc.ok) return doc;
    if (!doc.value) return bad(`evidence[${index}].case_document_id is required.`);
    const item: Evidence = { case_document_id: doc.value };
    for (const field of ["page", "start", "end"] as const) {
      const n = raw[field];
      if (n === undefined || n === null) continue;
      if (typeof n !== "number" || !Number.isInteger(n) || n < (field === "page" ? 1 : 0)) {
        return bad(`evidence[${index}].${field} must be a whole number.`);
      }
      item[field] = n;
    }
    const note = optionalText(raw.note, `evidence[${index}].note`, 500);
    if (!note.ok) return note;
    if (note.value) item.note = note.value;
    out.push(item);
  }
  return good(out);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type Loaded = {
  seat: CaseMembership;
  sides: Array<BoardSide & { label: string }>;
  ctx: DerivationContext;
  entries: Map<string, EntryRow>;
  responses: Map<string, ResponseRow[]>;
  orders: OrderRow[];
  versions: VersionRow[];
  clauses: ClauseRow[];
  requirements: RequirementRow[];
  terms: TermsRow[];
  claims: ClaimRow[];
};

async function rpcRows<T>(
  db: Db,
  name: string,
  caseId: string,
  userId: string,
): Promise<ServiceResult<T[]>> {
  const { data, error } = await db.rpc(name, { p_case_id: caseId, p_user_id: userId });
  if (error) return internalFailure(error);
  return ok((data ?? []) as T[]);
}

async function load(
  db: Db,
  userId: string,
  caseId: string,
  scope: "orders" | "board",
): Promise<ServiceResult<Loaded>> {
  const seat = await requireMembership(db, userId, caseId);
  if (!seat.ok) return seat;

  const sides = await db
    .from("nora_case_sides")
    .select("id, kind, label")
    .eq("case_id", caseId)
    .order("created_at", { ascending: true });
  if (sides.error) return internalFailure(sides.error);
  const members = await db
    .from("nora_case_members")
    .select("side_id")
    .eq("case_id", caseId)
    .is("removed_at", null);
  if (members.error) return internalFailure(members.error);
  const seated = new Set(((members.data ?? []) as Array<{ side_id: string }>).map((m) => m.side_id));

  const entries = await rpcRows<EntryRow>(db, "nora_case_entries_for", caseId, userId);
  if (!entries.ok) return entries;
  const responses = await rpcRows<ResponseRow>(db, "nora_case_entry_responses_for", caseId, userId);
  if (!responses.ok) return responses;
  const orders = await rpcRows<OrderRow>(db, "nora_case_orders_for", caseId, userId);
  if (!orders.ok) return orders;
  const versions = await rpcRows<VersionRow>(db, "nora_case_order_versions_for", caseId, userId);
  if (!versions.ok) return versions;
  const clauses = await rpcRows<ClauseRow>(db, "nora_case_order_clauses_for", caseId, userId);
  if (!clauses.ok) return clauses;

  let requirements: RequirementRow[] = [];
  let terms: TermsRow[] = [];
  let claims: ClaimRow[] = [];
  if (scope === "board") {
    const r = await rpcRows<RequirementRow>(db, "nora_case_requirements_for", caseId, userId);
    if (!r.ok) return r;
    const t = await rpcRows<TermsRow>(db, "nora_case_requirement_terms_for", caseId, userId);
    if (!t.ok) return t;
    const c = await rpcRows<ClaimRow>(db, "nora_case_stage_claims_for", caseId, userId);
    if (!c.ok) return c;
    requirements = r.data;
    terms = t.data;
    claims = c.data;
  }

  const boardSides = ((sides.data ?? []) as Array<{ id: string; kind: CaseSideKind; label: string }>).map(
    (side) => ({ ...side, has_members: seated.has(side.id) }),
  );
  const byEntry = new Map<string, ResponseRow[]>();
  for (const response of responses.data) {
    const list = byEntry.get(response.entry_id);
    if (list) list.push(response);
    else byEntry.set(response.entry_id, [response]);
  }
  return ok({
    seat: seat.data,
    sides: boardSides,
    ctx: buildContext({ sides: boardSides, entries: entries.data, responses: responses.data }),
    entries: new Map(entries.data.map((entry) => [entry.id, entry])),
    responses: byEntry,
    orders: orders.data,
    versions: versions.data,
    clauses: clauses.data,
    requirements,
    terms,
    claims,
  });
}

function statement(loaded: Loaded, entryId: string): RecordStatement {
  const entry = loaded.entries.get(entryId);
  return {
    entry_id: entryId,
    side_id: entry?.side_id ?? "",
    author_user_id: entry?.author_user_id ?? null,
    visibility: entry?.visibility ?? "shared",
    created_at: entry?.created_at ?? "",
    withdrawn_at: entry?.withdrawn_at ?? null,
    standing: standingOf(loaded.ctx, entryId),
    stances: Object.fromEntries(stancesOn(loaded.ctx, entryId)),
    responses: loaded.responses.get(entryId) ?? [],
  };
}

function assembleOrders(loaded: Loaded): CaseOrder[] {
  return loaded.orders.map((order) => {
    const versions = loaded.versions
      .filter((version) => version.order_id === order.id)
      .sort((a, b) => a.version_no - b.version_no);
    const operative = operativeVersion(loaded.ctx, versions);
    return {
      id: order.id,
      order_kind: order.order_kind,
      title: order.title,
      created_at: order.created_at,
      operative_version_id: operative?.id ?? null,
      versions: versions.map((version) => ({
        ...statement(loaded, version.entry_id),
        id: version.id,
        version_no: version.version_no,
        prior_version_id: version.prior_version_id,
        signed_on: version.signed_on,
        effective_on: version.effective_on,
        case_document_id: version.case_document_id,
        clauses: loaded.clauses
          .filter((clause) => clause.version_id === version.id)
          .sort((a, b) => a.position - b.position)
          .map((clause) => ({
            id: clause.id,
            clause_key: clause.clause_key,
            position: clause.position,
            text: clause.text,
            change: clause.change,
            prior_clause_id: clause.prior_clause_id,
          })),
      })),
    };
  });
}

function stagesFor(
  loaded: Loaded,
  claims: ClaimRow[],
  verifier: CaseSideKind | null,
): StageCell[] {
  return CLAIM_STAGES.map((stage) =>
    claimStageState(
      loaded.ctx,
      stage,
      claims.filter((claim) => claim.stage === stage),
      verifier,
    ),
  );
}

function assembleRequirements(loaded: Loaded, orders: CaseOrder[]): CaseRequirement[] {
  const versionOrder = new Map(loaded.versions.map((version) => [version.id, version.order_id]));
  const clauseVersion = new Map(loaded.clauses.map((clause) => [clause.id, clause.version_id]));
  const operativeOf = new Map(orders.map((order) => [order.id, order.operative_version_id]));

  return loaded.requirements.map((requirement) => {
    const chain = loaded.terms
      .filter((terms) => terms.requirement_id === requirement.id)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
    const current =
      chain.find((terms) => !loaded.ctx.superseded.has(terms.entry_id)) ?? chain[chain.length - 1];
    const currentEntryId = current?.entry_id ?? requirement.origin_entry_id;
    const body = (loaded.entries.get(currentEntryId)?.body ?? {}) as unknown as RequirementTerms;
    const verifier = isOneOf(CASE_SIDE_KINDS, body.verifier_side_kind) ? body.verifier_side_kind : null;

    let status: RequirementStatus = "live";
    let clauseChanged = false;
    let orderId: string | null = null;
    if (loaded.entries.get(currentEntryId)?.withdrawn_at) {
      status = "withdrawn";
    } else if (requirement.clause_id) {
      orderId = versionOrder.get(clauseVersion.get(requirement.clause_id) ?? "") ?? null;
      const versions = loaded.versions.filter((version) => version.order_id === orderId);
      const operativeId = orderId ? operativeOf.get(orderId) : null;
      const result = clauseStatus({
        clauseId: requirement.clause_id,
        clauses: loaded.clauses,
        versions,
        operative: versions.find((version) => version.id === operativeId) ?? null,
      });
      status = result.status;
      clauseChanged = result.changed;
    }

    const claims = loaded.claims.filter((claim) => claim.requirement_id === requirement.id);
    const whole = claims.filter((claim) => claim.occurrence === "");
    const stages = [requiredStageState(loaded.ctx, currentEntryId), ...stagesFor(loaded, whole, verifier)];
    const occurrenceKeys = [...new Set(claims.map((claim) => claim.occurrence).filter(Boolean))].sort();

    const assembled: Omit<CaseRequirement, "detail_gaps"> = {
      id: requirement.id,
      clause_id: requirement.clause_id,
      order_id: orderId,
      basis: requirement.basis,
      category: requirement.category,
      created_at: requirement.created_at,
      status,
      clause_changed: clauseChanged,
      terms: { ...statement(loaded, currentEntryId), body },
      prior_terms_entry_ids: chain
        .map((terms) => terms.entry_id)
        .filter((entryId) => entryId !== currentEntryId),
      stages,
      ...progressOf(stages),
      occurrences: occurrenceKeys.map((occurrence) => {
        const cells = stagesFor(
          loaded,
          claims.filter((claim) => claim.occurrence === occurrence),
          verifier,
        );
        // An occurrence inherits 'required' from the requirement itself.
        const withRequired = [stages[0], ...cells];
        return { occurrence, stages: cells, ...progressOf(withRequired) };
      }),
      claims: claims.map((claim) => {
        const entry = loaded.entries.get(claim.entry_id);
        const claimBody = (entry?.body ?? {}) as Record<string, unknown>;
        return {
          ...statement(loaded, claim.entry_id),
          id: claim.id,
          stage: claim.stage,
          claim: claim.claim,
          occurrence: claim.occurrence,
          as_of: typeof claimBody.as_of === "string" ? claimBody.as_of : null,
          detail: typeof claimBody.detail === "string" ? claimBody.detail : null,
          evidence: Array.isArray(claimBody.evidence) ? (claimBody.evidence as Evidence[]) : [],
          supersedes_id: entry?.supersedes_id ?? null,
        };
      }),
    };
    return { ...assembled, detail_gaps: requirementDetailGaps(assembled) };
  });
}

/** Orders on the case, as the caller's side sees them, with standing. */
export async function listCaseOrders(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<{ case: CaseMembership; orders: CaseOrder[] }>> {
  const loaded = await load(db, input.userId, input.caseId, "orders");
  if (!loaded.ok) return loaded;
  return ok({ case: loaded.data.seat, orders: assembleOrders(loaded.data) });
}

/** Orders, requirements, and the derived state of every stage. */
export async function getCaseBoard(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<CaseBoard>> {
  const loaded = await load(db, input.userId, input.caseId, "board");
  if (!loaded.ok) return loaded;
  const orders = assembleOrders(loaded.data);
  return ok({
    case: loaded.data.seat,
    sides: loaded.data.sides,
    orders,
    requirements: assembleRequirements(loaded.data, orders),
  });
}

/**
 * The board together with the raw record it was derived from, for phase 3
 * (cases.manifest.ts), which derives facts, document types and flags from
 * the same reader-scoped reads instead of repeating them.
 */
export async function loadCaseRecord(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<
  ServiceResult<{
    board: CaseBoard;
    ctx: DerivationContext;
    entries: EntryRow[];
    responses: ResponseRow[];
  }>
> {
  const loaded = await load(db, input.userId, input.caseId, "board");
  if (!loaded.ok) return loaded;
  const orders = assembleOrders(loaded.data);
  return ok({
    board: {
      case: loaded.data.seat,
      sides: loaded.data.sides,
      orders,
      requirements: assembleRequirements(loaded.data, orders),
    },
    ctx: loaded.data.ctx,
    entries: [...loaded.data.entries.values()],
    responses: [...loaded.data.responses.values()].flat(),
  });
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

const CLOSED = "The case is closed and takes no new entries.";

export async function recordCaseOrder(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ order_id: string; version_id: string; entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "An order needs a kind, a title and clauses.");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  if (!isOneOf(ORDER_KINDS, body.order_kind)) {
    return failure("validation", `order_kind must be one of: ${ORDER_KINDS.join(", ")}.`);
  }
  const title = requiredText(body.title, "title", 200);
  if (!title.ok) return failure("validation", title.message);
  const signed = optionalDate(body.signed_on, "signed_on");
  if (!signed.ok) return failure("validation", signed.message);
  const effective = optionalDate(body.effective_on, "effective_on");
  if (!effective.ok) return failure("validation", effective.message);
  const doc = optionalUuid(body.case_document_id, "case_document_id");
  if (!doc.ok) return failure("validation", doc.message);
  const clauses = clausesOf(body.clauses, false);
  if (!clauses.ok) return failure("validation", clauses.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  const { data, error } = await db.rpc("nora_record_case_order", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_visibility: visibility.value,
    p_order_kind: body.order_kind,
    p_title: title.value,
    p_signed_on: signed.value,
    p_effective_on: effective.value,
    p_case_document_id: doc.value,
    p_clauses: clauses.value,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", "That document is not on this case."),
      state: CLOSED,
      invalid: "A shared order can only cite a shared document.",
    });
  }
  const row = ((data ?? []) as Array<{ order_id: string; version_id: string; entry_id: string }>)[0];
  if (!row) return internalFailure(new Error("nora_record_case_order returned no row"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.order.recorded",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      order_id: row.order_id,
      version_id: row.version_id,
      entry_id: row.entry_id,
      visibility: visibility.value,
      kind: body.order_kind,
    },
  });
  return ok(row);
}

export async function reviseCaseOrder(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; orderId: string; body: unknown },
): Promise<ServiceResult<{ version_id: string; entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "A revision needs the prior version and clauses.");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  const prior = optionalUuid(body.prior_version_id, "prior_version_id");
  if (!prior.ok) return failure("validation", prior.message);
  if (!prior.value) return failure("validation", "prior_version_id is required.");
  const signed = optionalDate(body.signed_on, "signed_on");
  if (!signed.ok) return failure("validation", signed.message);
  const effective = optionalDate(body.effective_on, "effective_on");
  if (!effective.ok) return failure("validation", effective.message);
  const doc = optionalUuid(body.case_document_id, "case_document_id");
  if (!doc.ok) return failure("validation", doc.message);
  const clauses = clausesOf(body.clauses, true);
  if (!clauses.ok) return failure("validation", clauses.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.orderId)) return failure("not_found", ORDER_NOT_FOUND);
  // The order must be on this case, as the caller sees it.
  const orders = await rpcRows<OrderRow>(db, "nora_case_orders_for", input.caseId, input.userId);
  if (!orders.ok) return orders;
  if (!orders.data.some((order) => order.id === input.orderId.toLowerCase())) {
    return failure("not_found", ORDER_NOT_FOUND);
  }

  const { data, error } = await db.rpc("nora_revise_case_order", {
    p_order_id: input.orderId.toLowerCase(),
    p_user_id: input.userId,
    p_visibility: visibility.value,
    p_prior_version_id: prior.value,
    p_signed_on: signed.value,
    p_effective_on: effective.value,
    p_case_document_id: doc.value,
    p_clauses: clauses.value,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", ORDER_NOT_FOUND),
      state: CLOSED,
      invalid:
        "That revision does not fit: check prior_version_id and prior_clause_key, and that a shared revision only cites shared records.",
    });
  }
  const row = ((data ?? []) as Array<{ version_id: string; entry_id: string }>)[0];
  if (!row) return internalFailure(new Error("nora_revise_case_order returned no row"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.order.revised",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      order_id: input.orderId.toLowerCase(),
      version_id: row.version_id,
      entry_id: row.entry_id,
      visibility: visibility.value,
    },
  });
  return ok(row);
}

async function checkObligorSide(
  db: Db,
  caseId: string,
  terms: RequirementTerms,
): Promise<ServiceResult<null>> {
  if (!terms.obligor_side_id) return ok(null);
  const side = await db
    .from("nora_case_sides")
    .select("id, kind")
    .eq("case_id", caseId)
    .eq("id", terms.obligor_side_id)
    .maybeSingle();
  if (side.error) return internalFailure(side.error);
  const row = side.data as { kind: CaseSideKind } | null;
  if (!row) return failure("validation", "terms.obligor_side_id is not a side of this case.");
  if (row.kind !== terms.obligor_kind) {
    return failure("validation", "terms.obligor_side_id must be a side of kind obligor_kind.");
  }
  return ok(null);
}

export async function recordCaseRequirement(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ requirement_id: string; entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "A requirement needs a basis, a category and terms.");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  if (!isOneOf(REQUIREMENT_BASES, body.basis)) {
    return failure("validation", `basis must be one of: ${REQUIREMENT_BASES.join(", ")}.`);
  }
  if (!isOneOf(REQUIREMENT_CATEGORIES, body.category)) {
    return failure("validation", `category must be one of: ${REQUIREMENT_CATEGORIES.join(", ")}.`);
  }
  const clause = optionalUuid(body.clause_id, "clause_id");
  if (!clause.ok) return failure("validation", clause.message);
  if ((body.basis === "order") !== Boolean(clause.value)) {
    return failure("validation", "A requirement has a clause_id exactly when its basis is order.");
  }
  const terms = termsOf(body.terms);
  if (!terms.ok) return failure("validation", terms.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const obligor = await checkObligorSide(db, input.caseId, terms.value);
  if (!obligor.ok) return obligor;

  const { data, error } = await db.rpc("nora_record_case_requirement", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_visibility: visibility.value,
    p_clause_id: clause.value,
    p_basis: body.basis,
    p_category: body.category,
    p_terms: termsBody(terms.value),
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", "That clause is not on this case."),
      state: CLOSED,
      invalid: "A shared requirement can only rest on a shared order.",
    });
  }
  const row = ((data ?? []) as Array<{ requirement_id: string; entry_id: string }>)[0];
  if (!row) return internalFailure(new Error("nora_record_case_requirement returned no row"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.requirement.recorded",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      requirement_id: row.requirement_id,
      entry_id: row.entry_id,
      visibility: visibility.value,
      kind: body.category,
    },
  });
  return ok(row);
}

export async function reviseCaseRequirementTerms(
  db: Db,
  input: {
    userId: string;
    userEmail?: string;
    caseId: string;
    requirementId: string;
    body: unknown;
  },
): Promise<ServiceResult<{ entry_id: string }>> {
  const body = input.body;
  const terms = termsOf(isRecord(body) ? body.terms : undefined);
  if (!terms.ok) return failure("validation", terms.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const requirementId = await visibleRequirement(db, input);
  if (!requirementId.ok) return requirementId;
  const obligor = await checkObligorSide(db, input.caseId, terms.value);
  if (!obligor.ok) return obligor;

  const { data, error } = await db.rpc("nora_revise_case_requirement_terms", {
    p_requirement_id: requirementId.data,
    p_user_id: input.userId,
    p_terms: termsBody(terms.value),
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure(
        "forbidden",
        "Only the side that wrote these terms can revise them. Dispute them instead.",
      ),
      state: "The requirement has been withdrawn.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.requirement.revised",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      requirement_id: requirementId.data,
      entry_id: data as string,
    },
  });
  return ok({ entry_id: data as string });
}

async function visibleRequirement(
  db: Db,
  input: { userId: string; caseId: string; requirementId: string },
): Promise<ServiceResult<string>> {
  if (!isUuid(input.requirementId)) return failure("not_found", REQUIREMENT_NOT_FOUND);
  const id = input.requirementId.toLowerCase();
  const rows = await rpcRows<RequirementRow>(db, "nora_case_requirements_for", input.caseId, input.userId);
  if (!rows.ok) return rows;
  if (!rows.data.some((row) => row.id === id)) return failure("not_found", REQUIREMENT_NOT_FOUND);
  return ok(id);
}

export async function addCaseStageClaim(
  db: Db,
  input: {
    userId: string;
    userEmail?: string;
    caseId: string;
    requirementId: string;
    body: unknown;
  },
): Promise<ServiceResult<{ claim_id: string; entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "A claim needs a stage and a claim.");
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  if (!isOneOf(CLAIM_STAGES, body.stage)) {
    return failure(
      "validation",
      `stage must be one of: ${CLAIM_STAGES.join(", ")}. The required stage is the terms themselves: confirm or dispute them.`,
    );
  }
  if (!isOneOf(CLAIM_VALUES, body.claim)) {
    return failure("validation", `claim must be one of: ${CLAIM_VALUES.join(", ")}.`);
  }
  const asOf = optionalDate(body.as_of, "as_of");
  if (!asOf.ok) return failure("validation", asOf.message);
  const detail = optionalText(body.detail, "detail", MAX_TEXT);
  if (!detail.ok) return failure("validation", detail.message);
  if (body.claim === "not_applicable" && !detail.value) {
    return failure("validation", "Say why the stage does not apply, in detail.");
  }
  const occurrence = optionalText(body.occurrence, "occurrence", 40);
  if (!occurrence.ok) return failure("validation", occurrence.message);
  const evidence = evidenceOf(body.evidence);
  if (!evidence.ok) return failure("validation", evidence.message);
  const supersedes = optionalUuid(body.supersedes_id, "supersedes_id");
  if (!supersedes.ok) return failure("validation", supersedes.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const requirementId = await visibleRequirement(db, input);
  if (!requirementId.ok) return requirementId;

  const claimBody: Record<string, unknown> = {
    text: detail.value ?? `${body.stage}: ${body.claim}`,
    evidence: evidence.value,
  };
  if (asOf.value) claimBody.as_of = asOf.value;
  if (detail.value) claimBody.detail = detail.value;

  const { data, error } = await db.rpc("nora_add_case_stage_claim", {
    p_requirement_id: requirementId.data,
    p_user_id: input.userId,
    p_visibility: visibility.value,
    p_stage: body.stage,
    p_claim: body.claim,
    p_occurrence: occurrence.value ?? "",
    p_body: claimBody,
    p_supersedes_id: supersedes.value,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", "A cited document is not on this case."),
      conflict: "That claim has already been corrected. Correct the newest one instead.",
      state: CLOSED,
      invalid:
        "That claim does not fit: a shared claim needs a shared requirement and shared documents, and a correction must be your side's claim on the same stage.",
    });
  }
  const row = ((data ?? []) as Array<{ claim_id: string; entry_id: string }>)[0];
  if (!row) return internalFailure(new Error("nora_add_case_stage_claim returned no row"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.stage.claimed",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      requirement_id: requirementId.data,
      entry_id: row.entry_id,
      supersedes_id: supersedes.value,
      visibility: visibility.value,
      stage: body.stage,
      claim: body.claim,
      count: evidence.value.length,
    },
  });
  return ok(row);
}
