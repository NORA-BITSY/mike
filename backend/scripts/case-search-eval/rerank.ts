// Measure the optional search reranker on the made-up sample beside this
// file, without a database: how well it orders passages, how long it takes
// and how much memory it adds (docs/nora-case-search.md, "Reranking").
//
//   NORA_EMBEDDING_MODEL_DIR=<models dir> [NORA_RERANK_MODEL=<id>] \
//   npx tsx scripts/case-search-eval/rerank.ts
//
// Candidates for each query are every passage in the sample, ordered by the
// embedding model (a stand-in for the fused order). "meaning" is that order;
// "meaning+rerank" reorders its top 30 with the cross-encoder; "rerank" lets
// the cross-encoder order every passage.

import { readFile } from "node:fs/promises";
import path from "node:path";

import { getEmbedder } from "../../src/lib/search/embeddings";
import { passagesFromPages } from "../../src/lib/search/passages";
import { getReranker, orderByScores } from "../../src/lib/search/reranker";

type Sample = {
  documents: Array<{ title: string; pages: string[] }>;
  queries: Array<{ q: string; doc: string; page: number; kind: "words" | "meaning" }>;
};

const mb = () => Math.round(process.memoryUsage().rss / 1048576);
const TOP = 30;

async function main(): Promise<void> {
  const sample = JSON.parse(await readFile(path.join(__dirname, "sample.json"), "utf8")) as Sample;
  const passages = sample.documents.flatMap((d) =>
    passagesFromPages(d.pages).map((p) => ({ doc: d.title, page: p.pageStart, body: p.body })),
  );

  const env = { ...process.env, NORA_SEARCH_EMBEDDINGS: "local", NORA_SEARCH_RERANK: "local" };
  const embedder = await getEmbedder({
    enabled: true,
    model: env.NORA_EMBEDDING_MODEL || "Xenova/bge-small-en-v1.5",
    modelDir: env.NORA_EMBEDDING_MODEL_DIR || "models",
    allowDownload: false,
  });
  if (!embedder) throw new Error("embedding model did not load");
  const vectors = await embedder.embedPassages(passages.map((p) => p.body));
  const rssEmbed = mb();

  let t = Date.now();
  const reranker = await getReranker({
    enabled: true,
    model: env.NORA_RERANK_MODEL || "Xenova/ms-marco-MiniLM-L-6-v2",
    modelDir: env.NORA_EMBEDDING_MODEL_DIR || "models",
    allowDownload: false,
  });
  if (!reranker) throw new Error("rerank model did not load");
  const loadMs = Date.now() - t;
  const rssLoaded = mb();
  let peak = rssLoaded;

  type Score = { hit1: number; hit5: number; rr: number; n: number };
  const scores: Record<string, Record<string, Score>> = {};
  const add = (mode: string, kind: string, rank: number) => {
    for (const key of [kind, "all"]) {
      const s = ((scores[mode] ??= {})[key] ??= { hit1: 0, hit5: 0, rr: 0, n: 0 });
      s.n++;
      if (rank === 1) s.hit1++;
      if (rank >= 1 && rank <= 5) s.hit5++;
      if (rank >= 1) s.rr += 1 / rank;
    }
  };
  const rankOf = (list: typeof passages, q: Sample["queries"][number]) =>
    list.findIndex((p) => p.doc === q.doc && p.page === q.page) + 1;

  let rerankMs = 0;
  for (const q of sample.queries) {
    const qv = await embedder.embedQuery(q.q);
    const sims = vectors.map((v) => v.reduce((s, x, i) => s + x * qv[i], 0));
    const byMeaning = orderByScores(passages, sims);
    add("meaning", q.kind, rankOf(byMeaning, q));

    const top = byMeaning.slice(0, TOP);
    t = Date.now();
    const topScores = await reranker.score(q.q, top.map((p) => p.body));
    rerankMs += Date.now() - t;
    peak = Math.max(peak, mb());
    add("meaning+rerank", q.kind, rankOf([...orderByScores(top, topScores), ...byMeaning.slice(TOP)], q));

    const all = await reranker.score(q.q, passages.map((p) => p.body));
    add("rerank", q.kind, rankOf(orderByScores(passages, all), q));
  }

  console.log(
    `Rerank model ${reranker.model}: load ${loadMs} ms; RSS ${rssEmbed} MB with embeddings, ${rssLoaded} MB loaded (+${rssLoaded - rssEmbed}), peak ${peak} MB (+${peak - rssEmbed}).`,
  );
  console.log(`${passages.length} passages; reranking top ${Math.min(TOP, passages.length)}: ${Math.round(rerankMs / sample.queries.length)} ms per query.`);
  console.log("mode            queries   n  hit@1  hit@5  MRR");
  for (const mode of Object.keys(scores)) {
    for (const key of ["words", "meaning", "all"]) {
      const s = scores[mode][key];
      console.log(
        `${mode.padEnd(15)} ${key.padEnd(8)} ${String(s.n).padStart(2)}  ${(s.hit1 / s.n).toFixed(2)}   ${(s.hit5 / s.n).toFixed(2)}   ${(s.rr / s.n).toFixed(2)}`,
      );
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
