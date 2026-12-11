import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import {
  INFERENCE_LIMIT,
  acceptCaseInvitation,
  createCase,
  getCaseBoard,
  getCaseRequestGaps,
  inviteToCase,
  recordCaseRequest,
  recordCaseRequestReceipt,
  recordCaseRequirement,
  respondToCaseEntry,
} from "../../modules/cases/cases.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// src/__tests__/sql/nora-case-request-gaps.isolation.sql proves the database
// rules on their own. This drives the feature through PostgREST with the
// service role, the way the API does: a tenant asks the other side for two
// kinds of record, one comes back, the other side's account of what it sent
// is disputed and stops counting, and each side sees gaps only for its own
// requests. Made-up people and records only.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("records request gaps against a real stack", () => {
  it("compares what was asked for with what came back, per side", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenantEmail = `tenant-${suffix}@example.com`;
    const officeEmail = `office-${suffix}@example.com`;
    const userIds: string[] = [];
    let caseId = "";

    try {
      for (const email of [tenantEmail, officeEmail]) {
        const created = await admin.auth.admin.createUser({ email, password: "StackTest1!", email_confirm: true });
        if (created.error || !created.data.user) throw created.error ?? new Error("no user");
        userIds.push(created.data.user.id);
      }
      const [tenantId, officeId] = userIds;
      const tenant = { userId: tenantId, userEmail: tenantEmail };
      const office = { userId: officeId, userEmail: officeEmail };

      const opened = await createCase(db, {
        ...tenant,
        body: {
          title: `Tenant v. Example Housing ${suffix}`,
          jurisdiction: "us-wi",
          case_type: "general_civil",
          side_kind: "parent",
          side_label: "Tenant",
          role: "party",
        },
      });
      if (!opened.ok) throw new Error(`case not opened: ${JSON.stringify(opened)}`);
      caseId = opened.data.case_id;
      const invited = await inviteToCase(db, {
        ...tenant,
        caseId,
        body: { email: officeEmail, role: "staff", new_side: { kind: "agency", label: "Housing office" } },
      });
      if (!invited.ok) throw new Error("not invited");
      const joined = await acceptCaseInvitation(db, { ...office, invitationId: invited.data.id });
      if (!joined.ok) throw new Error("not joined");

      const asked = await recordCaseRequest(db, {
        ...tenant,
        caseId,
        body: {
          visibility: "shared",
          title: "Records request",
          sent_on: "2026-01-10",
          expected: [{ label: "Rent ledger" }, { label: "Inspection reports" }],
        },
      });
      if (!asked.ok) throw new Error(`request not recorded: ${JSON.stringify(asked)}`);

      const before = await getCaseRequestGaps(db, { userId: tenantId, caseId });
      if (!before.ok) throw new Error("no report");
      expect(before.data.inference_limit).toBe(INFERENCE_LIMIT);
      expect(before.data.requests).toHaveLength(1);
      expect(before.data.requests[0]).toMatchObject({ status: "nothing_recorded" });

      const got = await recordCaseRequestReceipt(db, {
        ...tenant,
        caseId,
        requestEntryId: asked.data.entry_id,
        body: { visibility: "shared", received_on: "2026-02-03", completeness: "said_complete", items: [{ category: "rent_ledger" }] },
      });
      if (!got.ok) throw new Error(`receipt not recorded: ${JSON.stringify(got)}`);
      const sent = await recordCaseRequestReceipt(db, {
        ...office,
        caseId,
        requestEntryId: asked.data.entry_id,
        body: { visibility: "shared", received_on: "2026-02-02", items: [{ category: "Inspection reports" }] },
      });
      if (!sent.ok) throw new Error(`office receipt not recorded: ${JSON.stringify(sent)}`);

      const both = await getCaseRequestGaps(db, { userId: tenantId, caseId });
      if (!both.ok) throw new Error("no report");
      expect(both.data.requests[0]).toMatchObject({ status: "all_expected_seen", missing: [] });

      const disputed = await respondToCaseEntry(db, {
        ...tenant,
        caseId,
        entryId: sent.data.entry_id,
        body: { response: "dispute", text: "No inspection reports arrived" },
      });
      if (!disputed.ok) throw new Error(`not disputed: ${JSON.stringify(disputed)}`);
      const after = await getCaseRequestGaps(db, { userId: tenantId, caseId });
      if (!after.ok) throw new Error("no report");
      expect(after.data.requests[0].status).toBe("gaps");
      expect(after.data.requests[0].missing.map((item) => item.category)).toEqual(["inspection_reports"]);

      // The office sees no gaps for a request it did not make.
      const theirs = await getCaseRequestGaps(db, { userId: officeId, caseId });
      if (!theirs.ok) throw new Error("no report");
      expect(theirs.data.requests).toEqual([]);

      // A receipt for a request nobody made is refused.
      const stray = await recordCaseRequestReceipt(db, {
        ...tenant,
        caseId,
        requestEntryId: crypto.randomUUID(),
        body: { visibility: "shared", received_on: "2026-02-03", items: [] },
      });
      expect(stray.ok).toBe(false);

      // Requirement details ride in the terms and show what is not yet said.
      const requirement = await recordCaseRequirement(db, {
        ...office,
        caseId,
        body: {
          visibility: "shared",
          basis: "agreement",
          category: "service",
          terms: {
            action: "Repair the heating",
            obligor_kind: "agency",
            standard: "Heat at 68F in every room",
            control: "obligor",
            implementation_owner: "Maintenance contractor",
          },
        },
      });
      if (!requirement.ok) throw new Error(`requirement not recorded: ${JSON.stringify(requirement)}`);
      const board = await getCaseBoard(db, { userId: tenantId, caseId });
      if (!board.ok) throw new Error("no board");
      const row = board.data.requirements.find((r) => r.terms.body.action === "Repair the heating");
      expect(row?.terms.body).toMatchObject({ control: "obligor", implementation_owner: "Maintenance contractor" });
      expect(row?.detail_gaps.map((gap) => gap.code)).toEqual(["authority_not_recorded", "completion_proof_not_defined"]);
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  }, 60_000);
});
