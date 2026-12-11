// Audit trail for case actions (docs/cases.md, "Audit").
//
// Each successful change to a case writes one row to public.audit_events, in
// the acting user's own history. The rows carry identifiers and enumerated
// values only: never the text of an entry or a response, and never an
// invitee's address. A case is shared by opposing sides, and an audit row
// can be read by people who are not on the case (an organization's admins,
// an export), so anything a side wrote stays in the case record, where the
// database decides who reads it.
//
// Case rows carry no org_id or project_id: a case belongs to its sides, not
// to a workspace, so they never appear in an organization's feed.
//
// recordAudit never throws, so an audit failure cannot undo or fail the
// action it describes.

import { recordAudit } from "../../lib/audit";
import type { Db } from "../../lib/supabase";

export const CASE_AUDIT_ACTIONS = [
  "case.created",
  "case.invite.created",
  "case.invite.accepted",
  "case.invite.declined",
  "case.invite.cancelled",
  "case.member.removed",
  "case.member.left",
  "case.entry.added",
  "case.entry.withdrawn",
  "case.entry.responded",
  "case.document.filed",
  "case.document.withdrawn",
  "case.document.import_started",
  "case.order.recorded",
  "case.order.revised",
  "case.requirement.recorded",
  "case.requirement.revised",
  "case.stage.claimed",
  "case.fact.recorded",
  "case.document.typed",
  "case.record.event_recorded",
  "case.flag.resolved",
  "case.request.recorded",
  "case.request.received",
  "case.track.recorded",
  "case.docket.load_started",
  "case.docket.loaded",
  "case.proposal.adopted",
  "case.report.signed",
  "case.report.exported",
  "case.collection.exported",
  // The case assistant (docs/nora-case-assistant.md). A confirmed change is
  // also recorded by its own route under its own action.
  "case.assistant.turn",
  "case.assistant.action_proposed",
  "case.assistant.action_confirmed",
  "case.assistant.action_declined",
  "case.assistant.cleared",
  "case.party.added",
  "case.party.removed",
  "case.side.role_set",
] as const;
export type CaseAuditAction = (typeof CASE_AUDIT_ACTIONS)[number];

/** Identifiers and enumerated values only. See the note at the top. */
export type CaseAuditDetail = {
  case_id: string;
  side_id?: string | null;
  member_id?: string | null;
  invitation_id?: string | null;
  party_id?: string | null;
  entry_id?: string | null;
  supersedes_id?: string | null;
  response_id?: string | null;
  role?: string | null;
  side_kind?: string | null;
  case_type?: string | null;
  new_side?: boolean;
  visibility?: string | null;
  kind?: string | null;
  response?: string | null;
  case_document_id?: string | null;
  source?: string | null;
  count?: number | null;
  order_id?: string | null;
  version_id?: string | null;
  requirement_id?: string | null;
  stage?: string | null;
  claim?: string | null;
  /** A fact name from the case's jurisdiction pack. */
  fact?: string | null;
  /** A document type id from the case's jurisdiction pack. */
  document_type_id?: string | null;
  state?: string | null;
  /** The proposal a person adopted (phase 5). */
  proposal_entry_id?: string | null;
  /** How a docket load ended: an enumerated outcome, never page text. */
  outcome?: string | null;
  /** Counts from a docket load (pages, parts filed, proposals). */
  counts?: Record<string, number> | null;
};

export async function auditCaseAction(
  db: Db,
  event: {
    userId: string;
    userEmail?: string | null;
    action: CaseAuditAction;
    /** The case title, as the actor sees it. */
    title?: string | null;
    detail: CaseAuditDetail;
  },
): Promise<void> {
  const detail: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.detail)) {
    if (value !== undefined && value !== null) detail[key] = value;
  }
  await recordAudit(db, {
    userId: event.userId,
    userEmail: event.userEmail || null,
    action: event.action,
    title: event.title ?? null,
    surface: "case",
    detail,
  });
}
