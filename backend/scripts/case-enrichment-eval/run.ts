// Measure the enrichment rules, the quote check and the export seal on
// made-up pages (sample.json beside this file). No database, no model.
//
//   npx tsx scripts/case-enrichment-eval/run.ts
//
// Reports, per kind, precision and recall of the rules against the hand
// list in sample.json; how many altered quotes the check refuses; and how
// many one-character edits to an export the seal notices.

import { readFileSync } from "node:fs";
import path from "node:path";

import { buildCaseExportJsonl, verifyCaseExportJsonl, type ExportItem } from "../../src/lib/enrichment/export";
import { passagesFromPages } from "../../src/lib/search/passages";
import { ruleCandidates } from "../../src/lib/enrichment/rules";
import { locateQuote, verifyCandidates } from "../../src/lib/enrichment/verify";

type Sample = { pages: Array<{ doc: string; page: number; text: string; gold: Array<[string, string]> }> };

const sample = JSON.parse(readFileSync(path.join(__dirname, "sample.json"), "utf8")) as Sample;

// 1. Rules against the hand list.
const stats = new Map<string, { tp: number; fp: number; fn: number }>();
const stat = (k: string) => stats.get(k) ?? (stats.set(k, { tp: 0, fp: 0, fn: 0 }), stats.get(k)!);
const misses: string[] = [];
const extras: string[] = [];
let passageId = 0;
const found: Parameters<typeof verifyCandidates>[0] = [];
/** Passage id → index of its page in sample.pages. */
const owner = new Map<number, number>();
const t0 = process.hrtime.bigint();
for (const [pi, p] of sample.pages.entries()) {
  for (const passage of passagesFromPages([p.text])) {
    const src = { id: ++passageId, page: p.page, body: passage.body };
    owner.set(src.id, pi);
    found.push({ passage: src, candidates: ruleCandidates(src.body, { firstOfDocument: p.page === 1 }) });
  }
}
const ms = Number(process.hrtime.bigint() - t0) / 1e6;
const verified = verifyCandidates(found);
for (const [pi, p] of sample.pages.entries()) {
  const mine = verified.accepted.filter((a) => owner.get(a.passageId) === pi);
  const got = new Set(mine.map((a) => `${a.kind}|${a.value}`));
  const want = new Set(p.gold.map(([k, v]) => `${k}|${v}`));
  for (const g of want) {
    const [k] = g.split("|");
    if (got.has(g)) stat(k).tp++;
    else {
      stat(k).fn++;
      misses.push(`${p.doc} p${p.page}: ${g}`);
    }
  }
  for (const g of got) {
    if (!want.has(g)) {
      stat(g.split("|")[0]).fp++;
      extras.push(`${p.doc} p${p.page}: ${g}`);
    }
  }
}

console.log(`pages ${sample.pages.length}, rule findings kept ${verified.accepted.length}, refused by the quote check ${verified.rejected}, ${ms.toFixed(1)} ms`);
let all = { tp: 0, fp: 0, fn: 0 };
for (const [k, s] of [...stats.entries()].sort()) {
  all = { tp: all.tp + s.tp, fp: all.fp + s.fp, fn: all.fn + s.fn };
  const p = s.tp / Math.max(1, s.tp + s.fp);
  const r = s.tp / Math.max(1, s.tp + s.fn);
  console.log(`  ${k.padEnd(14)} precision ${p.toFixed(2)}  recall ${r.toFixed(2)}  (tp ${s.tp}, fp ${s.fp}, fn ${s.fn})`);
}
console.log(`  ${"all".padEnd(14)} precision ${(all.tp / (all.tp + all.fp)).toFixed(2)}  recall ${(all.tp / (all.tp + all.fn)).toFixed(2)}`);
if (misses.length) console.log(`missed:\n  ${misses.join("\n  ")}`);
if (extras.length) console.log(`extra:\n  ${extras.join("\n  ")}`);

// 2. The quote check against altered quotes, as a model might produce.
let altered = 0;
let refused = 0;
let respaced = 0;
let located = 0;
for (const a of verified.accepted) {
  const body = found.find((f) => f.passage.id === a.passageId)!.passage.body;
  const variants = [
    { ...a, quoteStart: a.quoteStart + 1 },
    { ...a, quote: `${a.quote}x` },
    { ...a, quote: a.quote.replace(/[0-9]/, (d) => String((Number(d) + 1) % 10)).replace(/[a-z]/, (c) => (c === "z" ? "a" : String.fromCharCode(c.charCodeAt(0) + 1))) },
  ];
  for (const v of variants) {
    if (v.quote === a.quote && v.quoteStart === a.quoteStart) continue;
    altered++;
    if (verifyCandidates([{ passage: { id: 0, page: 0, body }, candidates: [v] }]).accepted.length === 0) refused++;
  }
  if (/\s/.test(a.quote)) {
    respaced++;
    const r = locateQuote(a.quote.replace(/ /g, "  \n"), body);
    if (r && r.quote === a.quote && r.quoteStart === a.quoteStart) located++;
  }
}
console.log(`quote check: refused ${refused} of ${altered} altered quotes; re-spaced quotes located exactly ${located} of ${respaced}`);

// 3. The export seal against one-character edits.
const docs = [...new Set(sample.pages.map((p) => p.doc))].map((title, i) => ({
  id: `d${i}`, title, filed_on: null, side_id: "s", visibility: "shared", content_sha256: "00",
}));
const passages = found.map((f) => ({
  id: f.passage.id,
  case_document_id: docs.find((d) => d.title === sample.pages[owner.get(f.passage.id)!].doc)!.id,
  page_start: f.passage.page, page_end: f.passage.page, passage_index: 0, body: f.passage.body,
}));
const items: ExportItem[] = verified.accepted.map((a, i) => ({
  id: i + 1, case_document_id: passages.find((p) => p.id === a.passageId)!.case_document_id, passage_id: a.passageId,
  page: a.page, kind: a.kind, value: a.value, detail: a.detail ?? null, quote: a.quote, quote_start: a.quoteStart,
  source: "rules", method: a.method, model: null,
}));
const text = buildCaseExportJsonl({
  case: { id: "c", case_number: "2099JC000412", title: "In re K.L." }, exportedAt: "2099-01-01T00:00:00.000Z",
  documents: docs, passages, items,
});
const check = verifyCaseExportJsonl(text);
const lines = text.trimEnd().split("\n");
let edits = 0;
let caught = 0;
for (let i = 0; i < lines.length - 1; i++) {
  const l = lines[i];
  const at = l.indexOf('"', Math.floor(l.length / 2)) + 1 || 1;
  const mutated = [...lines];
  mutated[i] = l.slice(0, at) + (l[at] === "a" ? "b" : "a") + l.slice(at + 1);
  edits++;
  if (!verifyCaseExportJsonl(`${mutated.join("\n")}\n`).ok) caught++;
}
console.log(`export: ${lines.length} lines, ${Buffer.byteLength(text)} bytes, verifies ${check.ok}; one-character edits caught ${caught} of ${edits}`);
