// Measure case search on a small made-up sample (sample.json beside this
// file): keyword-only against hybrid, and the embedding model's memory.
//
//   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SECRET_KEY=<local demo key> \
//   NORA_SEARCH_EMBEDDINGS=local NORA_EMBEDDING_MODEL_DIR=<models dir> \
//   npx tsx scripts/case-search-eval/run.ts
//
// Local stacks only: it refuses any SUPABASE_URL that is not on this
// machine. It creates a throwaway user and case each run and leaves them.

import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { getEmbedder } from "../../src/lib/search/embeddings";
import { passagesFromPages } from "../../src/lib/search/passages";
import { createServerSupabase } from "../../src/lib/supabase";

type Sample = {
  documents: Array<{ title: string; pages: string[] }>;
  queries: Array<{ q: string; doc: string; page: number; kind: "words" | "meaning" }>;
};

const mb = () => Math.round(process.memoryUsage().rss / 1048576);

async function must<T>(p: PromiseLike<{ data: T; error: unknown }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw error;
  return data;
}

async function main(): Promise<void> {
  const host = new URL(process.env.SUPABASE_URL ?? "http://invalid").hostname;
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error("local stacks only");
  const sample = JSON.parse(await readFile(path.join(__dirname, "sample.json"), "utf8")) as Sample;
  const db = createServerSupabase();

  const rssBefore = mb();
  let t = Date.now();
  const embedder = await getEmbedder();
  const loadMs = Date.now() - t;
  const rssLoaded = mb();
  if (!embedder) console.log("Embedding model is off or did not load: hybrid rows will equal keyword rows.");

  const email = `search-eval-${crypto.randomUUID()}@example.test`;
  const { data: created, error } = await db.auth.admin.createUser({ email, email_confirm: true });
  if (error || !created.user) throw error ?? new Error("no user");
  const user = created.user.id;
  const caseId = await must(
    db.rpc("nora_create_case", {
      p_user_id: user, p_title: "In re R.T. (made up)", p_jurisdiction: "us-wi",
      p_case_number: null, p_side_kind: "parent", p_side_label: "Father", p_role: "party",
    }),
  ) as string;

  let passages = 0;
  let embedMs = 0;
  for (const d of sample.documents) {
    const docId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    await must(db.from("documents").insert({ id: docId, user_id: user, status: "processing", library_kind: "file" }));
    await must(db.from("document_versions").insert({
      id: versionId, document_id: docId, storage_path: `eval/${docId}.pdf`, source: "upload", version_number: 1,
      filename: `${d.title}.pdf`, file_type: "pdf",
      content_sha256: crypto.createHash("sha256").update(docId).digest("hex"),
    }));
    await must(db.from("documents").update({ current_version_id: versionId, status: "ready" }).eq("id", docId));
    const filed = await must(db.rpc("nora_file_case_document", {
      p_case_id: caseId, p_user_id: user, p_document_id: docId, p_visibility: "shared",
      p_title: d.title, p_filed_on: null, p_source: "upload", p_source_ref: null,
    })) as string;
    const sha = (await must(db.from("nora_case_documents").select("content_sha256").eq("id", filed).single()) as { content_sha256: string }).content_sha256;
    const ps = passagesFromPages(d.pages);
    t = Date.now();
    const vectors = embedder ? await embedder.embedPassages(ps.map((p) => p.body)) : null;
    embedMs += Date.now() - t;
    passages += ps.length;
    await must(db.rpc("nora_replace_case_document_passages", {
      p_case_document_id: filed, p_content_sha256: sha, p_status: "indexed",
      p_embedding_model: vectors ? embedder!.model : null, p_error_kind: null,
      p_passages: ps.map((p, i) => ({ page_start: p.pageStart, page_end: p.pageEnd, body: p.body, embedding: vectors ? vectors[i] : null })),
    }));
  }
  const rssIndexed = mb();

  type Score = { hit1: number; hit5: number; rr: number; n: number };
  const blank = (): Score => ({ hit1: 0, hit5: 0, rr: 0, n: 0 });
  const scores: Record<string, Record<string, Score>> = { keyword: {}, hybrid: {} };
  let queryMs = 0;
  for (const mode of ["keyword", "hybrid"] as const) {
    for (const q of sample.queries) {
      let vector: number[] | null = null;
      if (mode === "hybrid" && embedder) {
        t = Date.now();
        vector = await embedder.embedQuery(q.q);
        queryMs += Date.now() - t;
      }
      const rows = await must(db.rpc("nora_search_case_passages", {
        p_case_id: caseId, p_user_id: user, p_query: q.q,
        p_embedding: vector ? `[${vector.join(",")}]` : null,
        p_embedding_model: vector ? embedder!.model : null, p_limit: 10,
      })) as Array<{ title: string; page_start: number }>;
      const rank = rows.findIndex((r) => r.title === q.doc && r.page_start === q.page) + 1;
      for (const key of [q.kind, "all"]) {
        const s = (scores[mode][key] ??= blank());
        s.n++;
        if (rank === 1) s.hit1++;
        if (rank >= 1 && rank <= 5) s.hit5++;
        if (rank >= 1) s.rr += 1 / rank;
      }
    }
  }

  console.log(`Model: ${embedder?.model ?? "none"}; load ${loadMs} ms; RSS ${rssBefore} MB before, ${rssLoaded} MB loaded, ${rssIndexed} MB after indexing ${passages} passages (${embedMs} ms).`);
  if (embedder) console.log(`Query embedding: ${Math.round(queryMs / sample.queries.length)} ms per query.`);
  console.log("mode     queries         n  hit@1  hit@5  MRR");
  for (const mode of ["keyword", "hybrid"]) {
    for (const key of ["words", "meaning", "all"]) {
      const s = scores[mode][key];
      console.log(
        `${mode.padEnd(8)} ${key.padEnd(14)} ${String(s.n).padStart(2)}  ${(s.hit1 / s.n).toFixed(2)}   ${(s.hit5 / s.n).toFixed(2)}   ${(s.rr / s.n).toFixed(2)}`,
      );
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
