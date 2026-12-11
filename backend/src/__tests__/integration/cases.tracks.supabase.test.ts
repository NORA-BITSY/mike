import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import {
  acceptCaseInvitation,
  createCase,
  getCaseManifest,
  getCaseTracks,
  inviteToCase,
  recordCaseFact,
  recordCaseRequirement,
  recordCaseTrackEntry,
  respondToCaseEntry,
} from "../../modules/cases/cases.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// src/__tests__/sql/nora-case-tracks.isolation.sql proves the database rules
// on their own. This drives phase 4 through PostgREST with the service role,
// the way the API does: the department suspends visitation, the father
// records a missed visit and a barrier, the department confirms the barrier
// and offers help that is accepted and never delivered, a message waits for a
// reply; both sides read the same tracks and the same flags, a private draft
// stays with its side, and a shared statement cannot point at a private one.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("case tracks against a real stack", () => {
  it("derives the same tracks and flags for both sides from the shared record", async () => {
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

      const track = async (who: typeof parent, name: string, body: Record<string, unknown>) => {
        const result = await recordCaseTrackEntry(db, { ...who, caseId, track: name, body });
        if (!result.ok) throw new Error(`${name} refused: ${JSON.stringify(result)}`);
        return result.data.entry_id;
      };

      for (const [fact, value] of [
        ["removedOn", "2024-03-01"],
        ["outOfHomePlacement", true],
      ] as const) {
        expect((await recordCaseFact(db, { ...worker, caseId, body: { visibility: "shared", fact, value } })).ok).toBe(true);
      }
      const requirement = await recordCaseRequirement(db, {
        ...worker,
        caseId,
        body: {
          visibility: "shared",
          basis: "case_plan",
          category: "service",
          terms: { action: "Complete parenting classes", obligor_kind: "parent" },
        },
      });
      if (!requirement.ok) throw new Error(`requirement refused: ${JSON.stringify(requirement)}`);
      const requirementId = requirement.data.requirement_id;

      const suspension = await track(worker, "visitation-changes", {
        visibility: "shared",
        change: "suspended",
        effective_on: "2025-09-25",
        authority: "agency_decision",
        reason: "Visits paused pending review",
      });
      await track(parent, "visits", { visibility: "shared", on: "2025-10-20", status: "cancelled", cause: "provider" });
      const barrier = await track(parent, "barriers", {
        visibility: "shared",
        category: "transportation",
        text: "No car; the provider is 40 miles away",
        raised_on: "2025-09-01",
        requirement_ids: [requirementId],
      });
      const draft = await track(parent, "barriers", {
        visibility: "side",
        category: "cost",
        text: "Draft: cannot afford the class fee",
        raised_on: "2025-09-02",
      });
      // A shared offer cannot name the father's private draft.
      const refused = await recordCaseTrackEntry(db, {
        ...worker,
        caseId,
        track: "assistance",
        body: { visibility: "shared", category: "payment", text: "x", offered_on: "2025-09-10", barrier_ids: [draft] },
      });
      expect(refused).toMatchObject({ ok: false, kind: "validation" });

      expect((await respondToCaseEntry(db, { ...worker, caseId, entryId: barrier, body: { response: "confirm" } })).ok).toBe(true);
      const offer = await track(worker, "assistance", {
        visibility: "shared",
        category: "payment",
        text: "Bus fare",
        offered_on: "2025-10-01",
      });
      await track(parent, "assistance-outcomes", { visibility: "shared", assistance_id: offer, outcome: "accepted", on: "2025-10-02" });
      const message = await track(parent, "communications", {
        visibility: "shared",
        channel: "letter",
        sent_on: "2025-10-01",
        subject: "Request for visitation records",
        reply_by: "2025-10-15",
      });

      const asParent = await getCaseTracks(db, { userId: parentId, caseId, asOf });
      const asWorker = await getCaseTracks(db, { userId: workerId, caseId, asOf });
      if (!asParent.ok || !asWorker.ok) throw new Error("no tracks");

      expect(asParent.data.tracks.visitation).toMatchObject({ status: "suspended" });
      expect(asParent.data.tracks.visitation.suspensions).toEqual([
        expect.objectContaining({ id: suspension, started_on: "2025-09-25", days: 36, in_effect: true }),
      ]);
      expect(asParent.data.tracks.barriers).toEqual([
        expect.objectContaining({ entry_id: barrier, substantiation: "confirmed", addressed: false }),
      ]);
      expect(asParent.data.tracks.barrier_drafts.map((b) => b.entry_id)).toEqual([draft]);
      expect(asWorker.data.tracks.barrier_drafts).toEqual([]);
      expect(JSON.stringify(asWorker.data)).not.toContain(draft);
      expect(asParent.data.tracks.assistance[0]).toMatchObject({ response: "accepted", accepted_on: "2025-10-02" });
      expect(asParent.data.tracks.permanency).toMatchObject({ out_of_home: true, current: null, fifteen_of_22_on: "2025-06-01" });

      const keys = (flags: Array<{ key: string; state: string }>) => flags.filter((f) => f.state === "open").map((f) => f.key).sort();
      const open = keys(asParent.data.flags);
      expect(open).toEqual(keys(asWorker.data.flags));
      expect(open).toEqual(
        expect.arrayContaining([
          `missing:suspension:${suspension}:order`,
          `missing:suspension:${suspension}:notice`,
          "unfinished:visitation:visits",
          "missing:permanency:goal",
          `infeasible:feasibility:${requirementId}`,
          `pending:assistance:${offer}`,
          `clock:communication:${message}`,
          `pending:request:${message}`,
        ]),
      );
      // The offer named no barrier, so the barrier still has no help against it.
      expect(open).toContain(`pending:barrier:${barrier}`);

      // The manifest carries the same flags, and the pack's suspension clock
      // now runs off the track's suspension.
      const manifest = await getCaseManifest(db, { userId: parentId, caseId, asOf });
      if (!manifest.ok) throw new Error("no manifest");
      expect(manifest.data.flags.map((f) => f.key)).toEqual(expect.arrayContaining(open));
      expect(manifest.data.collections.find((c) => c.name === "suspensions")?.items).toEqual([
        expect.objectContaining({ key: suspension, fields: expect.objectContaining({ startedOn: "2025-09-25" }) }),
      ]);
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  }, 60_000);
});
