import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import { acknowledgeNotice, getNoticeAcknowledgement } from "../../modules/notices/notices.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// A user acknowledges the alpha notice once; a repeat keeps the first time,
// and another user still has not acknowledged it.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("notice acknowledgements against a real stack", () => {
  it("records one acknowledgement per user and notice", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const userIds: string[] = [];
    try {
      for (const email of [`ack-${suffix}@example.com`, `other-${suffix}@example.com`]) {
        const created = await admin.auth.admin.createUser({ email, password: "StackTest1!", email_confirm: true });
        if (created.error || !created.data.user) throw created.error ?? new Error("no user");
        userIds.push(created.data.user.id);
      }
      const [userId, otherId] = userIds;
      const noticeKey = "nora-alpha-v1";

      const before = await getNoticeAcknowledgement(db, { userId, noticeKey });
      expect(before).toEqual({ ok: true, data: { notice_key: noticeKey, acknowledged_at: null } });

      const first = await acknowledgeNotice(db, { userId, noticeKey });
      if (!first.ok) throw new Error(`refused: ${JSON.stringify(first)}`);
      expect(first.data.acknowledged_at).toEqual(expect.any(String));

      const again = await acknowledgeNotice(db, { userId, noticeKey });
      if (!again.ok) throw new Error("repeat refused");
      expect(again.data.acknowledged_at).toBe(first.data.acknowledged_at);

      const other = await getNoticeAcknowledgement(db, { userId: otherId, noticeKey });
      expect(other.ok && other.data.acknowledged_at).toBeNull();

      expect((await acknowledgeNotice(db, { userId, noticeKey: "made-up" })).ok).toBe(false);
    } finally {
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  });
});
