import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import {
  acceptCaseInvitation,
  createCase,
  exportCaseRecord,
  getCaseReport,
  getCaseScores,
  inviteToCase,
  recordCaseRequirement,
  recordCaseTrackEntry,
  signCaseReport,
} from "../../modules/cases/cases.service";
import { checkCaseSafety, getCaseTimeline } from "../../modules/cases/cases.proof";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. src/__tests__/sql/nora-case-report.isolation.sql
// proves the database rules on their own. This drives phase 6 through
// PostgREST with the service role, the way the API does: both sides open the
// same report with the same digest, a side's private draft changes neither,
// both sides sign, a later shared statement makes the sign-offs name an
// earlier report, and the export carries only the shared record.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("case reports against a real stack", () => {
  it("gives both sides one report to sign, and exports only the shared record", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const parentEmail = `parent-${suffix}@example.com`;
    const workerEmail = `worker-${suffix}@example.com`;
    const userIds: string[] = [];
    let caseId = "";
    const asOf = "2025-10-31";

    try {
      for (const email of [parentEmail, workerEmail]) {
        const created = await admin.auth.admin.createUser({ email, password: "StackTest1!", email_confirm: true });
        if (created.error || !created.data.user) throw created.error ?? new Error("no user");
        userIds.push(created.data.user.id);
      }
      const [parentId, workerId] = userIds;
      const parent = { userId: parentId, userEmail: parentEmail };
      const worker = { userId: workerId, userEmail: workerEmail };

      const opened = await createCase(db, {
        ...parent,
        body: { title: `In re ${suffix}`, jurisdiction: "us-wi", side_kind: "parent", side_label: "Father", role: "party" },
      });
      if (!opened.ok) throw new Error("case not opened");
      caseId = opened.data.case_id;
      const invited = await inviteToCase(db, {
        ...parent,
        caseId,
        body: { email: workerEmail, role: "staff", new_side: { kind: "agency", label: "Department" } },
      });
      if (!invited.ok) throw new Error("not invited");
      if (!(await acceptCaseInvitation(db, { ...worker, invitationId: invited.data.id })).ok) throw new Error("not joined");

      const requirement = await recordCaseRequirement(db, {
        ...worker,
        caseId,
        body: { visibility: "shared", basis: "case_plan", category: "service", terms: { action: "Complete parenting classes", obligor_kind: "parent" } },
      });
      if (!requirement.ok) throw new Error(`requirement refused: ${JSON.stringify(requirement)}`);
      const visit = await recordCaseTrackEntry(db, {
        ...parent, caseId, track: "visits", body: { visibility: "shared", on: "2025-10-20", status: "cancelled", cause: "agency" },
      });
      expect(visit.ok).toBe(true);
      // A private draft on each side must change nothing in the report.
      const draft = await recordCaseTrackEntry(db, {
        ...worker, caseId, track: "visits", body: { visibility: "side", on: "2025-10-21", status: "held" },
      });
      expect(draft.ok).toBe(true);

      const asParent = await getCaseReport(db, { ...parent, caseId, asOf });
      const asWorker = await getCaseReport(db, { ...worker, caseId, asOf });
      if (!asParent.ok || !asWorker.ok) throw new Error("report refused");
      expect(asParent.data.report.digest).toEqual(asWorker.data.report.digest);
      expect(asParent.data.report.requirements.map((r) => r.action)).toEqual(["Complete parenting classes"]);
      expect(asParent.data.report.tracks.visitation.totals.recorded).toBe(1);

      // Phase D: the uncited shared visit is "not yet proven" and on the shared
      // timeline; the agency's private draft is only on the agency's own timeline.
      expect(asParent.data.report.format).toBe("nora-case-report-v2");
      expect(asParent.data.report.proof.supported).toEqual([]);
      expect(asParent.data.report.proof.not_yet_proven.map((l) => [l.kind, l.reasons])).toEqual([["visit", ["no_document_cited"]]]);
      expect(asParent.data.report.timeline.events.map((e) => e.on)).toEqual(["2025-10-20"]);
      const workerTimeline = await getCaseTimeline(db, { ...worker, caseId });
      const parentTimeline = await getCaseTimeline(db, { ...parent, caseId });
      if (!workerTimeline.ok || !parentTimeline.ok) throw new Error("timeline refused");
      expect(workerTimeline.data.timeline.events.map((e) => [e.on, e.visibility])).toEqual([["2025-10-20", "shared"], ["2025-10-21", "side"]]);
      expect(parentTimeline.data.timeline.events.map((e) => e.on)).toEqual(["2025-10-20"]);
      const safety = await checkCaseSafety(db, { ...parent, caseId, body: { text: "They lied in the report." } });
      expect(safety.ok && safety.data.flags.map((f) => f.category)).toEqual(["unsupported_accusation"]);
      const outsider = await checkCaseSafety(db, { userId: "00000000-0000-4000-8000-000000000099", caseId, body: { text: "x" } });
      expect(outsider.ok).toBe(false);

      const scores = await getCaseScores(db, { ...parent, caseId, asOf });
      if (!scores.ok || !scores.data.scoring) throw new Error("scores refused");
      const visits = scores.data.scoring.items.find((i) => i.id === "agency-visits")!;
      expect([visits.met, visits.counted]).toEqual([0, 1]);

      const digest = asParent.data.report.digest.value;
      expect((await signCaseReport(db, { ...parent, caseId, body: { as_of: asOf, report_digest: digest } })).ok).toBe(true);
      expect((await signCaseReport(db, { ...worker, caseId, body: { as_of: asOf, report_digest: digest, statement: "Accurate as of this date." } })).ok).toBe(true);
      const stale = await signCaseReport(db, { ...worker, caseId, body: { as_of: asOf, report_digest: "0".repeat(64) } });
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.kind).toBe("conflict");

      const signed = await getCaseReport(db, { ...worker, caseId, asOf });
      if (!signed.ok) throw new Error("report refused");
      expect(signed.data.report.digest.value).toBe(digest);
      expect(signed.data.signed_side_ids).toHaveLength(2);

      // A new shared statement makes a new report; the sign-offs now name an earlier one.
      await recordCaseTrackEntry(db, { ...parent, caseId, track: "visits", body: { visibility: "shared", on: "2025-10-27", status: "held" } });
      const later = await getCaseReport(db, { ...worker, caseId, asOf });
      if (!later.ok) throw new Error("report refused");
      expect(later.data.report.digest.value).not.toBe(digest);
      expect(later.data.signed_side_ids).toEqual([]);
      expect(later.data.signoffs.every((s) => !s.matches)).toBe(true);

      const exported = await exportCaseRecord(db, { ...worker, caseId, asOf, format: "json" });
      if (!exported.ok) throw new Error("export refused");
      const bundle = JSON.parse(exported.data.body) as { entries: Array<{ id: string; kind: string }>; digest: { value: string }; report: { digest: { value: string } } };
      expect(bundle.report.digest.value).toBe(later.data.report.digest.value);
      expect(bundle.entries.some((e) => draft.ok && e.id === draft.data.entry_id)).toBe(false);
      expect(bundle.entries.filter((e) => e.kind === "report_signoff")).toHaveLength(2);
      expect(bundle.digest.value).toMatch(/^[0-9a-f]{64}$/);

      const csv = await exportCaseRecord(db, { ...parent, caseId, asOf, format: "csv" });
      if (!csv.ok) throw new Error("csv refused");
      expect(csv.data.body.split("\r\n")[0]).toBe("section,id,title,who,status,detail");

      const audit = await admin
        .from("audit_events")
        .select("action")
        .in("user_id", userIds)
        .in("action", ["case.report.signed", "case.report.exported"]);
      expect(audit.error).toBeNull();
      expect((audit.data ?? []).length).toBe(4);
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  }, 60_000);
});
