import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import {
  acceptCaseInvitation,
  addCaseEntry,
  createCase,
  getCase,
  inviteToCase,
  listCaseEntries,
  respondToCaseEntry,
} from "../../modules/cases/cases.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// The SQL isolation script proves the database rules on their own. This
// drives the cases service through PostgREST with the service role, the way
// the API does, and checks the two things only a real stack shows: a parent
// and a caseworker see different records through the same calls, and every
// change leaves an audit row in the actor's own history with no entry text.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("cases against a real stack", () => {
  it("keeps a side's private entry from the other side and audits every change", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const parentEmail = `parent-${suffix}@example.com`;
    const workerEmail = `worker-${suffix}@example.com`;
    const privateText = `private strategy ${suffix}`;
    const userIds: string[] = [];
    let caseId = "";

    try {
      for (const email of [parentEmail, workerEmail]) {
        const created = await admin.auth.admin.createUser({
          email,
          password: "StackTest1!",
          email_confirm: true,
        });
        if (created.error || !created.data.user) {
          throw created.error ?? new Error("Could not create user");
        }
        userIds.push(created.data.user.id);
      }
      const [parentId, workerId] = userIds;

      const opened = await createCase(db, {
        userId: parentId,
        userEmail: parentEmail,
        body: {
          title: `In re test ${suffix}`,
          jurisdiction: "us-wi",
          side_kind: "parent",
          side_label: "Father",
          role: "party",
        },
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) return;
      caseId = opened.data.case_id;

      const invited = await inviteToCase(db, {
        userId: parentId,
        userEmail: parentEmail,
        caseId,
        body: { email: workerEmail, role: "staff", new_side: { kind: "agency", label: "Department" } },
      });
      expect(invited.ok).toBe(true);
      if (!invited.ok) return;

      const joined = await acceptCaseInvitation(db, {
        userId: workerId,
        userEmail: workerEmail,
        invitationId: invited.data.id,
      });
      expect(joined).toMatchObject({ ok: true, data: { side_kind: "agency", is_admin: true } });

      const shared = await addCaseEntry(db, {
        userId: workerId,
        userEmail: workerEmail,
        caseId,
        body: { visibility: "shared", kind: "requirement", text: "Complete parenting class" },
      });
      const hidden = await addCaseEntry(db, {
        userId: parentId,
        userEmail: parentEmail,
        caseId,
        body: { visibility: "side", kind: "note", text: privateText },
      });
      expect(shared.ok && hidden.ok).toBe(true);
      if (!shared.ok || !hidden.ok) return;

      const disputed = await respondToCaseEntry(db, {
        userId: parentId,
        userEmail: parentEmail,
        caseId,
        entryId: shared.data.id,
        body: { response: "dispute", text: "No class was offered" },
      });
      expect(disputed.ok).toBe(true);

      const parentView = await listCaseEntries(db, { userId: parentId, caseId });
      const workerView = await listCaseEntries(db, { userId: workerId, caseId });
      const ids = (view: typeof parentView) =>
        view.ok ? view.data.entries.map((entry) => entry.id).sort() : [];
      expect(ids(parentView)).toEqual([shared.data.id, hidden.data.id].sort());
      expect(ids(workerView)).toEqual([shared.data.id]);

      const detail = await getCase(db, { userId: workerId, caseId });
      expect(detail.ok && detail.data.sides.map((side) => side.label).sort()).toEqual([
        "Department",
        "Father",
      ]);

      const audit = await admin
        .from("audit_events")
        .select("user_id, action, surface, org_id, project_id, detail")
        .in("user_id", userIds)
        .eq("surface", "case")
        .order("created_at", { ascending: true });
      expect(audit.error).toBeNull();
      const rows = (audit.data ?? []) as Array<{
        user_id: string;
        action: string;
        org_id: string | null;
        project_id: string | null;
        detail: Record<string, unknown>;
      }>;
      expect(rows.map((row) => [row.user_id === parentId ? "parent" : "worker", row.action])).toEqual([
        ["parent", "case.created"],
        ["parent", "case.invite.created"],
        ["worker", "case.invite.accepted"],
        ["worker", "case.entry.added"],
        ["parent", "case.entry.added"],
        ["parent", "case.entry.responded"],
      ]);
      for (const row of rows) {
        expect(row.detail.case_id).toBe(caseId);
        expect(row.org_id).toBeNull();
        expect(row.project_id).toBeNull();
      }
      const serialized = JSON.stringify(rows);
      expect(serialized).not.toContain(privateText);
      expect(serialized).not.toContain(workerEmail);
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      if (userIds.length) await admin.from("audit_events").delete().in("user_id", userIds);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  });
});
