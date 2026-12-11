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
// Ingestion hygiene through PostgREST with the service role: both sides
// file the same fictional bundle, the search index job stores passages,
// page signatures and its input hash, a second run does no work, enrichment
// records its own input hash, and each side sees the pair as the same file.
// The embedding model is off. File storage is replaced by memory.
const url = process.env.SUPABASE_TEST_URL;
const serviceKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;
const maybeDescribe = url && serviceKey ? describe : describe.skip;

const files = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/storage")>();
  return {
    ...actual,
    downloadFile: async (key: string) => {
      const buf = files.get(key);
      return buf ? (buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer) : null;
    },
  };
});

const BUNDLE = readFileSync(join(__dirname, "..", "..", "lib", "docket", "__tests__", "fixtures", "fictional-bundle.pdf"));

maybeDescribe("ingestion hygiene against a real stack", () => {
  it("indexes once, skips unchanged inputs, and finds the same file on both sides", async () => {
    vi.stubEnv("NORA_SEARCH_EMBEDDINGS", "off");
    const svc = await import("../../modules/cases/cases.service");
    const admin = createClient(url!, serviceKey!, { auth: { persistSession: false } });
    const db = admin as unknown as Db;
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const emails = [`parent-${suffix}@example.com`, `worker-${suffix}@example.com`];
    const userIds: string[] = [];
    let caseId = "";
    try {
      for (const email of emails) {
        const created = await admin.auth.admin.createUser({ email, password: "StackTest1!", email_confirm: true });
        if (created.error || !created.data.user) throw created.error ?? new Error("no user");
        userIds.push(created.data.user.id);
      }
      const [parentId, workerId] = userIds;
      const opened = await svc.createCase(db, {
        userId: parentId,
        userEmail: emails[0],
        body: { title: `In re ${suffix}`, jurisdiction: "us-wi", case_type: "chips", side_kind: "parent", side_label: "Parent", role: "party" },
      });
      if (!opened.ok) throw new Error(`case not opened: ${JSON.stringify(opened)}`);
      caseId = opened.data.case_id;
      const invited = await svc.inviteToCase(db, {
        userId: parentId,
        userEmail: emails[0],
        caseId,
        body: { email: emails[1], role: "staff", new_side: { kind: "agency", label: "Department" } },
      });
      if (!invited.ok) throw new Error("not invited");
      const joined = await svc.acceptCaseInvitation(db, { userId: workerId, userEmail: emails[1], invitationId: invited.data.id });
      if (!joined.ok) throw new Error("not joined");

      const fileAs = async (userId: string, email: string, title: string) => {
        const docId = crypto.randomUUID();
        const versionId = crypto.randomUUID();
        const key = `documents/${userId}/${docId}/source.pdf`;
        files.set(key, BUNDLE);
        const ins = await admin.from("documents").insert({ id: docId, user_id: userId, status: "processing", library_kind: "file" });
        if (ins.error) throw ins.error;
        const ver = await admin.from("document_versions").insert({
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
        if (ver.error) throw ver.error;
        const ready = await admin.from("documents").update({ current_version_id: versionId, status: "ready" }).eq("id", docId);
        if (ready.error) throw ready.error;
        const filed = await svc.fileCaseDocument(db, { userId, userEmail: email, caseId, body: { document_id: docId, visibility: "shared", title } });
        if (!filed.ok) throw new Error(`not filed: ${JSON.stringify(filed)}`);
        return filed.data.id as string;
      };
      const parentDoc = await fileAs(parentId, emails[0], "Packet (parent's copy)");
      const workerDoc = await fileAs(workerId, emails[1], "Packet (department's copy)");

      const job = (kind: string, payload: Record<string, unknown>): DbJob =>
        ({ id: crypto.randomUUID(), kind, payload, attempts: 0, max_attempts: 3 }) as unknown as DbJob;

      for (const id of [parentDoc, workerDoc]) {
        expect(await svc.handleCaseSearchIndex(db, job("case.search_index", { caseId, caseDocumentId: id }))).toMatchObject({
          outcome: "indexed",
          pages: 4,
        });
      }
      const { data: idx } = await admin
        .from("nora_case_document_search_index")
        .select("case_document_id, input_hash, status")
        .in("case_document_id", [parentDoc, workerDoc]);
      expect(idx).toHaveLength(2);
      for (const row of idx ?? []) expect(row.input_hash).toMatch(/^[0-9a-f]{64}$/);
      const { data: sigs } = await admin
        .from("nora_case_document_signatures")
        .select("case_document_id, page_count, pages")
        .eq("case_document_id", parentDoc)
        .single();
      expect(sigs?.page_count).toBe(4);
      expect((sigs?.pages as unknown[]).length).toBe(4);

      // Same file, same settings: no work.
      expect(await svc.handleCaseSearchIndex(db, job("case.search_index", { caseId, caseDocumentId: parentDoc }))).toEqual({
        outcome: "unchanged",
      });

      // Enrichment keeps its own input hash and skips a second run.
      const enrich = job("case.enrich", { caseId, caseDocumentId: parentDoc });
      expect(await svc.handleCaseEnrich(db, enrich)).toMatchObject({ outcome: "enriched" });
      expect(await svc.handleCaseEnrich(db, job("case.enrich", { caseId, caseDocumentId: parentDoc }))).toEqual({
        outcome: "unchanged",
      });
      const { data: passes } = await admin
        .from("nora_case_document_enrichment_index")
        .select("input_hash")
        .eq("case_document_id", parentDoc)
        .eq("source", "rules")
        .single();
      expect(passes?.input_hash).toMatch(/^[0-9a-f]{64}$/);

      for (const userId of [parentId, workerId]) {
        const dup = await svc.getCaseDuplicates(db, { userId, caseId });
        if (!dup.ok) throw new Error(JSON.stringify(dup));
        expect(dup.data).toMatchObject({ documents: 2, signed: 2 });
        expect(dup.data.findings).toEqual([{ kind: "same_bytes", documents: [parentDoc, workerDoc].sort() }]);
      }

      // An outsider gets nothing.
      expect(await svc.getCaseDuplicates(db, { userId: crypto.randomUUID(), caseId })).toMatchObject({ ok: false });
    } finally {
      if (caseId) await admin.from("nora_cases").delete().eq("id", caseId);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
      vi.unstubAllEnvs();
    }
  }, 60_000);
});
