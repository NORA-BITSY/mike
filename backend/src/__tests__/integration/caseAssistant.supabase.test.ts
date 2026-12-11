import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { NormalizedToolResult } from "../../lib/llm";
import type { Db } from "../../lib/supabase";
import {
  CASE_ASSISTANT_READS,
  caseAssistantLimits,
  caseReaderFor,
  getAssistantState,
  runAssistantTurn,
  type CaseAssistantDeps,
  type CaseAssistantModel,
} from "../../modules/case-assistant/caseAssistant.service";
import {
  acceptCaseInvitation,
  createCase,
  inviteToCase,
  recordCaseOrder,
  recordCaseRequest,
  removeCaseMember,
} from "../../modules/cases/cases.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// The two-sided leak test for the case assistant. Two sides of one case each
// record something only their side may see. A fake model, standing in for a
// NORA model, calls every read tool the assistant has, through the real
// reader and the real cases module, and keeps everything it was handed. One
// side's private records must never reach the other side's model, and one
// person's conversation must never reach anyone else. Made-up people and
// records only.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

const READ_PARAMS: Record<string, Record<string, unknown>> = {
  search_documents: { query: "order" },
  safety_check: { text: "A short draft." },
};

/** Calls every read tool once and keeps every result it is handed. */
function everythingModel(): { model: CaseAssistantModel; handed: () => string } {
  const results: NormalizedToolResult[] = [];
  const inputs: string[] = [];
  return {
    handed: () => [...inputs, ...results.map((r) => r.content)].join("\n"),
    model: {
      id: "nora-quick",
      available: () => true,
      async run(input) {
        inputs.push(input.system, JSON.stringify(input.messages));
        // In batches, so the per-turn tool limit is not what stops a read.
        const calls = CASE_ASSISTANT_READS.map((name, i) => ({ id: `c${i}`, name, input: READ_PARAMS[name] ?? {} }));
        for (let i = 0; i < calls.length; i += 4) results.push(...(await input.runTools(calls.slice(i, i + 4))));
        return { text: JSON.stringify({ blocks: [{ kind: "note", text: "Read everything." }] }), usage: { inputTokens: 1, outputTokens: 1 } };
      },
    },
  };
}

function depsFor(db: Db, userId: string, caseId: string, model: CaseAssistantModel): CaseAssistantDeps {
  return {
    model,
    reader: () => caseReaderFor(db, userId, caseId),
    limits: caseAssistantLimits({ NORA_ASSISTANT_TOOL_CALLS_PER_TURN: "40" }),
  };
}

maybeDescribe("case assistant across two sides of a real stack", () => {
  it("never hands one side's private records, or one person's conversation, to anyone else", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const emails = [`tenant-${suffix}@example.com`, `office-${suffix}@example.com`, `helper-${suffix}@example.com`];
    const userIds: string[] = [];
    let caseId = "";

    try {
      for (const email of emails) {
        const created = await admin.auth.admin.createUser({ email, password: "StackTest1!", email_confirm: true });
        if (created.error || !created.data.user) throw created.error ?? new Error("no user");
        userIds.push(created.data.user.id);
      }
      const [tenantId, officeId, helperId] = userIds;
      const tenant = { userId: tenantId, userEmail: emails[0] };
      const office = { userId: officeId, userEmail: emails[1] };
      const helper = { userId: helperId, userEmail: emails[2] };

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
      const toOffice = await inviteToCase(db, {
        ...tenant,
        caseId,
        body: { email: emails[1], role: "staff", new_side: { kind: "agency", label: "Housing office" } },
      });
      if (!toOffice.ok) throw new Error("office not invited");
      if (!(await acceptCaseInvitation(db, { ...office, invitationId: toOffice.data.id })).ok) throw new Error("office not joined");
      const toHelper = await inviteToCase(db, { ...tenant, caseId, body: { email: emails[2], role: "advocate" } });
      if (!toHelper.ok) throw new Error("helper not invited");
      if (!(await acceptCaseInvitation(db, { ...helper, invitationId: toHelper.data.id })).ok) throw new Error("helper not joined");

      const order = (who: typeof tenant, visibility: "side" | "shared", title: string) =>
        recordCaseOrder(db, {
          ...who,
          caseId,
          body: { visibility, order_kind: "other", title, signed_on: "2026-01-05", clauses: [{ clause_key: "1", text: `${title} clause` }] },
        });
      const marks = {
        shared: `SHARED-ORDER-${suffix}`,
        tenantPrivate: `TENANT-PRIVATE-${suffix}`,
        officePrivate: `OFFICE-PRIVATE-${suffix}`,
        officeRequest: `OFFICE-REQUEST-${suffix}`,
      };
      for (const recorded of [
        await order(tenant, "shared", marks.shared),
        await order(tenant, "side", marks.tenantPrivate),
        await order(office, "side", marks.officePrivate),
        await recordCaseRequest(db, { ...office, caseId, body: { visibility: "side", title: marks.officeRequest, sent_on: "2026-01-06" } }),
      ]) {
        if (!recorded.ok) throw new Error(`not recorded: ${JSON.stringify(recorded)}`);
      }

      // The tenant's model sees the shared order and the tenant side's own,
      // and nothing the office kept to its side.
      const tenantModel = everythingModel();
      const tenantTurn = await runAssistantTurn(
        db,
        { ...tenant, caseId, text: `TENANT-QUESTION-${suffix}` },
        depsFor(db, tenantId, caseId, tenantModel.model),
      );
      expect(tenantTurn).toMatchObject({ ok: true, data: { mode: "model" } });
      const tenantSaw = tenantModel.handed();
      expect(tenantSaw).toContain(marks.shared);
      expect(tenantSaw).toContain(marks.tenantPrivate);
      expect(tenantSaw).not.toContain(marks.officePrivate);
      expect(tenantSaw).not.toContain(marks.officeRequest);

      // And the other way round.
      const officeModel = everythingModel();
      const officeTurn = await runAssistantTurn(
        db,
        { ...office, caseId, text: `OFFICE-QUESTION-${suffix}` },
        depsFor(db, officeId, caseId, officeModel.model),
      );
      expect(officeTurn).toMatchObject({ ok: true, data: { mode: "model" } });
      const officeSaw = officeModel.handed();
      expect(officeSaw).toContain(marks.shared);
      expect(officeSaw).toContain(marks.officePrivate);
      expect(officeSaw).not.toContain(marks.tenantPrivate);
      // Neither model is handed the other person's question.
      expect(officeSaw).not.toContain(`TENANT-QUESTION-${suffix}`);

      // Conversations are each person's own, even on the same side.
      const helperModel = everythingModel();
      await runAssistantTurn(db, { ...helper, caseId, text: `HELPER-QUESTION-${suffix}` }, depsFor(db, helperId, caseId, helperModel.model));
      expect(helperModel.handed()).not.toContain(`TENANT-QUESTION-${suffix}`);
      for (const [who, own, others] of [
        [tenantId, "TENANT", ["OFFICE", "HELPER"]],
        [officeId, "OFFICE", ["TENANT", "HELPER"]],
        [helperId, "HELPER", ["TENANT", "OFFICE"]],
      ] as const) {
        const state = await getAssistantState(db, { userId: who, caseId }, depsFor(db, who, caseId, everythingModel().model));
        if (!state.ok) throw new Error("no state");
        const thread = JSON.stringify(state.data.messages);
        expect(thread).toContain(`${own}-QUESTION-${suffix}`);
        for (const other of others) expect(thread).not.toContain(`${other}-QUESTION-${suffix}`);
      }

      // Removing the helper deletes the helper's conversation.
      const member = await admin.from("nora_case_members").select("id").eq("case_id", caseId).eq("user_id", helperId).single();
      if (member.error) throw member.error;
      const removed = await removeCaseMember(db, { ...tenant, caseId, memberId: member.data.id });
      if (!removed.ok) throw new Error(`helper not removed: ${JSON.stringify(removed)}`);
      const left = await admin.from("nora_case_assistant_messages").select("id").eq("case_id", caseId).eq("user_id", helperId);
      expect(left.error).toBeNull();
      expect(left.data).toEqual([]);
      const kept = await admin.from("nora_case_assistant_messages").select("id").eq("case_id", caseId).eq("user_id", tenantId);
      expect(kept.data?.length).toBe(2);

      // A person off the case gets nothing, before any model call.
      const outsider = everythingModel();
      const refused = await runAssistantTurn(db, { ...helper, caseId, text: "anything" }, depsFor(db, helperId, caseId, outsider.model));
      expect(refused.ok).toBe(false);
      expect(outsider.handed()).toBe("");
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  }, 60_000);
});
