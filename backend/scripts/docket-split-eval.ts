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
// To generate a made-up docket, predict and score in one go, use
// `npm run eval:docket-split` (scripts/docket-split-eval/README.md).

import { writeFile } from "node:fs/promises";

import { boundaryModelFromEnv } from "../src/lib/docket/boundaryModel";
import { predictStreams } from "./docket-split-eval/predict";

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
  const { preds, undecided, modelDecided } = await predictStreams({
    labels,
    split,
    stripAll: strip,
    stripFraction,
    stripSeed,
    model,
  });
  await writeFile(out, JSON.stringify(preds));
  console.error(
    `${Object.keys(preds).length} streams; ${undecided} pairs left open by the rules; ${modelDecided} decided by the model`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
