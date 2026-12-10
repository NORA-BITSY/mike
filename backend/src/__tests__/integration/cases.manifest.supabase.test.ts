import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Db } from "../../lib/supabase";
import {
  acceptCaseInvitation,
  classifyCaseDocument,
  createCase,
  getCaseManifest,
  inviteToCase,
  recordCaseFact,
  recordCaseRequest,
  recordCaseRequirement,
  resolveCaseFlag,
  respondToCaseEntry,
} from "../../modules/cases/cases.service";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// src/__tests__/sql/nora-case-manifest.isolation.sql proves the database
// rules on their own. This drives phase 3 through PostgREST with the service
// role, the way the API does: a new Wisconsin case shows what it is missing,
// a stated fact turns documents and clocks on, a typed filing satisfies its
// entry, a disagreement between sides becomes a contradictory flag, a
// resolution with a reason clears a flag until another side disputes it, and
// both sides get the same flags.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

const maybeDescribe = url && serviceKey ? describe : describe.skip;

maybeDescribe("case manifest and flags against a real stack", () => {
  it("computes the same flags for both sides from the shared record", async () => {
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const parentEmail = `parent-${suffix}@example.com`;
    const workerEmail = `worker-${suffix}@example.com`;
    const userIds: string[] = [];
    let caseId = "";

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

      // A brand-new case: the pack applies, and nothing is asked for yet
      // except the items every case carries.
      const fresh = await getCaseManifest(db, { userId: parentId, caseId, asOf: "2026-12-10" });
      if (!fresh.ok) throw new Error(`no manifest: ${JSON.stringify(fresh)}`);
      expect(fresh.data.pack).toMatchObject({ id: "us-wi-chips", version: "0.1.0" });
      expect(fresh.data.flags.filter((f) => f.type === "missing")).toEqual([]);

      const invited = await inviteToCase(db, {
        ...parent,
        caseId,
        body: { email: workerEmail, role: "staff", new_side: { kind: "agency", label: "Department" } },
      });
      if (!invited.ok) throw new Error("not invited");
      const joined = await acceptCaseInvitation(db, { ...worker, invitationId: invited.data.id });
      if (!joined.ok) throw new Error("not joined");

      for (const [fact, value] of [
        ["removedBeforeDisposition", true],
        ["petitionFiled", true],
        ["removedFromHome", true],
        ["removedOn", "2024-03-01"],
      ] as const) {
        const stated = await recordCaseFact(db, { ...parent, caseId, body: { visibility: "shared", fact, value } });
        if (!stated.ok) throw new Error(`fact not stated: ${JSON.stringify(stated)}`);
      }
      // The department says the removal was on a different day.
      const otherDate = await recordCaseFact(db, {
        ...worker,
        caseId,
        body: { visibility: "shared", fact: "removedOn", value: "2024-03-04", detail: "Per the TPC request" },
      });
      expect(otherDate.ok).toBe(true);
      const badValue = await recordCaseFact(db, { ...worker, caseId, body: { visibility: "shared", fact: "removedOn", value: "March" } });
      expect(badValue).toMatchObject({ ok: false, kind: "validation" });

      // A requirement with no standard or verifier is unclear.
      const requirement = await recordCaseRequirement(db, {
        ...worker,
        caseId,
        body: {
          visibility: "shared",
          basis: "case_plan",
          category: "service",
          terms: { action: "Attend parenting classes", obligor_kind: "parent", due: { kind: "date", on: "2024-09-01" } },
        },
      });
      if (!requirement.ok) throw new Error("requirement not recorded");

      // File the petition and say what it is; the department confirms.
      const docId = crypto.randomUUID();
      const versionId = crypto.randomUUID();
      const inserted = await admin.from("documents").insert({ id: docId, user_id: parentId, status: "processing", library_kind: "file" });
      if (inserted.error) throw inserted.error;
      const version = await admin.from("document_versions").insert({
        id: versionId,
        document_id: docId,
        storage_path: `documents/${parentId}/${docId}/petition.pdf`,
        source: "upload",
        version_number: 1,
        filename: "petition.pdf",
        file_type: "pdf",
        content_sha256: "a".repeat(64),
      });
      if (version.error) throw version.error;
      const ready = await admin.from("documents").update({ current_version_id: versionId, status: "ready" }).eq("id", docId);
      if (ready.error) throw ready.error;
      const filed = await admin.rpc("nora_file_case_document", {
        p_case_id: caseId,
        p_user_id: parentId,
        p_document_id: docId,
        p_visibility: "shared",
        p_title: "Petition",
        p_filed_on: "2024-03-05",
        p_source: "upload",
        p_source_ref: null,
      });
      if (filed.error) throw filed.error;
      const caseDocumentId = filed.data as string;

      const perItemWithoutItem = await classifyCaseDocument(db, {
        ...parent,
        caseId,
        caseDocumentId,
        body: { visibility: "shared", document_type_id: "service_referral" },
      });
      expect(perItemWithoutItem).toMatchObject({ ok: false, kind: "validation" });
      const typed = await classifyCaseDocument(db, {
        ...parent,
        caseId,
        caseDocumentId,
        body: { visibility: "shared", document_type_id: "chips_petition" },
      });
      if (!typed.ok) throw new Error(`not typed: ${JSON.stringify(typed)}`);
      expect((await respondToCaseEntry(db, { ...worker, caseId, entryId: typed.data.entry_id, body: { response: "confirm" } })).ok).toBe(true);

      // The father says the notice of rights does not apply; the department
      // has not answered, so it is applied.
      const resolved = await resolveCaseFlag(db, {
        ...parent,
        caseId,
        body: {
          visibility: "shared",
          flag_key: "missing:document:notice_of_rights",
          state: "not_applicable",
          reason: "Rights were read on the record at the custody hearing.",
        },
      });
      if (!resolved.ok) throw new Error("not resolved");
      const request = await recordCaseRequest(db, {
        ...parent,
        caseId,
        body: { visibility: "shared", title: "ICPC record", sent_on: "2024-10-01", to_side_id: joined.data.side_id },
      });
      expect(request.ok).toBe(true);

      const asParent = await getCaseManifest(db, { userId: parentId, caseId, asOf: "2026-12-10" });
      const asWorker = await getCaseManifest(db, { userId: workerId, caseId, asOf: "2026-12-10" });
      if (!asParent.ok || !asWorker.ok) throw new Error("no manifest");
      const keys = (m: typeof asParent.data) => m.flags.filter((f) => f.state === "open").map((f) => f.key).sort();
      expect(keys(asParent.data)).toEqual(keys(asWorker.data));

      const open = keys(asParent.data);
      expect(open).toContain("missing:document:tpc_order");
      expect(open).toContain("missing:document:gal_appointment_order");
      expect(open).not.toContain("missing:document:chips_petition");
      expect(open).not.toContain("missing:document:notice_of_rights");
      expect(open).toContain(`missing:document:service_referral:${requirement.data.requirement_id}`);
      expect(open).toContain(`unclear:requirement:${requirement.data.requirement_id}`);
      expect(open).toContain(`clock:requirement:${requirement.data.requirement_id}`);
      expect(open).toContain("contradictory:fact:removedOn");
      expect(open).toContain(`pending:request:${request.ok ? request.data.entry_id : ""}`);
      expect(asParent.data.documents.find((d) => d.documentTypeId === "chips_petition")).toMatchObject({
        present: true,
        confirmed: true,
        case_document_ids: [caseDocumentId],
      });

      // The department disputes the resolution: the flag opens again.
      expect(
        (await respondToCaseEntry(db, {
          ...worker,
          caseId,
          entryId: resolved.data.entry_id,
          body: { response: "dispute", text: "No written notice was given." },
        })).ok,
      ).toBe(true);
      const after = await getCaseManifest(db, { userId: workerId, caseId, asOf: "2026-12-10" });
      if (!after.ok) throw new Error("no manifest");
      expect(after.data.flags.find((f) => f.key === "missing:document:notice_of_rights")).toMatchObject({
        state: "open",
        resolution_entry_ids: [resolved.data.entry_id],
      });
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  }, 60_000);
});
