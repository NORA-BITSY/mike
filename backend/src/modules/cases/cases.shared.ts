// Shared kernel of the cases module: the vocabulary every topic file uses,
// the membership gate, and the mapping of database refusals. Siblings import
// this file directly; cases.service.ts re-exports the public names.

import type { Db } from "../../lib/supabase";
import type { CaseType } from "./cases.caseTypes";
import { isUuid } from "../../lib/uuid";
import {
  failure,
  internalFailure,
  ok,
  type ServiceFailure,
  type ServiceResult,
} from "../../lib/serviceResult";

export const CASE_SIDE_KINDS = ["parent", "agency", "child", "court"] as const;
export type CaseSideKind = (typeof CASE_SIDE_KINDS)[number];

export const CASE_ROLES = [
  "party",
  "counsel",
  "staff",
  "supervisor",
  "advocate",
  "judicial_officer",
  "clerk",
] as const;
export type CaseRole = (typeof CASE_ROLES)[number];

/** The caller's seat on one case: the case, their side, their role. */
export type CaseMembership = {
  case_id: string;
  title: string;
  jurisdiction: string;
  case_number: string | null;
  status: "active" | "closed";
  created_at: string;
  updated_at: string;
  member_id: string;
  side_id: string;
  side_kind: CaseSideKind;
  side_label: string;
  role: CaseRole;
  is_admin: boolean;
  /** docs/nora-case-types.md; 'chips' for every case created before case types. */
  case_type: CaseType;
};

export const CASE_NOT_FOUND = "Case not found";
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function trimmed(value: unknown): string | null {
  return typeof value === "string" ? value.trim() : null;
}

export type DbError = { code?: string } | null | undefined;

/**
 * Map a refusal raised by a nora_* function onto the service vocabulary.
 * The database's message is never forwarded; each caller supplies its own
 * sentences. Anything unrecognized is an internal failure.
 */
export function mapRefusal(
  error: DbError,
  sentences: {
    /** 42501: the caller may not do this. */
    denied: ServiceFailure;
    /** 23505: it collides with something that exists. */
    conflict?: string;
    /** 55000: the thing is in the wrong state. */
    state?: string;
    /** 23514 / 22023 / 22P02 / 23502 / 23503: the input does not hold. */
    invalid?: string;
  },
): ServiceFailure {
  switch (error?.code) {
    case "42501":
      return sentences.denied;
    case "23505":
      return failure("conflict", sentences.conflict ?? "That already exists.");
    case "55000":
      return failure("conflict", sentences.state ?? "That is no longer possible.");
    case "23514":
    case "22023":
    case "22P02":
    case "23502":
    case "23503":
      return failure("validation", sentences.invalid ?? "That request is not valid.");
    default:
      return internalFailure(error);
  }
}

/**
 * The gate. Returns the caller's seat on the case, or "not found": a case
 * the caller is not on, was removed from, or that does not exist are the
 * same answer, so a foreign case id confirms nothing.
 */
export async function requireMembership(
  db: Db,
  userId: string,
  caseId: string,
): Promise<ServiceResult<CaseMembership>> {
  if (!isUuid(caseId)) return failure("not_found", CASE_NOT_FOUND);
  const { data, error } = await db.rpc("nora_case_memberships", {
    p_user_id: userId,
    p_case_id: caseId,
  });
  if (error) return internalFailure(error);
  const seat = ((data ?? []) as CaseMembership[])[0];
  if (!seat) return failure("not_found", CASE_NOT_FOUND);
  return ok(seat);
}
