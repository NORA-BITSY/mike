// Reports, exports, scores and sign-offs for phase 6
// (docs/phase6-reports-scoring.md).
//
// The report is the shared record of a case as of a date, reduced to what a
// hearing reads: orders, requirements and how far each has got, the
// manifest, clocks and flags, the tracks, and the scores. It is built only
// from shared statements, so every side that opens it as of the same date
// sees the same report with the same digest. A side signs a report by
// writing a `report_signoff` entry naming that digest: a statement like any
// other, shared, withdrawn but never deleted. Nothing about a report is
// stored; it is recomputed from the record on every read.
//
// The export is the same report plus the shared entries, responses and
// document hashes it rests on, sealed like a project export
// (docs/tamper-evident-exports.md).

import type { Flag } from "../../lib/jurisdictionPacks";
import { canonicalize, sealManifest, type ManifestDigest, type ManifestSignature } from "../../lib/manifestSigning";
import { csvCell } from "../../lib/auditExport";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import { auditCaseAction } from "./cases.audit";
import type { StageState } from "./cases.board";
import { readCaseDocuments, type CaseDocumentRow } from "./cases.documents";
import { evaluateCaseRecord, flagsWithResolutions, type CaseEvaluation } from "./cases.manifest";
import { buildProofReport, buildTimeline, PROOF_REASON_TEXT, toProofDocument, type CaseTimeline, type ProofDocument, type ProofReport } from "./cases.proof";
import type { CaseBoard } from "./cases.requirements";
import { scoreCase, type CaseScoring } from "./cases.scoring";
import { CASE_NOT_FOUND, isRecord, mapRefusal, trimmed, type CaseSideKind } from "./cases.shared";

// v2 (phase D) adds the timeline and the supported / not yet proven
// sections, so a v1 sign-off names a digest no v2 report has.
export const REPORT_FORMAT = "nora-case-report-v2";
export const EXPORT_FORMAT = "nora-case-record-export-v1";
const DIGEST_RE = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type ReportRequirement = {
  id: string;
  action: string;
  obligor_kind: CaseSideKind;
  basis: string;
  category: string;
  status: string;
  standing: string;
  reached: string | null;
  gaps: string[];
  stages: Record<string, StageState>;
};

export type ReportFlag = Pick<Flag, "key" | "type" | "severity" | "ruleId" | "owner" | "title" | "clearedBy" | "state"> & {
  target: Flag["target"];
  resolution_reason: string | null;
};

/** The sealed body. Everything here derives from shared statements only. */
export type CaseReportBody = {
  format: typeof REPORT_FORMAT;
  as_of: string;
  case: { id: string; title: string; case_number: string | null; jurisdiction: string; status: string };
  pack: { id: string; version: string; status: string } | null;
  sides: Array<{ id: string; label: string; kind: CaseSideKind }>;
  orders: Array<{ id: string; title: string; order_kind: string; versions: number; operative_version_id: string | null }>;
  requirements: ReportRequirement[];
  documents: Array<{ document_type_id: string; instance_key: string | null; title: string; level: string; present: boolean; confirmed: boolean }>;
  clocks: Array<{ clock_id: string; instance_key: string | null; title: string; due_on: string; days_remaining: number; satisfied: boolean }>;
  flags: ReportFlag[];
  tracks: {
    visitation: {
      status: string;
      totals: Record<string, number>;
      suspensions: Array<{ id: string; started_on: string; ended_on: string | null; days: number; authority: string; order_id: string | null }>;
    };
    permanency: {
      current_goal: string | null;
      concurrent_goal: string | null;
      goals_recorded: number;
      conflict: boolean;
      goal_changed_without_order: boolean;
      out_of_home: boolean | null;
      removed_on: string | null;
      months_in_care_last_22_months: number | null;
      fifteen_of_22_on: string | null;
    };
    barriers: Array<{ id: string; category: string; text: string; raised_on: string; status: string; substantiation: string; addressed: boolean }>;
    assistance: Array<{ id: string; category: string; text: string; offered_on: string; response: string | null; delivery: string | null; conflict: boolean }>;
    communications: { total: number; awaiting_reply: number; replied: number };
  };
  scoring: CaseScoring | null;
  /** Shared dated statements, filings and orders in date order (phase D). */
  timeline: CaseTimeline;
  /** Shared statements split by whether a shared document page supports them (phase D). */
  proof: ProofReport;
};

export type CaseReport = CaseReportBody & { digest: ManifestDigest; signature: ManifestSignature | null };

export type ReportSignoff = {
  entry_id: string;
  side_id: string;
  side_label: string;
  side_kind: CaseSideKind;
  as_of: string;
  report_digest: string;
  statement: string | null;
  signed_at: string;
  /** Names this very report (same date, same digest). */
  matches: boolean;
};

export type CaseReportView = {
  report: CaseReport;
  signoffs: ReportSignoff[];
  /** Sides that have signed this very report. */
  signed_side_ids: string[];
  reader: { side_id: string; side_kind: CaseSideKind; can_sign: boolean };
};

export type CaseScoresView = {
  case: { id: string; title: string };
  pack: CaseReportBody["pack"];
  as_of: string;
  scoring: CaseScoring | null;
};

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

export function scoringOf(evaluation: Pick<CaseEvaluation, "loaded" | "day" | "board" | "tracks" | "result">): CaseScoring | null {
  const def = evaluation.loaded?.pack.scoring;
  if (!def) return null;
  return scoreCase({
    definition: def,
    asOf: evaluation.day,
    board: evaluation.board,
    tracks: evaluation.tracks,
    documents: evaluation.result?.documents ?? null,
    pendingAfterDays: evaluation.loaded?.pack.settings.pendingAfterDays ?? 14,
  });
}

function reportOrders(board: CaseBoard): CaseReportBody["orders"] {
  const out: CaseReportBody["orders"] = [];
  for (const order of board.orders) {
    const shared = order.versions.filter((v) => v.visibility === "shared" && !v.withdrawn_at);
    if (shared.length === 0) continue;
    const operative = shared.some((v) => v.id === order.operative_version_id) ? order.operative_version_id : null;
    out.push({ id: order.id, title: order.title, order_kind: order.order_kind, versions: shared.length, operative_version_id: operative });
  }
  return out;
}

export function buildReportBody(evaluation: CaseEvaluation, documents: ProofDocument[] = []): CaseReportBody {
  const { board, day, loaded, tracks, result } = evaluation;
  const proofInput = { entries: evaluation.entries, ctx: evaluation.ctx, board, documents, sharedOnly: true };
  const seat = board.case;
  const flags = flagsWithResolutions(evaluation).map((f) => ({
    key: f.key,
    type: f.type,
    severity: f.severity,
    ruleId: f.ruleId,
    owner: f.owner,
    title: f.title,
    clearedBy: f.clearedBy,
    state: f.state,
    target: f.target,
    resolution_reason: f.resolutionReason ?? null,
  }));
  const current = tracks.permanency.current;
  return {
    format: REPORT_FORMAT,
    as_of: day,
    case: { id: seat.case_id, title: seat.title, case_number: seat.case_number, jurisdiction: seat.jurisdiction, status: seat.status },
    pack: loaded ? { id: loaded.pack.id, version: loaded.pack.version, status: loaded.pack.status } : null,
    sides: board.sides.map((s) => ({ id: s.id, label: s.label, kind: s.kind })),
    orders: reportOrders(board),
    requirements: board.requirements
      .filter((r) => r.terms.visibility === "shared" && r.status !== "withdrawn")
      .map((r) => ({
        id: r.id,
        action: r.terms.body.action,
        obligor_kind: r.terms.body.obligor_kind,
        basis: r.basis,
        category: r.category,
        status: r.status,
        standing: r.terms.standing,
        reached: r.reached,
        gaps: r.gaps,
        stages: Object.fromEntries(r.stages.map((cell) => [cell.stage, cell.state])),
      })),
    documents: (result?.documents ?? []).map((d) => ({
      document_type_id: d.documentTypeId,
      instance_key: d.instanceKey,
      title: d.title,
      level: d.level,
      present: d.present,
      confirmed: d.confirmed,
    })),
    clocks: (result?.clocks ?? []).map((c) => ({
      clock_id: c.clockId,
      instance_key: c.instanceKey,
      title: c.title,
      due_on: c.dueOn,
      days_remaining: c.daysRemaining,
      satisfied: c.satisfied,
    })),
    flags,
    tracks: {
      visitation: {
        status: tracks.visitation.status,
        totals: { ...tracks.visitation.totals },
        suspensions: tracks.visitation.suspensions.map((s) => ({
          id: s.id,
          started_on: s.started_on,
          ended_on: s.ended_on,
          days: s.days,
          authority: s.authority,
          order_id: s.order_id,
        })),
      },
      permanency: {
        current_goal: current?.goal ?? null,
        concurrent_goal: current?.concurrent_goal ?? null,
        goals_recorded: tracks.permanency.history.length,
        conflict: tracks.permanency.conflict,
        goal_changed_without_order: tracks.permanency.goal_changed_without_order,
        out_of_home: tracks.permanency.out_of_home,
        removed_on: tracks.permanency.removed_on,
        months_in_care_last_22_months: tracks.permanency.months_in_care_last_22_months,
        fifteen_of_22_on: tracks.permanency.fifteen_of_22_on,
      },
      barriers: tracks.barriers.map((b) => ({
        id: b.root_id,
        category: b.category,
        text: b.text,
        raised_on: b.raised_on,
        status: b.status,
        substantiation: b.substantiation,
        addressed: b.addressed,
      })),
      assistance: tracks.assistance.map((a) => ({
        id: a.root_id,
        category: a.category,
        text: a.text,
        offered_on: a.offered_on,
        response: a.response,
        delivery: a.delivery,
        conflict: a.conflict,
      })),
      communications: {
        total: tracks.communications.length,
        awaiting_reply: tracks.communications.filter((c) => c.reply_requested && !c.replied_on).length,
        replied: tracks.communications.filter((c) => c.replied_on).length,
      },
    },
    scoring: scoringOf(evaluation),
    timeline: buildTimeline(proofInput),
    proof: buildProofReport(proofInput),
  };
}

/** Live shared sign-offs, newest first, marked against the given report. */
export function signoffsOf(evaluation: CaseEvaluation, report: { as_of: string; digest: ManifestDigest }): ReportSignoff[] {
  const sides = new Map(evaluation.board.sides.map((s) => [s.id, s]));
  const out: ReportSignoff[] = [];
  for (const entry of evaluation.entries) {
    if (entry.kind !== "report_signoff" || entry.visibility !== "shared" || entry.withdrawn_at) continue;
    if (evaluation.ctx.superseded.has(entry.id)) continue;
    const side = sides.get(entry.side_id);
    if (!side) continue;
    const asOf = typeof entry.body.as_of === "string" ? entry.body.as_of : "";
    const digest = typeof entry.body.report_digest === "string" ? entry.body.report_digest : "";
    out.push({
      entry_id: entry.id,
      side_id: side.id,
      side_label: side.label,
      side_kind: side.kind,
      as_of: asOf,
      report_digest: digest,
      statement: typeof entry.body.statement === "string" ? entry.body.statement : null,
      signed_at: entry.created_at,
      matches: asOf === report.as_of && digest === report.digest.value,
    });
  }
  return out.sort((a, b) => (a.signed_at < b.signed_at ? 1 : a.signed_at > b.signed_at ? -1 : 0));
}

const percent = (value: number | null): string => (value === null ? "" : `${Math.round(value * 100)}%`);

/** One sheet: requirements, documents, flags and score items, one row each. */
export function reportCsv(report: CaseReport): string {
  const header = ["section", "id", "title", "who", "status", "detail"];
  const rows: unknown[][] = [header];
  for (const r of report.requirements) {
    rows.push(["requirement", r.id, r.action, r.obligor_kind, r.reached ?? "nothing reached", `${r.basis}; ${r.category}; ${r.status}; gaps: ${r.gaps.join(" ") || "none"}`]);
  }
  for (const d of report.documents) {
    rows.push(["document", d.instance_key ? `${d.document_type_id}:${d.instance_key}` : d.document_type_id, d.title, d.level, d.present ? "present" : "absent", d.confirmed ? "type confirmed" : ""]);
  }
  for (const f of report.flags) {
    rows.push(["flag", f.key, f.title, f.owner, f.state, `${f.type}; ${f.severity}; ${f.ruleId}`]);
  }
  for (const item of report.scoring?.items ?? []) {
    rows.push(["score", item.id, item.title, item.subject, percent(item.score), `${item.met} of ${item.counted}; disputed ${item.disputed}; pending ${item.pending}`]);
  }
  for (const line of report.proof.supported) {
    const pages = line.citations.filter((c) => c.usable).map((c) => `${c.title ?? c.case_document_id} p. ${c.page}`);
    rows.push(["supported", line.entry_id, line.text, line.side_id, line.on ?? "undated", pages.join("; ")]);
  }
  for (const line of report.proof.not_yet_proven) {
    rows.push(["not yet proven", line.entry_id, line.text, line.side_id, line.on ?? "undated", line.reasons.map((r) => PROOF_REASON_TEXT[r]).join(" ")]);
  }
  for (const event of report.timeline.events) {
    rows.push(["timeline", event.key, event.title, event.side_id, event.on, `${event.kind}; ${event.date_from}`]);
  }
  rows.push(["digest", report.digest.algorithm, report.digest.value, "", report.as_of, report.format]);
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export async function getCaseScores(
  db: Db,
  input: { userId: string; caseId: string; asOf?: unknown },
): Promise<ServiceResult<CaseScoresView>> {
  const evaluation = await evaluateCaseRecord(db, input);
  if (!evaluation.ok) return evaluation;
  const { board, loaded, day } = evaluation.data;
  return ok({
    case: { id: board.case.case_id, title: board.case.title },
    pack: loaded ? { id: loaded.pack.id, version: loaded.pack.version, status: loaded.pack.status } : null,
    as_of: day,
    scoring: scoringOf(evaluation.data),
  });
}

async function sealedReport(
  db: Db,
  input: { userId: string; caseId: string; asOf?: unknown },
): Promise<ServiceResult<{ evaluation: CaseEvaluation; report: CaseReport; documents: CaseDocumentRow[] }>> {
  const evaluation = await evaluateCaseRecord(db, input);
  if (!evaluation.ok) return evaluation;
  const docs = await readCaseDocuments(db, input.caseId, input.userId);
  if (!docs.ok) return docs;
  const shared = docs.data.filter((d) => d.visibility === "shared").map(toProofDocument);
  return ok({ evaluation: evaluation.data, report: sealManifest(buildReportBody(evaluation.data, shared)), documents: docs.data });
}

export async function getCaseReport(
  db: Db,
  input: { userId: string; caseId: string; asOf?: unknown },
): Promise<ServiceResult<CaseReportView>> {
  const sealed = await sealedReport(db, input);
  if (!sealed.ok) return sealed;
  const { evaluation, report } = sealed.data;
  const signoffs = signoffsOf(evaluation, report);
  const seat = evaluation.board.case;
  return ok({
    report,
    signoffs,
    signed_side_ids: [...new Set(signoffs.filter((s) => s.matches).map((s) => s.side_id))],
    reader: { side_id: seat.side_id, side_kind: seat.side_kind, can_sign: seat.status === "active" },
  });
}

export async function signCaseReport(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "A sign-off names the report's date and digest.");
  const digest = typeof body.report_digest === "string" ? body.report_digest.toLowerCase() : "";
  if (!DIGEST_RE.test(digest)) return failure("validation", "report_digest must be the report's SHA-256 digest.");
  const statement = trimmed(body.statement);
  if (statement && statement.length > 2000) return failure("validation", "The statement is at most 2,000 characters.");
  if (typeof body.as_of !== "string" || body.as_of.length === 0) return failure("validation", "as_of is required.");

  const sealed = await sealedReport(db, { userId: input.userId, caseId: input.caseId, asOf: body.as_of });
  if (!sealed.ok) return sealed;
  const { evaluation, report } = sealed.data;
  if (report.digest.value !== digest) {
    return failure("conflict", "The record changed since this report was opened. Reload the report and sign the current one.");
  }
  const seat = evaluation.board.case;
  const { data, error } = await db.rpc("nora_add_case_entry", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_visibility: "shared",
    p_kind: "report_signoff",
    p_body: {
      text: `Signed the case report as of ${report.as_of}${statement ? `: ${statement}` : "."}`,
      as_of: report.as_of,
      report_digest: digest,
      format: REPORT_FORMAT,
      ...(statement ? { statement } : {}),
    },
    p_supersedes_id: null,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", CASE_NOT_FOUND),
      state: "The case is closed and takes no new entries.",
      invalid: "That sign-off does not fit: it names the report's date and digest and is shared.",
    });
  }
  if (typeof data !== "string") return internalFailure(new Error("nora_add_case_entry returned no id"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.report.signed",
    title: seat.title,
    detail: { case_id: input.caseId, side_id: seat.side_id, entry_id: data, kind: "report_signoff" },
  });
  return ok({ entry_id: data });
}

export type CaseRecordExport = {
  format: typeof EXPORT_FORMAT;
  report: CaseReport;
  signoffs: ReportSignoff[];
  entries: Array<{ id: string; kind: string; side_id: string; created_at: string; supersedes_id: string | null; withdrawn_at: string | null; body: Record<string, unknown> }>;
  responses: Array<{ id: string; entry_id: string; side_id: string; response: string; created_at: string; text: string | null }>;
  documents: Array<{ id: string; title: string; side_id: string; filed_on: string | null; content_sha256: string; withdrawn_at: string | null }>;
  digest: ManifestDigest;
  signature: ManifestSignature | null;
};

export async function exportCaseRecord(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; asOf?: unknown; format?: unknown },
): Promise<ServiceResult<{ filename: string; contentType: string; body: string }>> {
  const format = input.format === undefined || input.format === "" ? "json" : input.format;
  if (format !== "json" && format !== "csv") return failure("validation", "format must be json or csv.");
  const sealed = await sealedReport(db, input);
  if (!sealed.ok) return sealed;
  const { evaluation, report, documents } = sealed.data;
  const seat = evaluation.board.case;
  const stem = `case-${(seat.case_number ?? seat.case_id).replace(/[^A-Za-z0-9-]+/g, "-")}-${report.as_of}`;

  let out: { filename: string; contentType: string; body: string };
  if (format === "csv") {
    out = { filename: `${stem}.csv`, contentType: "text/csv; charset=utf-8", body: reportCsv(report) };
  } else {
    const shared = evaluation.entries.filter((e) => e.visibility === "shared");
    const sharedIds = new Set(shared.map((e) => e.id));
    const bundle = sealManifest({
      format: EXPORT_FORMAT,
      report,
      signoffs: signoffsOf(evaluation, report),
      entries: shared
        .map((e) => ({ id: e.id, kind: e.kind, side_id: e.side_id, created_at: e.created_at, supersedes_id: e.supersedes_id, withdrawn_at: e.withdrawn_at, body: e.body }))
        .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1)),
      responses: evaluation.responses
        .filter((r) => sharedIds.has(r.entry_id))
        .map((r) => ({ id: r.id, entry_id: r.entry_id, side_id: r.side_id, response: r.response, created_at: r.created_at, text: typeof r.body?.text === "string" ? r.body.text : null }))
        .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1)),
      documents: documents
        .filter((d) => d.visibility === "shared")
        .map((d) => ({ id: d.id, title: d.title, side_id: d.side_id, filed_on: d.filed_on, content_sha256: d.content_sha256, withdrawn_at: d.withdrawn_at }))
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
    });
    out = { filename: `${stem}.json`, contentType: "application/json; charset=utf-8", body: `${canonicalize(bundle)}\n` };
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.report.exported",
    title: seat.title,
    detail: { case_id: input.caseId, side_id: seat.side_id, kind: format },
  });
  return ok(out);
}
