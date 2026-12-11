import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import { createCase, getCaseManifest, recordCaseFact } from "../../modules/cases/cases.service";
import {
  addPackDraftEdit,
  createPackDraft,
  discardPackDraft,
  exportPackDraft,
  getPackDraft,
  listPackDrafts,
  previewPackDraft,
  revertPackDraftEdit,
} from "../../modules/packs/packs.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// Drives the jurisdiction-pack editor through PostgREST with the service
// role, the way the API does: a user drafts the next version of the
// Wisconsin pack, lowers the severity of missing-document flags, previews the
// draft on their own case, breaks and reverts an edit, exports, and finds the
// draft invisible to another user. The database keeps edits append-only.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("jurisdiction-pack drafts against a real stack", () => {
  it("derives a draft from append-only edits and previews it on a case", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const userIds: string[] = [];
    let caseId = "";

    try {
      for (const email of [`editor-${suffix}@example.com`, `other-${suffix}@example.com`]) {
        const created = await admin.auth.admin.createUser({ email, password: "StackTest1!", email_confirm: true });
        if (created.error || !created.data.user) throw created.error ?? new Error("no user");
        userIds.push(created.data.user.id);
      }
      const [userId, otherId] = userIds;

      const opened = await createCase(db, {
        userId,
        userEmail: `editor-${suffix}@example.com`,
        body: { title: `In re ${suffix}`, jurisdiction: "us-wi", side_kind: "parent", side_label: "Father", role: "party" },
      });
      if (!opened.ok) throw new Error("case not opened");
      caseId = opened.data.case_id;
      for (const [fact, value] of [
        ["removedOn", "2024-03-01"],
        ["outOfHomePlacement", true],
      ] as const) {
        const stated = await recordCaseFact(db, { userId, caseId, body: { visibility: "shared", fact, value } });
        expect(stated.ok).toBe(true);
      }

      expect((await createPackDraft(db, { userId, body: { pack_id: "us-wi-chips", base_version: "0.1.0", version: "0.1.0" } })).ok).toBe(false);
      const started = await createPackDraft(db, {
        userId,
        body: { pack_id: "us-wi-chips", base_version: "0.1.0", version: "0.2.0", note: "Severity review" },
      });
      if (!started.ok) throw new Error(`draft refused: ${JSON.stringify(started)}`);
      const draftId = started.data.id;

      const view = await getPackDraft(db, { userId, draftId });
      if (!view.ok) throw new Error("draft not read");
      expect(view.data.problems).toEqual([]);
      expect((view.data.files.pack as { version: string }).version).toBe("0.2.0");
      const nodes = (view.data.files.flags as {
        nodes: Array<{ type: string; content?: { rules: Array<{ _id: string; severity: string }> } }>;
      }).nodes;
      const table = nodes.findIndex((n) => n.type === "decisionTableNode");
      const rules = nodes[table].content!.rules;

      // The rule behind one of the case's open flags, and a severity it does not have.
      const manifest = await getCaseManifest(db, { userId, caseId, asOf: "2025-10-31" });
      if (!manifest.ok) throw new Error("manifest not read");
      const target = manifest.data.flags[0];
      expect(target).toBeDefined();
      const ruleIndex = rules.findIndex((r) => target.ruleId.endsWith(`/flags/${r._id}`));
      const before = target.severity;
      const after = before === "low" ? "medium" : "low";

      // Reason required; reserved paths refused; a path that does not exist refused.
      expect((await addPackDraftEdit(db, { userId, draftId, body: { file: "pack", op: "set", path: "/settings/clockWarningDays", value: 45 } })).ok).toBe(false);
      expect((await addPackDraftEdit(db, { userId, draftId, body: { file: "pack", op: "set", path: "/version", value: "1.0.0", reason: "x" } })).ok).toBe(false);
      expect((await addPackDraftEdit(db, { userId, draftId, body: { file: "pack", op: "remove", path: "/nope", reason: "x" } })).ok).toBe(false);

      const lowered = await addPackDraftEdit(db, {
        userId,
        draftId,
        body: {
          file: "flags",
          op: "set",
          path: `/nodes/${table}/content/rules/${ruleIndex}/severity`,
          value: JSON.stringify(after),
          reason: "Severity review.",
        },
      });
      if (!lowered.ok) throw new Error(`edit refused: ${JSON.stringify(lowered)}`);
      expect(lowered.data.problems).toEqual([]);

      const preview = await previewPackDraft(db, { userId, draftId, caseId, asOf: "2025-10-31" });
      if (!preview.ok) throw new Error(`preview refused: ${JSON.stringify(preview)}`);
      const changed = preview.data.diff.flags.changed;
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.map((c) => c.before.key)).toContain(target.key);
      for (const c of changed) {
        expect(c.before.ruleId).toBe(target.ruleId);
        expect([c.before.severity, c.after.severity]).toEqual([before, after]);
      }
      expect(preview.data.diff.flags.added).toEqual([]);
      expect(preview.data.diff.flags.removed).toEqual([]);

      // A breaking edit shows as a problem, blocks export, and is reverted.
      const broken = await addPackDraftEdit(db, {
        userId,
        draftId,
        body: { file: "flags", op: "set", path: `/nodes/${table}/content/rules/0/type`, value: '"nonsense"', reason: "Typo" },
      });
      if (!broken.ok) throw new Error("edit refused");
      expect(broken.data.problems.map((p) => p.check)).toEqual(["flags"]);
      expect((await exportPackDraft(db, { userId, draftId })).ok).toBe(false);
      expect((await revertPackDraftEdit(db, { userId, draftId, editId: broken.data.edit_id, body: {} })).ok).toBe(true);
      expect((await revertPackDraftEdit(db, { userId, draftId, editId: broken.data.edit_id, body: {} })).ok).toBe(false);

      const exported = await exportPackDraft(db, { userId, draftId });
      if (!exported.ok) throw new Error("export refused");
      expect(exported.data.directory).toBe("backend/src/lib/jurisdictionPacks/packs/us-wi-chips/0.2.0/");
      const flags = JSON.parse(exported.data.files.find((f) => f.name === "flags.jdm.json")!.content);
      expect(flags.nodes[table].content.rules[ruleIndex].severity).toBe(JSON.stringify(after));

      const reread = await getPackDraft(db, { userId, draftId });
      if (!reread.ok) throw new Error("draft not read");
      expect(reread.data.edits.map((e) => e.state)).toEqual(["applied", "reverted", "revert"]);

      // Private to its author.
      expect((await getPackDraft(db, { userId: otherId, draftId })).ok).toBe(false);
      expect((await listPackDrafts(db, { userId: otherId })).ok && (await listPackDrafts(db, { userId: otherId }))).toMatchObject({ data: [] });
      expect((await previewPackDraft(db, { userId: otherId, draftId, caseId })).ok).toBe(false);

      // Append-only in the database itself.
      const update = await admin.from("nora_pack_draft_edits").update({ reason: "rewritten" }).eq("draft_id", draftId);
      expect(update.error?.message).toMatch(/append-only/);
      const retarget = await admin.from("nora_pack_drafts").update({ version: "0.3.0" }).eq("id", draftId);
      expect(retarget.error?.message).toMatch(/write-once/);

      expect((await discardPackDraft(db, { userId, draftId })).ok).toBe(true);
      expect((await addPackDraftEdit(db, { userId, draftId, body: { file: "pack", op: "set", path: "/settings/clockWarningDays", value: 45, reason: "x" } })).ok).toBe(false);
      const listed = await listPackDrafts(db, { userId });
      expect(listed.ok && listed.data.map((d) => d.id)).not.toContain(draftId);
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  }, 60_000);
});
