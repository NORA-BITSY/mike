// Business logic + data access for the cases module (docs/cases.md).
//
// A case is shared by people who are opposed to each other. Each belongs to
// exactly one SIDE ("Father", "Department", "Court"), and the record is made
// of entries written under a side: shared with every side, or private to the
// one that wrote it.
//
// The rules that keep the sides apart live in the database, in
// backend/migrations/20261209_01_nora_cases.sql, and are proved there by
// src/__tests__/sql/nora-cases.isolation.sql. This file does three things
// around them and nothing else:
//
//   1. validates the caller's payload before any query;
//   2. passes every case route through ONE gate, `requireMembership`, so a
//      case the caller is not on is "not found" before anything is read;
//   3. reaches the record only through the nora_* functions, which take the
//      acting user and derive that user's side. No function here accepts a
//      side for a write to the record, and none reads nora_case_entries or
//      nora_case_entry_responses directly.
//
// Every function takes an explicit `db`, returns a `ServiceResult`, and never
// touches req/res. Each successful change also writes one audit row through
// cases.audit.ts, after the change and never in place of it.

import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import {
  failure,
  internalFailure,
  ok,
  type ServiceResult,
} from "../../lib/serviceResult";
import { auditCaseAction } from "./cases.audit";
import { CASE_TYPES, DEFAULT_CASE_TYPE, isCaseType } from "./cases.caseTypes";
import { optionalPartyRole, type PartyRole } from "./cases.parties";
import {
  CASE_NOT_FOUND,
  CASE_ROLES,
  CASE_SIDE_KINDS,
  DATE_RE,
  isOneOf,
  isRecord,
  mapRefusal,
  requireMembership,
  trimmed,
  type CaseMembership,
  type CaseRole,
  type CaseSideKind,
} from "./cases.shared";

export {
  CASE_DOCUMENT_CHECK_JOB,
  CASE_SEARCH_INDEX_JOB,
  queueCaseSearchIndex,
  CASE_DOCUMENT_VISIBILITIES,
  DROPBOX_IMPORT_JOB,
  fileCaseDocument,
  getCaseDocumentFile,
  handleCaseDropboxImport,
  listCaseDocuments,
  listCaseImports,
  startCaseDropboxImport,
  withdrawCaseDocument,
  type CaseDocument,
  type CaseImportStatus,
  type CaseNumberCheckView,
} from "./cases.documents";

export { handleCaseDocumentCheck } from "./cases.checks";
export {
  MAX_DRY_RUN_FILES,
  dryRunCaseDropboxImport,
  getCaseDuplicates,
  type CaseDuplicatesView,
  type DropboxDryRunView,
} from "./cases.ingest";
export {
  CASE_TYPES,
  CASE_TYPE_DEFINITIONS,
  DEFAULT_CASE_TYPE,
  type CaseType,
  type TrackGroup,
  PRACTICE_AREAS,
  practiceAreaOf,
  type PracticeArea,
} from "./cases.caseTypes";
export {
  CHILD_WELFARE_MODULE,
  PRACTICE_MODULES,
  practiceModulesFor,
  trackGroupsFor,
  type PracticeModule,
} from "./cases.practiceModules";
export {
  PARTY_ENTITIES,
  PARTY_ROLES,
  SUGGESTED_PARTY_ROLES,
  addCaseParty,
  listCaseParties,
  removeCaseParty,
  setCaseSideRole,
  type CaseParties,
  type CaseParty,
  type PartyEntity,
  type PartyRole,
} from "./cases.parties";
export {
  DEFAULT_VOCABULARY,
  areaVocabulary,
  getCaseVocabulary,
  vocabularyFor,
  type CaseVocabulary,
} from "./cases.vocabulary";

export {
  CASE_ENRICH_JOB,
  backfillCaseEnrichment,
  exportCaseCollection,
  getCaseEnrichment,
  handleCaseEnrich,
  queueCaseEnrichment,
  type CaseEnrichmentItem,
} from "./cases.enrichment";

export {
  backfillCaseSearch,
  handleCaseSearchIndex,
  searchCase,
  type CaseSearchCoverage,
  type CaseSearchResult,
  type CaseSearchView,
} from "./cases.search";

export {
  DOCKET_LOAD_JOB,
  adoptCaseProposal,
  analyzeCaseDocument,
  handleCaseDocketLoad,
  listCaseDocketLoads,
  listCaseProposals,
  startCaseDocketLoad,
  type CaseProposal,
  type DocketLoadStatus,
  type DocumentAnalysisView,
} from "./cases.docket";

export {
  RECORD_EVENTS,
  type DocumentRecordStatus,
  type Operative,
  type RecordEvent,
  type RecordStatus,
} from "./cases.recordStatus";

export {
  addCaseRecordEvent,
  getCaseRecordStatus,
  type CaseRecordStatus,
} from "./cases.records";

export {
  FLAG_RESOLUTION_STATES,
  classifyCaseDocument,
  evaluateCaseWithDraftPack,
  getCaseManifest,
  recordCaseFact,
  recordCaseRequest,
  resolveCaseFlag,
  type CaseManifest,
  type ManifestDocument,
} from "./cases.manifest";
export {
  INFERENCE_LIMIT,
  getCaseRequestGaps,
  recordCaseRequestReceipt,
  type RequestGap,
  type RequestGapReport,
} from "./cases.requestGaps";

export {
  TRACK_ROUTES,
  getCaseTracks,
  recordCaseTrackEntry,
  type CaseTracksView,
  type TrackRoute,
} from "./cases.tracking";

export {
  ASSISTANCE_CATEGORIES,
  ASSISTANCE_OUTCOMES,
  BARRIER_CATEGORIES,
  BARRIER_STATUSES,
  COMMUNICATION_CHANNELS,
  PERMANENCY_GOALS,
  PERMANENCY_SOURCES,
  TRACK_ENTRY_KINDS,
  VISITATION_AUTHORITIES,
  VISITATION_CHANGES,
  VISIT_CAUSES,
  VISIT_STATUSES,
  VISIT_SUPERVISION,
  type CaseTracks,
} from "./cases.tracks";

export {
  CLAIM_STAGES,
  CLAIM_VALUES,
  STAGES,
  type ClaimStage,
  type ClaimValue,
  type RequirementStatus,
  type Stage,
  type StageCell,
  type StageState,
  type Standing,
} from "./cases.board";

export {
  ORDER_KINDS,
  REQUIREMENT_BASES,
  REQUIREMENT_CATEGORIES,
  addCaseStageClaim,
  getCaseBoard,
  listCaseOrders,
  recordCaseOrder,
  recordCaseRequirement,
  reviseCaseOrder,
  reviseCaseRequirementTerms,
  type CaseBoard,
  type CaseOrder,
  type CaseOrderVersion,
  type CaseRequirement,
  type CaseStageClaim,
  type RequirementTerms,
} from "./cases.requirements";

export {
  exportCaseRecord,
  getCaseReport,
  getCaseScores,
  signCaseReport,
  type CaseReport,
  type CaseReportView,
  type CaseScoresView,
  type ReportSignoff,
} from "./cases.report";

export {
  CASE_ROLES,
  CASE_SIDE_KINDS,
  requireMembership,
  type CaseMembership,
  type CaseRole,
  type CaseSideKind,
} from "./cases.shared";

// The case assistant (modules/case-assistant) reads through these, under the
// caller's own seat, and records its turns in the case audit trail.
export { checkCaseSafety, getCaseTimeline } from "./cases.proof";
export { auditCaseAction, type CaseAuditDetail } from "./cases.audit";


/**
 * Which roles may sit on which kind of side. Mirrors
 * public.nora_case_role_fits_side, which is the rule that binds; this copy
 * exists so a bad combination is a 400 with a sentence instead of a
 * constraint violation. cases.service.test.ts keeps the two in step.
 */
export const ROLES_FOR_SIDE: Record<CaseSideKind, readonly CaseRole[]> = {
  parent: ["party", "counsel", "advocate"],
  child: ["party", "counsel", "advocate"],
  agency: ["staff", "supervisor", "counsel"],
  court: ["judicial_officer", "clerk"],
};

export const CASE_ENTRY_VISIBILITIES = ["shared", "side"] as const;
export type CaseEntryVisibility = (typeof CASE_ENTRY_VISIBILITIES)[number];

export const CASE_ENTRY_KINDS = [
  "note",
  "statement",
  "event",
  "requirement",
  "barrier",
  "assistance",
  "finding",
] as const;
export type CaseEntryKind = (typeof CASE_ENTRY_KINDS)[number];

export const CASE_RESPONSES = ["confirm", "dispute", "comment"] as const;
export type CaseResponseKind = (typeof CASE_RESPONSES)[number];

export const MAX_ENTRY_TEXT = 10_000;


export type CaseSide = {
  id: string;
  kind: CaseSideKind;
  label: string;
  /** What the side is in the proceeding (docs/nora-case-parties.md); null if never set. */
  party_role: PartyRole | null;
  created_at: string;
};

export type CaseMember = {
  id: string;
  side_id: string;
  user_id: string;
  role: CaseRole;
  is_admin: boolean;
  created_at: string;
};

export type CaseInvitation = {
  id: string;
  case_id: string;
  side_id: string;
  email: string;
  role: CaseRole;
  is_admin: boolean;
  invited_by: string | null;
  status: "pending" | "accepted" | "declined" | "cancelled";
  expires_at: string;
  created_at: string;
};

export type CaseEntryBody = { text: string; occurred_on?: string };

export type CaseEntryResponse = {
  id: string;
  entry_id: string;
  case_id: string;
  side_id: string;
  author_user_id: string | null;
  response: CaseResponseKind;
  body: { text?: string };
  created_at: string;
};

export type CaseEntry = {
  id: string;
  case_id: string;
  side_id: string;
  author_user_id: string | null;
  visibility: CaseEntryVisibility;
  kind: CaseEntryKind;
  body: CaseEntryBody;
  supersedes_id: string | null;
  withdrawn_at: string | null;
  withdrawn_by: string | null;
  created_at: string;
};

export type CaseEntryWithResponses = CaseEntry & {
  responses: CaseEntryResponse[];
};

export type CaseDetail = {
  case: CaseMembership;
  sides: CaseSide[];
  members: CaseMember[];
  /** Pending invitations to the caller's side, and those the caller sent. */
  invitations: CaseInvitation[];
};

export type MyCaseInvitation = {
  id: string;
  case_id: string;
  case_title: string;
  side_label: string;
  side_kind: CaseSideKind;
  role: CaseRole;
  expires_at: string;
};

const INVITATION_NOT_FOUND = "Invitation not found";
const ENTRY_NOT_FOUND = "Entry not found";

const JURISDICTION_RE = /^[a-z]{2}(-[a-z0-9]{2,12}){0,2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


export async function listCases(
  db: Db,
  input: { userId: string },
): Promise<ServiceResult<CaseMembership[]>> {
  const { data, error } = await db.rpc("nora_case_memberships", {
    p_user_id: input.userId,
    p_case_id: null,
  });
  if (error) return internalFailure(error);
  return ok((data ?? []) as CaseMembership[]);
}

export async function createCase(
  db: Db,
  input: { userId: string; userEmail?: string; body: unknown },
): Promise<ServiceResult<CaseMembership>> {
  if (!isRecord(input.body)) {
    return failure("validation", "A case needs a title, a side and a role.");
  }
  const title = trimmed(input.body.title);
  if (!title || title.length > 200) {
    return failure("validation", "title must be 1 to 200 characters.");
  }
  const jurisdiction = trimmed(input.body.jurisdiction) || "us-federal";
  if (!JURISDICTION_RE.test(jurisdiction)) {
    return failure("validation", "jurisdiction must look like us-wi or us-wi-dane.");
  }
  const caseNumberRaw = input.body.case_number;
  const caseNumber =
    caseNumberRaw === undefined || caseNumberRaw === null
      ? null
      : trimmed(caseNumberRaw);
  if (caseNumber !== null && (caseNumber.length < 1 || caseNumber.length > 80)) {
    return failure("validation", "case_number must be 1 to 80 characters.");
  }
  const caseTypeRaw = input.body.case_type;
  const caseType =
    caseTypeRaw === undefined || caseTypeRaw === null || caseTypeRaw === "" ? DEFAULT_CASE_TYPE : caseTypeRaw;
  if (!isCaseType(caseType)) {
    return failure("validation", `case_type must be one of: ${CASE_TYPES.join(", ")}.`);
  }
  const side = validateSideAndRole(input.body.side_kind, input.body.side_label, input.body.role);
  if (!side.ok) return side;
  const partyRole = optionalPartyRole(input.body.party_role);
  if (!partyRole.ok) return partyRole;

  const created = await db.rpc("nora_create_case", {
    p_user_id: input.userId,
    p_title: title,
    p_jurisdiction: jurisdiction,
    p_case_number: caseNumber,
    p_side_kind: side.data.kind,
    p_side_label: side.data.label,
    p_role: side.data.role,
    p_case_type: caseType,
  });
  if (created.error) {
    return mapRefusal(created.error, {
      denied: failure("forbidden", "You cannot create this case."),
      invalid: "That role cannot sit on that kind of side.",
    });
  }
  const seat = await requireMembership(db, input.userId, created.data as string);
  if (seat.ok && partyRole.data !== null) {
    // The creator is the side's only member, so the database accepts the
    // role. Should this fail, the case still exists and its side reads by
    // its kind until the role is set, so the failure is reported, not hidden.
    const roleSet = await db.rpc("nora_set_case_side_role", {
      p_user_id: input.userId,
      p_case_id: seat.data.case_id,
      p_side_id: seat.data.side_id,
      p_party_role: partyRole.data,
    });
    if (roleSet.error) return internalFailure(roleSet.error);
  }
  if (seat.ok) {
    await auditCaseAction(db, {
      userId: input.userId,
      userEmail: input.userEmail,
      action: "case.created",
      title: seat.data.title,
      detail: {
        case_id: seat.data.case_id,
        side_id: seat.data.side_id,
        side_kind: seat.data.side_kind,
        role: seat.data.role,
        case_type: caseType,
      },
    });
  }
  return seat;
}

function validateSideAndRole(
  kind: unknown,
  label: unknown,
  role: unknown,
): ServiceResult<{ kind: CaseSideKind; label: string; role: CaseRole }> {
  if (!isOneOf(CASE_SIDE_KINDS, kind)) {
    return failure("validation", `side_kind must be one of: ${CASE_SIDE_KINDS.join(", ")}.`);
  }
  const sideLabel = trimmed(label);
  if (!sideLabel || sideLabel.length > 80) {
    return failure("validation", "side_label must be 1 to 80 characters.");
  }
  if (!isOneOf(CASE_ROLES, role)) {
    return failure("validation", `role must be one of: ${CASE_ROLES.join(", ")}.`);
  }
  if (!ROLES_FOR_SIDE[kind].includes(role)) {
    return failure(
      "validation",
      `On a ${kind} side, role must be one of: ${ROLES_FOR_SIDE[kind].join(", ")}.`,
    );
  }
  return ok({ kind, label: sideLabel, role });
}

export async function getCase(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<CaseDetail>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  const sides = await db
    .from("nora_case_sides")
    .select("id, kind, label, party_role, created_at")
    .eq("case_id", input.caseId)
    .order("created_at", { ascending: true });
  if (sides.error) return internalFailure(sides.error);

  const members = await db
    .from("nora_case_members")
    .select("id, side_id, user_id, role, is_admin, created_at")
    .eq("case_id", input.caseId)
    .is("removed_at", null)
    .order("created_at", { ascending: true });
  if (members.error) return internalFailure(members.error);

  const invitations = await db
    .from("nora_case_invitations")
    .select(
      "id, case_id, side_id, email, role, is_admin, invited_by, status, expires_at, created_at",
    )
    .eq("case_id", input.caseId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: true });
  if (invitations.error) return internalFailure(invitations.error);

  // Who another side has invited, and at what address, is that side's
  // business until the person accepts and appears as a member.
  const visibleInvitations = ((invitations.data ?? []) as CaseInvitation[]).filter(
    (invitation) =>
      invitation.side_id === seat.data.side_id ||
      invitation.invited_by === input.userId,
  );

  return ok({
    case: seat.data,
    sides: (sides.data ?? []) as CaseSide[],
    members: (members.data ?? []) as CaseMember[],
    invitations: visibleInvitations,
  });
}

/**
 * Invite someone to the caller's own side (`side_id` omitted or the caller's
 * side), to a side nobody is on yet (`side_id`), or to a new side
 * (`new_side: { kind, label }`). The first person onto a side is its admin.
 */
export async function inviteToCase(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ id: string }>> {
  if (!isRecord(input.body)) {
    return failure("validation", "An invitation needs an email and a role.");
  }
  const email = trimmed(input.body.email)?.toLowerCase() ?? "";
  if (!EMAIL_RE.test(email) || email.length > 320) {
    return failure("validation", "email must be a valid address.");
  }
  if (!isOneOf(CASE_ROLES, input.body.role)) {
    return failure("validation", `role must be one of: ${CASE_ROLES.join(", ")}.`);
  }
  const isAdmin = input.body.is_admin === true;
  const newSide = input.body.new_side;
  const sideIdRaw = input.body.side_id;
  if (newSide !== undefined && sideIdRaw !== undefined) {
    return failure("validation", "Give side_id or new_side, not both.");
  }

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  let sideId: string | null = seat.data.side_id;
  let newKind: CaseSideKind | null = null;
  let newLabel: string | null = null;
  if (newSide !== undefined) {
    if (!isRecord(newSide)) {
      return failure("validation", "new_side needs a kind and a label.");
    }
    const side = validateSideAndRole(newSide.kind, newSide.label, input.body.role);
    if (!side.ok) return side;
    sideId = null;
    newKind = side.data.kind;
    newLabel = side.data.label;
  } else if (sideIdRaw !== undefined) {
    if (typeof sideIdRaw !== "string" || !isUuid(sideIdRaw)) {
      return failure("validation", "side_id is not a side of this case.");
    }
    sideId = sideIdRaw;
  }

  const { data, error } = await db.rpc("nora_invite_to_case", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_email: email,
    p_role: input.body.role,
    p_is_admin: isAdmin,
    p_side_id: sideId,
    p_new_side_kind: newKind,
    p_new_side_label: newLabel,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure(
        "forbidden",
        "Only an admin of a side can invite, and only to their own side, an empty side or a new side.",
      ),
      conflict:
        "That address already has an open invitation to this case, or a side with that name already exists.",
      invalid: "That role cannot sit on that side, or the side is not part of this case.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.invite.created",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      invitation_id: data as string,
      side_id: sideId,
      side_kind: newKind,
      new_side: newKind !== null,
      role: input.body.role,
    },
  });
  return ok({ id: data as string });
}

/**
 * Open invitations addressed to the caller. `userEmail` is the CONFIRMED
 * address (requireAuth leaves it empty otherwise), so an unconfirmed account
 * sees, and can accept, nothing.
 */
export async function listMyCaseInvitations(
  db: Db,
  input: { userEmail: string | undefined },
): Promise<ServiceResult<MyCaseInvitation[]>> {
  const email = (input.userEmail ?? "").toLowerCase();
  if (!email) return ok([]);

  const invitations = await db
    .from("nora_case_invitations")
    .select("id, case_id, side_id, role, expires_at")
    .eq("email", email)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: true });
  if (invitations.error) return internalFailure(invitations.error);
  const rows = (invitations.data ?? []) as Array<{
    id: string;
    case_id: string;
    side_id: string;
    role: CaseRole;
    expires_at: string;
  }>;
  if (rows.length === 0) return ok([]);

  const cases = await db
    .from("nora_cases")
    .select("id, title")
    .in("id", [...new Set(rows.map((row) => row.case_id))]);
  if (cases.error) return internalFailure(cases.error);
  const sides = await db
    .from("nora_case_sides")
    .select("id, kind, label")
    .in("id", [...new Set(rows.map((row) => row.side_id))]);
  if (sides.error) return internalFailure(sides.error);

  const titleOf = new Map(
    ((cases.data ?? []) as Array<{ id: string; title: string }>).map((row) => [
      row.id,
      row.title,
    ]),
  );
  const sideOf = new Map(
    ((sides.data ?? []) as Array<{ id: string; kind: CaseSideKind; label: string }>).map(
      (row) => [row.id, row],
    ),
  );
  const result: MyCaseInvitation[] = [];
  for (const row of rows) {
    const side = sideOf.get(row.side_id);
    const title = titleOf.get(row.case_id);
    if (!side || title === undefined) continue;
    result.push({
      id: row.id,
      case_id: row.case_id,
      case_title: title,
      side_label: side.label,
      side_kind: side.kind,
      role: row.role,
      expires_at: row.expires_at,
    });
  }
  return ok(result);
}

export async function acceptCaseInvitation(
  db: Db,
  input: { userId: string; userEmail: string | undefined; invitationId: string },
): Promise<ServiceResult<CaseMembership>> {
  const email = (input.userEmail ?? "").toLowerCase();
  if (!email || !isUuid(input.invitationId)) {
    return failure("not_found", INVITATION_NOT_FOUND);
  }
  const { data, error } = await db.rpc("nora_accept_case_invitation", {
    p_invitation_id: input.invitationId,
    p_user_id: input.userId,
    p_email: email,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", INVITATION_NOT_FOUND),
      conflict:
        "This account is already on the case, or has been on another side of it. A person can only ever be on one side of a case.",
      state: "The invitation has expired or was already answered.",
    });
  }
  const seat = await requireMembership(db, input.userId, data as string);
  if (seat.ok) {
    await auditCaseAction(db, {
      userId: input.userId,
      userEmail: input.userEmail,
      action: "case.invite.accepted",
      title: seat.data.title,
      detail: {
        case_id: seat.data.case_id,
        invitation_id: input.invitationId,
        member_id: seat.data.member_id,
        side_id: seat.data.side_id,
        side_kind: seat.data.side_kind,
        role: seat.data.role,
      },
    });
  }
  return seat;
}

export async function declineCaseInvitation(
  db: Db,
  input: { userId: string; userEmail: string | undefined; invitationId: string },
): Promise<ServiceResult<{ id: string }>> {
  const email = (input.userEmail ?? "").toLowerCase();
  if (!email || !isUuid(input.invitationId)) {
    return failure("not_found", INVITATION_NOT_FOUND);
  }
  const { data, error } = await db
    .from("nora_case_invitations")
    .update({ status: "declined", declined_at: new Date().toISOString() })
    .eq("id", input.invitationId)
    .eq("email", email)
    .eq("status", "pending")
    .select("id, case_id, side_id, role");
  if (error) return internalFailure(error);
  const declined = ((data ?? []) as Array<{
    case_id: string;
    side_id: string;
    role: string;
  }>)[0];
  if (!declined) {
    return failure("not_found", INVITATION_NOT_FOUND);
  }
  // The decliner is not on the case, so the row carries no case title.
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: email,
    action: "case.invite.declined",
    detail: {
      case_id: declined.case_id,
      invitation_id: input.invitationId,
      side_id: declined.side_id,
      role: declined.role,
    },
  });
  return ok({ id: input.invitationId });
}

/** An admin cancels a pending invitation to their own side, or one they sent. */
export async function cancelCaseInvitation(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; invitationId: string },
): Promise<ServiceResult<{ id: string }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.invitationId)) {
    return failure("not_found", INVITATION_NOT_FOUND);
  }

  const found = await db
    .from("nora_case_invitations")
    .select("id, side_id, invited_by")
    .eq("id", input.invitationId)
    .eq("case_id", input.caseId)
    .eq("status", "pending")
    .maybeSingle();
  if (found.error) return internalFailure(found.error);
  const invitation = found.data as
    | { id: string; side_id: string; invited_by: string | null }
    | null;
  const mine =
    invitation !== null &&
    (invitation.side_id === seat.data.side_id ||
      invitation.invited_by === input.userId);
  // Another side's invitation is not something this caller can see exists.
  if (!mine) return failure("not_found", INVITATION_NOT_FOUND);
  if (!seat.data.is_admin) {
    return failure("forbidden", "Only an admin of a side can cancel its invitations.");
  }

  const { data, error } = await db
    .from("nora_case_invitations")
    .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
    .eq("id", input.invitationId)
    .eq("case_id", input.caseId)
    .eq("status", "pending")
    .select("id");
  if (error) return internalFailure(error);
  if (((data ?? []) as unknown[]).length === 0) {
    return failure("conflict", "The invitation was already answered.");
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.invite.cancelled",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      invitation_id: input.invitationId,
      side_id: invitation.side_id,
    },
  });
  return ok({ id: input.invitationId });
}

/** Remove a member of the caller's own side, or leave. Never another side's. */
export async function removeCaseMember(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; memberId: string },
): Promise<ServiceResult<{ id: string }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.memberId)) {
    return failure("not_found", "Member not found");
  }
  const { error } = await db.rpc("nora_remove_case_member", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_member_id: input.memberId,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure(
        "forbidden",
        "You can remove yourself, or as an admin a member of your own side.",
      ),
      invalid: "A side with other members must keep an admin. Make someone else an admin first.",
    });
  }
  const left = input.memberId === seat.data.member_id;
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: left ? "case.member.left" : "case.member.removed",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      member_id: input.memberId,
      // A member can only be removed from the remover's own side.
      side_id: seat.data.side_id,
    },
  });
  return ok({ id: input.memberId });
}

/**
 * The record as the caller's side may see it: every shared entry, plus the
 * private entries of the caller's own side, each with its responses.
 */
export async function listCaseEntries(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<{ case: CaseMembership; entries: CaseEntryWithResponses[] }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  const entries = await db.rpc("nora_case_entries_for", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
  });
  if (entries.error) return internalFailure(entries.error);
  const responses = await db.rpc("nora_case_entry_responses_for", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
  });
  if (responses.error) return internalFailure(responses.error);

  const byEntry = new Map<string, CaseEntryResponse[]>();
  for (const response of (responses.data ?? []) as CaseEntryResponse[]) {
    const list = byEntry.get(response.entry_id);
    if (list) list.push(response);
    else byEntry.set(response.entry_id, [response]);
  }
  return ok({
    case: seat.data,
    entries: ((entries.data ?? []) as CaseEntry[]).map((entry) => ({
      ...entry,
      responses: byEntry.get(entry.id) ?? [],
    })),
  });
}

function validateText(value: unknown, required: boolean): ServiceResult<string | null> {
  if (value === undefined || value === null) {
    return required ? failure("validation", "text is required.") : ok(null);
  }
  const text = trimmed(value);
  if (text === null || (required && text.length === 0) || text.length > MAX_ENTRY_TEXT) {
    return failure(
      "validation",
      `text must be ${required ? "1" : "0"} to ${MAX_ENTRY_TEXT} characters.`,
    );
  }
  return ok(text);
}

/**
 * Add an entry under the caller's own side. The payload names no side: the
 * database derives it from the caller's membership. `supersedes_id` makes
 * this entry a correction of an earlier one by the same side.
 */
export async function addCaseEntry(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<{ id: string }>> {
  if (!isRecord(input.body)) {
    return failure("validation", "An entry needs a visibility, a kind and text.");
  }
  if (!isOneOf(CASE_ENTRY_VISIBILITIES, input.body.visibility)) {
    return failure(
      "validation",
      `visibility must be one of: ${CASE_ENTRY_VISIBILITIES.join(", ")}.`,
    );
  }
  if (!isOneOf(CASE_ENTRY_KINDS, input.body.kind)) {
    return failure("validation", `kind must be one of: ${CASE_ENTRY_KINDS.join(", ")}.`);
  }
  const text = validateText(input.body.text, true);
  if (!text.ok) return text;
  const body: CaseEntryBody = { text: text.data as string };
  const occurredOn = input.body.occurred_on;
  if (occurredOn !== undefined && occurredOn !== null) {
    if (
      typeof occurredOn !== "string" ||
      !DATE_RE.test(occurredOn) ||
      Number.isNaN(Date.parse(`${occurredOn}T00:00:00Z`))
    ) {
      return failure("validation", "occurred_on must be a date as YYYY-MM-DD.");
    }
    body.occurred_on = occurredOn;
  }
  const supersedesRaw = input.body.supersedes_id;
  let supersedesId: string | null = null;
  if (supersedesRaw !== undefined && supersedesRaw !== null) {
    if (typeof supersedesRaw !== "string" || !isUuid(supersedesRaw)) {
      return failure("validation", "supersedes_id is not an entry of this case.");
    }
    supersedesId = supersedesRaw;
  }

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  const { data, error } = await db.rpc("nora_add_case_entry", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_visibility: input.body.visibility,
    p_kind: input.body.kind,
    p_body: body,
    p_supersedes_id: supersedesId,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", CASE_NOT_FOUND),
      conflict: "That entry has already been superseded. Supersede the newest version instead.",
      state: "The case is closed and takes no new entries.",
      invalid:
        "An entry can only supersede a live entry of your own side with the same visibility.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.entry.added",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      entry_id: data as string,
      side_id: seat.data.side_id,
      visibility: input.body.visibility,
      kind: input.body.kind,
      supersedes_id: supersedesId,
    },
  });
  return ok({ id: data as string });
}

/** Withdraw an entry of the caller's own side. It stays on the record, marked. */
export async function withdrawCaseEntry(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; entryId: string },
): Promise<ServiceResult<{ id: string }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.entryId)) return failure("not_found", ENTRY_NOT_FOUND);

  const { error } = await db.rpc("nora_withdraw_case_entry", {
    p_entry_id: input.entryId,
    p_user_id: input.userId,
  });
  if (error) {
    return mapRefusal(error, {
      // Another side's shared entry is visible, so the honest answer is a
      // refusal; another side's private entry would be a 404, but the
      // database gives both the same code and a 403 here confirms nothing a
      // member could not already list.
      denied: failure("forbidden", "Only the side that wrote an entry can withdraw it."),
      state: "The entry is already withdrawn.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.entry.withdrawn",
    title: seat.data.title,
    detail: { case_id: input.caseId, entry_id: input.entryId, side_id: seat.data.side_id },
  });
  return ok({ id: input.entryId });
}

/** Confirm, dispute or comment on a shared entry, as the caller's side. */
export async function respondToCaseEntry(
  db: Db,
  input: {
    userId: string;
    userEmail?: string;
    caseId: string;
    entryId: string;
    body: unknown;
  },
): Promise<ServiceResult<{ id: string }>> {
  if (!isRecord(input.body) || !isOneOf(CASE_RESPONSES, input.body.response)) {
    return failure("validation", `response must be one of: ${CASE_RESPONSES.join(", ")}.`);
  }
  // A dispute or a comment says something; a confirmation need not.
  const text = validateText(input.body.text, input.body.response !== "confirm");
  if (!text.ok) return text;

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.entryId)) return failure("not_found", ENTRY_NOT_FOUND);

  const { data, error } = await db.rpc("nora_respond_to_case_entry", {
    p_entry_id: input.entryId,
    p_user_id: input.userId,
    p_response: input.body.response,
    p_body: text.data ? { text: text.data } : {},
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", ENTRY_NOT_FOUND),
      state: "A withdrawn entry cannot be confirmed or disputed.",
      invalid: "A side cannot confirm or dispute its own entry.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.entry.responded",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      entry_id: input.entryId,
      response_id: data as string,
      side_id: seat.data.side_id,
      response: input.body.response,
    },
  });
  return ok({ id: data as string });
}
