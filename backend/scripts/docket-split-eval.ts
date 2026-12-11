// Run the docket splitter (src/lib/docket) over the page streams built by the
// splitter test set harness, and write its predictions in the harness format
// so `splitter_testset.py evaluate` scores them.
//
//   npx tsx scripts/docket-split-eval.ts --labels <dir>/labels.jsonl \
//     --out <pred.json> [--split test|dev|all] [--strip-stamps]
//     [--strip-fraction F [--strip-seed N]] [--model]
//
// --strip-fraction strips the stamps from that share of the source
// documents only, chosen by the same hash as the harness, to imitate a case
// file that mixes court e-filings with uploads that were never e-filed.
//
// --model uses the boundary model configured in DOCKET_SPLIT_MODEL (see
// docs/phase5-docket-loading.md); it sends page text to that provider.
// Reads only the streams named in the labels file. Writes only --out.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";

import { boundaryModelFromEnv } from "../src/lib/docket/boundaryModel";
import { stripStamps } from "../src/lib/docket/pageSignals";
import { splitPages } from "../src/lib/docket/splitter";
import { extractPdfPageTexts } from "../src/lib/pdfText";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const labels = arg("--labels");
  const out = arg("--out");
  if (!labels || !out) throw new Error("--labels and --out are required");
  const split = arg("--split") ?? "test";
  const strip = process.argv.includes("--strip-stamps");
  const stripFraction = Number(arg("--strip-fraction") ?? 0);
  const stripSeed = arg("--strip-seed") ?? "1";
  const model = process.argv.includes("--model") ? boundaryModelFromEnv() : null;
  if (process.argv.includes("--model") && !model) {
    throw new Error("--model given but DOCKET_SPLIT_MODEL is not set");
  }
  const streamsDir = path.join(path.dirname(path.resolve(labels)), "streams");
  const lines = (await readFile(labels, "utf8")).split("\n").filter(Boolean);
  const preds: Record<string, number[]> = {};
  let undecided = 0;
  let modelDecided = 0;
  for (const line of lines) {
    const s = JSON.parse(line) as {
      stream: string;
      split: string;
      docs: Array<{ source: string; start: number; end: number }>;
    };
    if (split !== "all" && s.split !== split) continue;
    const bytes = await readFile(path.join(streamsDir, `${s.stream}.pdf`));
    const texts = await extractPdfPageTexts(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    if (!texts) throw new Error(`${s.stream} could not be read`);
    const stripped = new Set<number>();
    for (const d of s.docs) {
      const h = (crc32(Buffer.from(path.basename(d.source) + stripSeed, "utf8")) % 1000) / 1000;
      if (strip || h < stripFraction) for (let i = d.start; i <= d.end; i++) stripped.add(i);
    }
    const input = texts.map((t, i) => (stripped.has(i) ? stripStamps(t) : t));
    const result = await splitPages(input, { model });
    preds[s.stream] = result.segments.map((seg) => seg.firstPage);
    undecided += result.undecided;
    modelDecided += result.modelDecided;
  }
  await writeFile(out, JSON.stringify(preds));
  console.error(
    `${Object.keys(preds).length} streams; ${undecided} pairs left open by the rules; ${modelDecided} decided by the model`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
