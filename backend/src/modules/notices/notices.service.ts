// Business logic + data access for in-app notices a user must acknowledge
// once (NORA One alpha). The notice text lives in the frontend; the backend
// only records, per user, that a known notice was acknowledged and when.
//
// Rows are private to their user: every query filters by the caller.

import type { Db } from "../../lib/supabase";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";

/** Notices the app may ask about. A reworded notice gets a new key. */
export const NOTICE_KEYS = ["nora-alpha-v1"] as const;
export type NoticeKey = (typeof NOTICE_KEYS)[number];

export interface NoticeAcknowledgement {
  notice_key: NoticeKey;
  acknowledged_at: string | null;
}

function parseNoticeKey(value: unknown): NoticeKey | null {
  return typeof value === "string" && (NOTICE_KEYS as readonly string[]).includes(value)
    ? (value as NoticeKey)
    : null;
}

export async function getNoticeAcknowledgement(
  db: Db,
  input: { userId: string; noticeKey: unknown },
): Promise<ServiceResult<NoticeAcknowledgement>> {
  const noticeKey = parseNoticeKey(input.noticeKey);
  if (!noticeKey) return failure("not_found", "Notice not found.");
  const { data, error } = await db
    .from("nora_notice_acknowledgements")
    .select("acknowledged_at")
    .eq("user_id", input.userId)
    .eq("notice_key", noticeKey)
    .maybeSingle();
  if (error) return internalFailure(error);
  return ok({
    notice_key: noticeKey,
    acknowledged_at: (data as { acknowledged_at: string } | null)?.acknowledged_at ?? null,
  });
}

/** Records the acknowledgement; a repeat keeps the first time. */
export async function acknowledgeNotice(
  db: Db,
  input: { userId: string; noticeKey: unknown },
): Promise<ServiceResult<NoticeAcknowledgement>> {
  const noticeKey = parseNoticeKey(input.noticeKey);
  if (!noticeKey) return failure("not_found", "Notice not found.");
  const { error } = await db
    .from("nora_notice_acknowledgements")
    .upsert(
      { user_id: input.userId, notice_key: noticeKey },
      { onConflict: "user_id,notice_key", ignoreDuplicates: true },
    );
  if (error) return internalFailure(error);
  return getNoticeAcknowledgement(db, { userId: input.userId, noticeKey });
}
