import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import {
  acceptCaseInvitation,
  addCaseStageClaim,
  createCase,
  getCaseBoard,
  inviteToCase,
  recordCaseOrder,
  recordCaseRequirement,
  respondToCaseEntry,
  reviseCaseOrder,
} from "../../modules/cases/cases.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// src/__tests__/sql/nora-case-requirements.isolation.sql proves the database
// rules on their own. This drives phase 2 through PostgREST with the service
// role, the way the API does: an order recorded by one side and agreed by
// the other becomes operative, a requirement drawn from it is in force, a
// disputed claim shows as disputed to both, a private draft reaches only its
// own side, and deleting the case still takes the whole record with it.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("case orders and requirements against a real stack", () => {
  it("derives the same board for both sides, apart from private drafts", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const parentEmail = `parent-${suffix}@example.com`;
    const workerEmail = `worker-${suffix}@example.com`;
    const userIds: string[] = [];
    let caseId = "";

    try {
      for (const email of [parentEmail, workerEmail]) {
        const created = await admin.auth.admin.createUser({
          email,
          password: "StackTest1!",
          email_confirm: true,
        });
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
      const joined = await acceptCaseInvitation(db, { ...worker, invitationId: invited.data.id });
      if (!joined.ok) throw new Error("not joined");
      const workerSide = joined.data.side_id;

      const order = await recordCaseOrder(db, {
        ...worker,
        caseId,
        body: {
          visibility: "shared",
          order_kind: "dispositional",
          title: "Dispositional order",
          signed_on: "2024-06-01",
          clauses: [
            { clause_key: "1", text: "Complete an AODA assessment." },
            { clause_key: "2", text: "Maintain a safe home." },
          ],
        },
      });
      if (!order.ok) throw new Error(`order not recorded: ${JSON.stringify(order)}`);

      // The father agrees the department's reading of the order.
      expect(
        (await respondToCaseEntry(db, { ...parent, caseId, entryId: order.data.entry_id, body: { response: "confirm" } })).ok,
      ).toBe(true);

      const before = await getCaseBoard(db, { userId: parentId, caseId });
      if (!before.ok) throw new Error("no board");
      const clause = before.data.orders[0].versions[0].clauses.find((c) => c.clause_key === "1");
      expect(before.data.orders[0]).toMatchObject({ operative_version_id: order.data.version_id });
      expect(before.data.orders[0].versions[0].standing).toBe("agreed");

      const requirement = await recordCaseRequirement(db, {
        ...worker,
        caseId,
        body: {
          visibility: "shared",
          basis: "order",
          category: "assessment",
          clause_id: clause!.id,
          terms: { action: "Complete an AODA assessment", obligor_kind: "parent", verifier_side_kind: "agency" },
        },
      });
      if (!requirement.ok) throw new Error("requirement not recorded");
      const requirementId = requirement.data.requirement_id;

      const told = await addCaseStageClaim(db, {
        ...worker,
        caseId,
        requirementId,
        body: { visibility: "shared", stage: "communicated", claim: "met", as_of: "2024-06-01", detail: "Told at the hearing" },
      });
      if (!told.ok) throw new Error("claim not recorded");
      expect(
        (await respondToCaseEntry(db, {
          ...parent,
          caseId,
          entryId: told.data.entry_id,
          body: { response: "dispute", text: "Never told in writing" },
        })).ok,
      ).toBe(true);
      const draft = await addCaseStageClaim(db, {
        ...parent,
        caseId,
        requirementId,
        body: { visibility: "side", stage: "attempted", claim: "met", detail: "Called the provider" },
      });
      expect(draft.ok).toBe(true);

      // A revision that drops clause 1 is recorded but, until agreed, does
      // not take the requirement out of force.
      const revised = await reviseCaseOrder(db, {
        ...worker,
        caseId,
        orderId: order.data.order_id,
        body: {
          visibility: "shared",
          prior_version_id: order.data.version_id,
          clauses: [{ clause_key: "2", text: "Maintain a safe home." }],
        },
      });
      expect(revised.ok).toBe(true);

      const parentBoard = await getCaseBoard(db, { userId: parentId, caseId });
      const workerBoard = await getCaseBoard(db, { userId: workerId, caseId });
      if (!parentBoard.ok || !workerBoard.ok) throw new Error("no board");
      const stateOf = (b: typeof parentBoard, stage: string) =>
        b.ok ? b.data.requirements[0].stages.find((cell) => cell.stage === stage)?.state : null;

      for (const view of [parentBoard, workerBoard]) {
        expect(view.data.requirements).toHaveLength(1);
        expect(view.data.requirements[0].status).toBe("live");
        expect(stateOf(view, "required")).toBe("claimed");
        expect(stateOf(view, "communicated")).toBe("disputed");
        expect(view.data.orders[0].versions.map((v) => v.version_no)).toEqual([1, 2]);
      }
      const attempted = (b: typeof parentBoard) =>
        b.ok ? b.data.requirements[0].stages.find((cell) => cell.stage === "attempted") : null;
      expect(attempted(parentBoard)?.draft_entry_ids).toHaveLength(1);
      expect(attempted(workerBoard)?.draft_entry_ids).toHaveLength(0);
      expect(workerBoard.data.requirements[0].claims.map((c) => c.side_id)).toEqual([workerSide]);

      // Once the father agrees the revision, it is operative and clause 1 is gone.
      const v2 = parentBoard.data.orders[0].versions.find((v) => v.version_no === 2)!;
      await respondToCaseEntry(db, { ...parent, caseId, entryId: v2.entry_id, body: { response: "confirm" } });
      const after = await getCaseBoard(db, { userId: workerId, caseId });
      if (!after.ok) throw new Error("no board");
      expect(after.data.orders[0].operative_version_id).toBe(v2.id);
      expect(after.data.requirements[0].status).toBe("removed_by_order");
    } finally {
      if (caseId) {
        const removed = await admin.from("nora_cases").delete().eq("id", caseId);
        expect(removed.error).toBeNull();
        const left = await admin.from("nora_case_orders").select("id").eq("case_id", caseId);
        expect(left.data ?? []).toEqual([]);
      }
      if (userIds.length) await admin.from("audit_events").delete().in("user_id", userIds);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  });
});
