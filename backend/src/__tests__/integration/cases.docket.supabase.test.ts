import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { DbJob } from "../../lib/dbq/types";
import type { Db } from "../../lib/supabase";

// Gated: runs only against a real (local) Supabase stack, like the other
// *.supabase.test.ts files. See scripts/test-stack.sh.
//
// Drives phase 5 through PostgREST with the service role, the way the API
// and the worker do: a side files a fictional three-filing bundle, the load
// job files its parts and proposes what each is and what it says as private
// entries, a second load proposes nothing twice, the other side sees none of
// it, and adopting a proposal shares it and withdraws the proposal. File
// storage is replaced by memory: the stack under test is the database.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const maybeDescribe = url && serviceKey ? describe : describe.skip;

const files = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/storage")>();
  const { readFile } = await import("node:fs/promises");
  return {
    ...actual,
    downloadFile: async (key: string) => {
      const buf = files.get(key);
      return buf ? (buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer) : null;
    },
    uploadFileFromPath: async (key: string, filePath: string) => {
      files.set(key, await readFile(filePath));
    },
  };
});

const BUNDLE = readFileSync(join(__dirname, "..", "..", "lib", "docket", "__tests__", "fixtures", "fictional-bundle.pdf"));

type Entry = { id: string; kind: string; visibility: string; side_id: string; body: Record<string, unknown>; withdrawn_at: string | null };

maybeDescribe("docket loading against a real stack", () => {
  it("files the parts of a bundle and proposes privately what each is", async () => {
    const { createCase, inviteToCase, acceptCaseInvitation, fileCaseDocument, analyzeCaseDocument, handleCaseDocketLoad, adoptCaseProposal, listCaseProposals } =
      await import("../../modules/cases/cases.service");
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
      const invited = await inviteToCase(db, {
        ...parent,
        caseId,
        body: { email: workerEmail, role: "staff", new_side: { kind: "agency", label: "Department" } },
      });
      if (!invited.ok) throw new Error("not invited");
      const joined = await acceptCaseInvitation(db, { ...worker, invitationId: invited.data.id });
      if (!joined.ok) throw new Error("not joined");

      // The father uploads the bundle and files it, shared.
      const docId = crypto.randomUUID();
      const versionId = crypto.randomUUID();
      const key = `documents/${parentId}/${docId}/source.pdf`;
      files.set(key, BUNDLE);
      const inserted = await admin.from("documents").insert({ id: docId, user_id: parentId, status: "processing", library_kind: "file" });
      if (inserted.error) throw inserted.error;
      const version = await admin.from("document_versions").insert({
        id: versionId,
        document_id: docId,
        storage_path: key,
        pdf_storage_path: key,
        source: "upload",
        version_number: 1,
        filename: "bundle.pdf",
        file_type: "pdf",
        page_count: 4,
        content_sha256: crypto.createHash("sha256").update(BUNDLE).digest("hex"),
      });
      if (version.error) throw version.error;
      const ready = await admin.from("documents").update({ current_version_id: versionId, status: "ready" }).eq("id", docId);
      if (ready.error) throw ready.error;
      const filed = await fileCaseDocument(db, { ...parent, caseId, body: { document_id: docId, visibility: "shared", title: "Agency packet" } });
      if (!filed.ok) throw new Error(`not filed: ${JSON.stringify(filed)}`);
      const bundleId = filed.data.id;

      // The analysis is computed, not stored, and either side may read it.
      const analysis = await analyzeCaseDocument(db, { userId: workerId, caseId, caseDocumentId: bundleId });
      if (!analysis.ok) throw new Error(`no analysis: ${JSON.stringify(analysis)}`);
      expect(analysis.data.segments.map((s) => [s.first_page, s.last_page, s.document_type_id, s.proposable])).toEqual([
        [1, 1, "notice_of_hearing", true],
        [2, 3, "tpc_order", true],
        [4, 4, "permanency_hearing_order", false],
      ]);

      const job = (id: string): DbJob => ({
        id,
        kind: "case.docket_load",
        payload: { caseId, userId: parentId, caseDocumentId: bundleId },
        status: "running",
        attempts: 1,
        max_attempts: 3,
        run_at: new Date().toISOString(),
        claimed_at: null,
        finished_at: null,
        last_error: null,
        dedupe_key: null,
        result: null,
        created_at: new Date().toISOString(),
      });
      const first = await handleCaseDocketLoad(db, job(crypto.randomUUID()));
      expect(first).toMatchObject({ outcome: "loaded", segments: 3, parts_filed: 3, unsigned_orders: 1 });
      expect(first.types_proposed).toBe(2);
      expect(first.facts_proposed as number).toBeGreaterThanOrEqual(5);

      const docs = await admin.rpc("nora_case_documents_for", { p_case_id: caseId, p_user_id: parentId });
      const parts = ((docs.data ?? []) as Array<{ source: string; source_ref: string; visibility: string; page_count: number }>).filter(
        (d) => d.source === "split",
      );
      expect(parts.map((p) => [p.source_ref, p.visibility, p.page_count]).sort()).toEqual([
        [`${bundleId}#pages=1-1`, "shared", 1],
        [`${bundleId}#pages=2-3`, "shared", 2],
        [`${bundleId}#pages=4-4`, "shared", 1],
      ]);

      // Run again: nothing is filed or proposed twice.
      const second = await handleCaseDocketLoad(db, job(crypto.randomUUID()));
      expect(second).toMatchObject({ parts_filed: 0, types_proposed: 0, facts_proposed: 0 });

      const asParent = (await admin.rpc("nora_case_entries_for", { p_case_id: caseId, p_user_id: parentId })).data as Entry[];
      const asWorker = (await admin.rpc("nora_case_entries_for", { p_case_id: caseId, p_user_id: workerId })).data as Entry[];
      const proposals = asParent.filter((e) => "proposed" in e.body);
      expect(proposals.length).toBe((first.types_proposed as number) + (first.facts_proposed as number));
      expect(proposals.every((e) => e.visibility === "side")).toBe(true);
      expect(asWorker.filter((e) => "proposed" in e.body)).toEqual([]);
      const custody = proposals.find((e) => e.kind === "case_fact" && e.body.fact === "custodyDecisionAt");
      expect(custody?.body).toMatchObject({
        value: "2099-03-01",
        evidence: [expect.objectContaining({ page: 1 })],
        proposed: expect.objectContaining({ by: "docket_load", extractor: "wi.jd1711" }),
      });

      const listed = await listCaseProposals(db, { userId: parentId, caseId });
      if (!listed.ok) throw new Error("no proposals");
      expect(listed.data.proposals).toHaveLength(proposals.length);
      expect(listed.data.proposals.find((p) => p.entry_id === custody!.id)).toMatchObject({
        page: 1,
        document_title: "Agency packet (pages 2-3)",
        method: "wi.jd1711",
      });
      const workerList = await listCaseProposals(db, { userId: workerId, caseId });
      expect(workerList.ok && workerList.data.proposals).toEqual([]);

      // A proposal cannot be written as shared, or as another kind.
      const forged = await admin.rpc("nora_add_case_entry", {
        p_case_id: caseId,
        p_user_id: parentId,
        p_visibility: "shared",
        p_kind: "case_fact",
        p_body: { fact: "removedFromHome", value: true, proposed: { by: "docket_load", case_document_id: bundleId } },
        p_supersedes_id: null,
      });
      expect(forged.error?.code).toBe("23514");

      // The other side cannot adopt it; the father can, once.
      expect(await adoptCaseProposal(db, { ...worker, caseId, entryId: custody!.id })).toMatchObject({ ok: false, kind: "not_found" });
      const adopted = await adoptCaseProposal(db, { ...parent, caseId, entryId: custody!.id });
      if (!adopted.ok) throw new Error(`not adopted: ${JSON.stringify(adopted)}`);
      expect((await adoptCaseProposal(db, { ...parent, caseId, entryId: custody!.id })).ok).toBe(false);
      const seen = (await admin.rpc("nora_case_entries_for", { p_case_id: caseId, p_user_id: workerId })).data as Entry[];
      const shared = seen.find((e) => e.id === adopted.data.entry_id);
      expect(shared).toMatchObject({ kind: "case_fact", visibility: "shared", body: expect.objectContaining({ value: "2099-03-01", adopted_from: custody!.id }) });
      expect("proposed" in shared!.body).toBe(false);
      const after = (await admin.rpc("nora_case_entries_for", { p_case_id: caseId, p_user_id: parentId })).data as Entry[];
      expect(after.find((e) => e.id === custody!.id)?.withdrawn_at).not.toBeNull();
      const remaining = await listCaseProposals(db, { userId: parentId, caseId });
      expect(remaining.ok && remaining.data.proposals.some((p) => p.entry_id === custody!.id)).toBe(false);

      // Adopting a document type shares the type of the part.
      const typeProposal = proposals.find((e) => e.kind === "document_type" && e.body.document_type_id === "tpc_order")!;
      const typed = await adoptCaseProposal(db, { ...parent, caseId, entryId: typeProposal.id });
      if (!typed.ok) throw new Error(`type not adopted: ${JSON.stringify(typed)}`);
      const types = (await admin.rpc("nora_case_document_types_for", { p_case_id: caseId, p_user_id: workerId })).data as Array<{
        entry_id: string;
        document_type_id: string;
      }>;
      expect(types.map((t) => [t.entry_id, t.document_type_id])).toEqual([[typed.data.entry_id, "tpc_order"]]);
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  }, 60_000);
});
