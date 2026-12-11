// Parties and side roles (docs/nora-case-parties.md, phase U1 of the
// universal litigation core).
//
// A side is a group that speaks with one voice; its stored kind (parent,
// agency, child, court) drives the isolation rules and stays as it is. What a
// side IS in the proceeding (plaintiff, tenant, respondent, ...) is its
// party_role. A party is a named person or organization on a side, with or
// without a NORA account: the opposing landlord, lender or agency is named
// by the people who are on NORA.
//
// Party names are part of the shared record: every member of the case reads
// them, as they would read a caption. Who may add or remove one is decided
// by the database (nora_add_case_party, nora_remove_case_party,
// nora_set_case_side_role); this file validates input and maps refusals.
//
// migrations/20261211_12_nora_case_parties.sql checks the same role list;
// noraCaseParties.migration.test.ts keeps the two in step.

import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import {
  failure,
  internalFailure,
  ok,
  type ServiceResult,
} from "../../lib/serviceResult";
import { auditCaseAction } from "./cases.audit";
import { caseTypeOf, practiceAreaOf, type PracticeArea } from "./cases.caseTypes";
import {
  isOneOf,
  isRecord,
  mapRefusal,
  requireMembership,
  trimmed,
} from "./cases.shared";

export const PARTY_ROLES = [
  "plaintiff",
  "defendant",
  "petitioner",
  "respondent",
  "appellant",
  "appellee",
  "creditor",
  "debtor",
  "tenant",
  "landlord",
  "employee",
  "employer",
  "guardian_ad_litem",
  "agency",
  "court",
  "other",
] as const;
export type PartyRole = (typeof PARTY_ROLES)[number];

export const PARTY_ENTITIES = ["person", "organization", "government"] as const;
export type PartyEntity = (typeof PARTY_ENTITIES)[number];

/**
 * The roles offered first for each practice area. Every role stays allowed
 * in every case: a counterclaim makes a plaintiff a defendant too, and the
 * person knows their case. The list only orders the picker.
 */
export const SUGGESTED_PARTY_ROLES: Readonly<Record<PracticeArea, readonly PartyRole[]>> = {
  civil: ["plaintiff", "defendant", "court"],
  family: ["petitioner", "respondent", "guardian_ad_litem", "court"],
  child_welfare: ["respondent", "petitioner", "agency", "guardian_ad_litem", "court"],
  criminal: ["defendant", "agency", "court"],
  consumer: ["debtor", "creditor", "plaintiff", "defendant", "court"],
  housing: ["tenant", "landlord", "plaintiff", "defendant", "court"],
  administrative: ["petitioner", "respondent", "agency", "court"],
  probate: ["petitioner", "respondent", "guardian_ad_litem", "court"],
  employment: ["employee", "employer", "plaintiff", "defendant", "agency", "court"],
  civil_rights: ["plaintiff", "defendant", "agency", "court"],
  small_claims: ["plaintiff", "defendant", "court"],
  appellate: ["appellant", "appellee", "petitioner", "respondent", "court"],
  post_judgment: ["plaintiff", "defendant", "creditor", "debtor", "court"],
};

export type CaseParty = {
  id: string;
  side_id: string;
  name: string;
  entity: PartyEntity;
  /** Null: the party has its side's role. */
  party_role: PartyRole | null;
  added_by: string | null;
  created_at: string;
};

export type CaseParties = {
  practice_area: PracticeArea;
  suggested_roles: readonly PartyRole[];
  parties: CaseParty[];
};

const PARTY_NOT_FOUND = "Party not found";

export function isPartyRole(value: unknown): value is PartyRole {
  return isOneOf(PARTY_ROLES, value);
}

/** An optional role in a request body: absent, null or "" mean "none". */
export function optionalPartyRole(value: unknown): ServiceResult<PartyRole | null> {
  if (value === undefined || value === null || value === "") return ok(null);
  if (!isPartyRole(value)) {
    return failure("validation", `party_role must be one of: ${PARTY_ROLES.join(", ")}.`);
  }
  return ok(value);
}

export async function listCaseParties(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<CaseParties>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const rows = await db
    .from("nora_case_parties")
    .select("id, side_id, name, entity, party_role, added_by, created_at")
    .eq("case_id", input.caseId)
    .is("removed_at", null)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (rows.error) return internalFailure(rows.error);
  const area = practiceAreaOf(caseTypeOf(seat.data.case_type));
  return ok({
    practice_area: area,
    suggested_roles: SUGGESTED_PARTY_ROLES[area],
    parties: (rows.data ?? []) as CaseParty[],
  });
}

export async function addCaseParty(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; body: unknown },
): Promise<ServiceResult<CaseParty>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isRecord(input.body)) {
    return failure("validation", "A party needs a side, a name and whether it is a person or an organization.");
  }
  const sideId = input.body.side_id ?? seat.data.side_id;
  if (typeof sideId !== "string" || !isUuid(sideId)) {
    return failure("validation", "side_id must be a side of this case.");
  }
  const name = trimmed(input.body.name);
  if (!name || name.length > 200) {
    return failure("validation", "name must be 1 to 200 characters.");
  }
  const entity = input.body.entity;
  if (!isOneOf(PARTY_ENTITIES, entity)) {
    return failure("validation", `entity must be one of: ${PARTY_ENTITIES.join(", ")}.`);
  }
  const role = optionalPartyRole(input.body.party_role);
  if (!role.ok) return role;

  const added = await db.rpc("nora_add_case_party", {
    p_user_id: input.userId,
    p_case_id: input.caseId,
    p_side_id: sideId,
    p_name: name,
    p_entity: entity,
    p_party_role: role.data,
  });
  if (added.error) {
    return mapRefusal(added.error, {
      denied: failure(
        "forbidden",
        "Only the people on a side name its parties, unless nobody has joined that side yet.",
      ),
      invalid: "side_id must be a side of this case.",
    });
  }
  const partyId = added.data as string;
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.party.added",
    title: seat.data.title,
    detail: { case_id: input.caseId, side_id: sideId, party_id: partyId, kind: entity, role: role.data },
  });
  return ok({
    id: partyId,
    side_id: sideId,
    name,
    entity,
    party_role: role.data,
    added_by: input.userId,
    created_at: new Date().toISOString(),
  });
}

export async function removeCaseParty(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; partyId: string },
): Promise<ServiceResult<{ id: string }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.partyId)) return failure("not_found", PARTY_NOT_FOUND);
  const removed = await db.rpc("nora_remove_case_party", {
    p_user_id: input.userId,
    p_case_id: input.caseId,
    p_party_id: input.partyId,
  });
  if (removed.error) {
    return mapRefusal(removed.error, {
      // A party of another case, and one this person may not remove, read
      // the same: the error confirms nothing about other cases.
      denied: failure("not_found", PARTY_NOT_FOUND),
      state: "That party was already removed.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.party.removed",
    title: seat.data.title,
    detail: { case_id: input.caseId, party_id: input.partyId },
  });
  return ok({ id: input.partyId });
}

export async function setCaseSideRole(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; sideId: string; body: unknown },
): Promise<ServiceResult<{ side_id: string; party_role: PartyRole | null }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!isUuid(input.sideId)) return failure("validation", "That is not a side of this case.");
  if (!isRecord(input.body)) return failure("validation", "Send party_role.");
  const role = optionalPartyRole(input.body.party_role);
  if (!role.ok) return role;
  const set = await db.rpc("nora_set_case_side_role", {
    p_user_id: input.userId,
    p_case_id: input.caseId,
    p_side_id: input.sideId,
    p_party_role: role.data,
  });
  if (set.error) {
    return mapRefusal(set.error, {
      denied: failure(
        "forbidden",
        "Only the people on a side set its role, unless nobody has joined that side yet.",
      ),
      invalid: "That is not a side of this case.",
    });
  }
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.side.role_set",
    title: seat.data.title,
    detail: { case_id: input.caseId, side_id: input.sideId, role: role.data },
  });
  return ok({ side_id: input.sideId, party_role: role.data });
}
