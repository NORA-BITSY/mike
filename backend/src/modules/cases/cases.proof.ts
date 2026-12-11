// Phase D: the case timeline, the "supported" and "not yet proven" sections
// of the report, and safety flags (docs/nora-case-timeline-proof.md).
//
// Both are derived from the record on every read and nothing is stored, like
// the rest of the report. They say only what the record shows:
//
// - a statement is "supported" when it cites a page of a shared, live case
//   document and no other side's latest word on it is a dispute;
// - everything else is "not yet proven", with the plain reason why: no
//   document cited, no page given, the document is not shared or withdrawn,
//   the page is past the end of the document, or another side disputes it.
//
// Neither section says whether a statement is true, what it means in law, or
// what anyone should do next. Each carries a fixed sentence saying so.

import { scanSafety, type SafetyCategory, type SafetyFlag } from "../../lib/caseSafety";
import { failure, ok, type ServiceResult } from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import { standingOf, stancesOn, type DerivationContext, type Standing } from "./cases.board";
import { readCaseDocuments } from "./cases.documents";
import { evaluateCaseRecord } from "./cases.manifest";
import type { CaseBoard, EntryRow, Evidence } from "./cases.requirements";
import { DATE_RE, isRecord, requireMembership } from "./cases.shared";

export const PROOF_LIMITS = {
  supported:
    "Supported means a page of a shared case document is cited for the statement and no other side disputes it. It does not mean a court has found it true, or that the page proves more than it says.",
  not_yet_proven:
    "Not yet proven means no usable document page is cited yet, or another side disputes the statement. It does not mean the statement is false, or that a record does not exist: a record that has not been cited is described only as not located in the records reviewed.",
  timeline:
    "The timeline lists dated statements and filings in date order. A date is the one the statement or filing gives; NORA does not check it against the documents.",
} as const;

/** Kinds that record something about the record itself, not a statement about the case. */
const NOT_STATEMENTS = new Set([
  "report_signoff",
  "flag_resolution",
  "document_type",
  "requirement",
  "order_version",
]);

/** The body field that dates each kind; every kind falls back to occurred_on. */
const DATE_FIELD: Record<string, string> = {
  visit: "on",
  visitation_change: "effective_on",
  permanency_goal: "set_on",
  barrier: "raised_on",
  assistance: "offered_on",
  assistance_outcome: "on",
  communication: "sent_on",
  stage_claim: "as_of",
};

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** What this module needs of a case document. */
export type ProofDocument = {
  id: string;
  title: string;
  side_id: string;
  visibility: "shared" | "side";
  filed_on: string | null;
  withdrawn_at: string | null;
  page_count: number | null;
};

export type Citation = {
  case_document_id: string;
  /** Null when the document is not one the reader may see. */
  title: string | null;
  page: number | null;
  note: string | null;
  /** A page of a shared, live document, within its length. */
  usable: boolean;
};

export type TimelineEvent = {
  /** Stable: entry:<id>, document:<id>, order:<version id>:signed|effective. */
  key: string;
  on: string;
  source: "entry" | "document" | "order";
  kind: string;
  title: string;
  side_id: string;
  visibility: "shared" | "side";
  standing: Standing | null;
  /** The field the date came from, e.g. sent_on, filed_on, signed_on. */
  date_from: string;
  entry_id: string | null;
  case_document_id: string | null;
  order_id: string | null;
  citations: Citation[];
};

export type CaseTimeline = {
  events: TimelineEvent[];
  /** Live statements with no date, so the reader knows what is missing from the line. */
  undated: Array<{ entry_id: string; kind: string; title: string; side_id: string; visibility: "shared" | "side" }>;
  limit: string;
};

export type ProofReason =
  | "no_document_cited"
  | "no_page_cited"
  | "cited_document_not_available"
  | "page_beyond_document"
  | "disputed";

export type ProofLine = {
  entry_id: string;
  kind: string;
  text: string;
  side_id: string;
  on: string | null;
  standing: Standing;
  status: "supported" | "not_yet_proven";
  /** Empty for a supported line. */
  reasons: ProofReason[];
  disputed_by: string[];
  citations: Citation[];
  safety: SafetyFlag[];
};

export type ProofReport = {
  supported: ProofLine[];
  not_yet_proven: ProofLine[];
  /** Lines with at least one flag, by category. */
  safety_counts: Partial<Record<SafetyCategory, number>>;
  limits: { supported: string; not_yet_proven: string };
};

export const PROOF_REASON_TEXT: Record<ProofReason, string> = {
  no_document_cited: "No document is cited.",
  no_page_cited: "A document is cited without a page.",
  cited_document_not_available: "A cited document is not shared, or was withdrawn.",
  page_beyond_document: "A cited page is past the end of the document.",
  disputed: "Another side disputes this statement.",
};

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

type Input = {
  entries: EntryRow[];
  ctx: DerivationContext;
  board: Pick<CaseBoard, "orders">;
  documents: ProofDocument[];
  /** True for the sealed report: only shared statements and documents count. */
  sharedOnly: boolean;
};

const textOf = (entry: EntryRow): string => (typeof entry.body.text === "string" ? entry.body.text : "");

function isLive(ctx: DerivationContext, entry: EntryRow): boolean {
  return !entry.withdrawn_at && !ctx.superseded.has(entry.id);
}

function evidenceList(body: Record<string, unknown>): Evidence[] {
  const raw = body.evidence;
  if (!Array.isArray(raw)) return [];
  const out: Evidence[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.case_document_id !== "string") continue;
    const ev: Evidence = { case_document_id: item.case_document_id };
    if (typeof item.page === "number") ev.page = item.page;
    if (typeof item.note === "string") ev.note = item.note;
    out.push(ev);
  }
  return out;
}

type CitationCheck = Citation & { problem: ProofReason | null };

function checkCitation(ev: Evidence, docs: Map<string, ProofDocument>): CitationCheck {
  const doc = docs.get(ev.case_document_id);
  const page = ev.page ?? null;
  let problem: ProofReason | null = null;
  if (!doc || doc.visibility !== "shared" || doc.withdrawn_at) problem = "cited_document_not_available";
  else if (page === null) problem = "no_page_cited";
  else if (doc.page_count !== null && page > doc.page_count) problem = "page_beyond_document";
  return {
    case_document_id: ev.case_document_id,
    title: doc?.title ?? null,
    page,
    note: ev.note ?? null,
    usable: problem === null,
    problem,
  };
}

const publicCitation = ({ problem: _problem, ...c }: CitationCheck): Citation => c;

/** The date a statement gives for itself, and which field it came from. */
export function dateOf(entry: EntryRow): { on: string; from: string } | null {
  const field = DATE_FIELD[entry.kind];
  if (field && typeof entry.body[field] === "string" && DATE_RE.test(entry.body[field] as string)) {
    return { on: entry.body[field] as string, from: field };
  }
  if (entry.kind === "case_fact" && typeof entry.body.value === "string" && DATE_RE.test(entry.body.value)) {
    return { on: entry.body.value, from: "value" };
  }
  if (typeof entry.body.occurred_on === "string" && DATE_RE.test(entry.body.occurred_on)) {
    return { on: entry.body.occurred_on, from: "occurred_on" };
  }
  return null;
}

function visibleDocs(input: Input): Map<string, ProofDocument> {
  return new Map(
    input.documents
      .filter((d) => !input.sharedOnly || d.visibility === "shared")
      .map((d) => [d.id, d]),
  );
}

function statements(input: Input): EntryRow[] {
  return input.entries.filter(
    (e) =>
      !NOT_STATEMENTS.has(e.kind) &&
      isLive(input.ctx, e) &&
      (!input.sharedOnly || e.visibility === "shared"),
  );
}

const SOURCE_ORDER: Record<TimelineEvent["source"], number> = { document: 0, order: 1, entry: 2 };

export function buildTimeline(input: Input): CaseTimeline {
  const docs = visibleDocs(input);
  const events: TimelineEvent[] = [];
  const undated: CaseTimeline["undated"] = [];

  for (const doc of docs.values()) {
    if (doc.withdrawn_at || !doc.filed_on) continue;
    events.push({
      key: `document:${doc.id}`,
      on: doc.filed_on,
      source: "document",
      kind: "filing",
      title: doc.title,
      side_id: doc.side_id,
      visibility: doc.visibility,
      standing: null,
      date_from: "filed_on",
      entry_id: null,
      case_document_id: doc.id,
      order_id: null,
      citations: [],
    });
  }

  for (const order of input.board.orders) {
    for (const version of order.versions) {
      if (version.withdrawn_at || version.standing === "superseded") continue;
      if (input.sharedOnly && version.visibility !== "shared") continue;
      const cite = version.case_document_id
        ? [publicCitation(checkCitation({ case_document_id: version.case_document_id }, docs))]
        : [];
      for (const [field, verb] of [["signed_on", "signed"], ["effective_on", "effective"]] as const) {
        const on = version[field];
        if (!on) continue;
        if (field === "effective_on" && on === version.signed_on) continue;
        events.push({
          key: `order:${version.id}:${verb}`,
          on,
          source: "order",
          kind: `order_${verb}`,
          title: `${order.title} (version ${version.version_no}) ${verb}`,
          side_id: version.side_id,
          visibility: version.visibility,
          standing: version.standing,
          date_from: field,
          entry_id: version.entry_id,
          case_document_id: version.case_document_id,
          order_id: order.id,
          citations: cite,
        });
      }
    }
  }

  for (const entry of statements(input)) {
    const date = dateOf(entry);
    const title = textOf(entry);
    if (!date) {
      undated.push({ entry_id: entry.id, kind: entry.kind, title, side_id: entry.side_id, visibility: entry.visibility });
      continue;
    }
    events.push({
      key: `entry:${entry.id}`,
      on: date.on,
      source: "entry",
      kind: entry.kind,
      title,
      side_id: entry.side_id,
      visibility: entry.visibility,
      standing: standingOf(input.ctx, entry.id),
      date_from: date.from,
      entry_id: entry.id,
      case_document_id: null,
      order_id: null,
      citations: evidenceList(entry.body).map((ev) => publicCitation(checkCitation(ev, docs))),
    });
  }

  events.sort(
    (a, b) =>
      (a.on < b.on ? -1 : a.on > b.on ? 1 : 0) ||
      SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  undated.sort((a, b) => (a.entry_id < b.entry_id ? -1 : 1));
  return { events, undated, limit: PROOF_LIMITS.timeline };
}

export function buildProofReport(input: Input): ProofReport {
  const docs = visibleDocs(input);
  const supported: ProofLine[] = [];
  const notYet: ProofLine[] = [];
  const counts: Partial<Record<SafetyCategory, number>> = {};

  for (const entry of statements(input)) {
    const checks = evidenceList(entry.body).map((ev) => checkCitation(ev, docs));
    const usable = checks.some((c) => c.usable);
    const disputedBy = [...stancesOn(input.ctx, entry.id)]
      .filter(([, stance]) => stance === "dispute")
      .map(([sideId]) => sideId)
      .sort();

    const reasons: ProofReason[] = [];
    if (!usable) {
      if (checks.length === 0) reasons.push("no_document_cited");
      for (const c of checks) if (c.problem && !reasons.includes(c.problem)) reasons.push(c.problem);
    }
    if (disputedBy.length > 0) reasons.push("disputed");

    const text = textOf(entry);
    const safety = scanSafety(text, { cited: usable }).flags;
    for (const flag of safety) counts[flag.category] = (counts[flag.category] ?? 0) + 1;

    const line: ProofLine = {
      entry_id: entry.id,
      kind: entry.kind,
      text,
      side_id: entry.side_id,
      on: dateOf(entry)?.on ?? null,
      standing: standingOf(input.ctx, entry.id),
      status: reasons.length === 0 ? "supported" : "not_yet_proven",
      reasons,
      disputed_by: disputedBy,
      // Usable pages first, so the first citation of a supported line is a page.
      citations: [...checks].sort((a, b) => Number(b.usable) - Number(a.usable)).map(publicCitation),
      safety,
    };
    (line.status === "supported" ? supported : notYet).push(line);
  }

  const byDate = (a: ProofLine, b: ProofLine) =>
    (a.on === b.on ? 0 : a.on === null ? 1 : b.on === null ? -1 : a.on < b.on ? -1 : 1) ||
    (a.entry_id < b.entry_id ? -1 : a.entry_id > b.entry_id ? 1 : 0);
  return {
    supported: supported.sort(byDate),
    not_yet_proven: notYet.sort(byDate),
    safety_counts: counts,
    limits: { supported: PROOF_LIMITS.supported, not_yet_proven: PROOF_LIMITS.not_yet_proven },
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export const toProofDocument = (d: ProofDocument): ProofDocument => ({
  id: d.id,
  title: d.title,
  side_id: d.side_id,
  visibility: d.visibility,
  filed_on: d.filed_on,
  withdrawn_at: d.withdrawn_at,
  page_count: d.page_count,
});

/**
 * The reader's timeline: shared statements and filings plus the reader's own
 * side's drafts, each marked with its visibility. The sealed report carries
 * the shared-only timeline instead.
 */
export async function getCaseTimeline(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<{ case: { id: string; title: string }; timeline: CaseTimeline }>> {
  const evaluation = await evaluateCaseRecord(db, input);
  if (!evaluation.ok) return evaluation;
  const docs = await readCaseDocuments(db, input.caseId, input.userId);
  if (!docs.ok) return docs;
  const { board, entries, ctx } = evaluation.data;
  return ok({
    case: { id: board.case.case_id, title: board.case.title },
    timeline: buildTimeline({ entries, ctx, board, documents: docs.data.map(toProofDocument), sharedOnly: false }),
  });
}

export const SAFETY_CHECK_MAX = 20_000;

/** Flags for a draft before it is sent or filed. Nothing is stored or logged. */
export async function checkCaseSafety(
  db: Db,
  input: { userId: string; caseId: string; body: unknown },
): Promise<ServiceResult<ReturnType<typeof scanSafety>>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const body = input.body;
  if (!isRecord(body) || typeof body.text !== "string") return failure("validation", "text is required.");
  if (body.text.length > SAFETY_CHECK_MAX) {
    return failure("validation", `text is at most ${SAFETY_CHECK_MAX.toLocaleString("en-US")} characters.`);
  }
  return ok(scanSafety(body.text, { cited: body.cited === true }));
}
