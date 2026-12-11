// Generate a made-up docket, run the docket splitter over it and score the
// result. Nothing here reads real case files unless --labels points at them.
//
//   npm run eval:docket-split -- [--out <dir>] [--seed 7] [--scanned-share 0]
//     [--split test|dev|all] [--strip-fraction 0.5] [--strip-stamps]
//     [--model] [--labels <labels.jsonl>] [--gate] [--min-precision 0.90]
//     [--min-recall 0.97] [--json <score.json>]
//
// Without --labels it runs generate.py (python3 with reportlab and pypdf) into
// --out (default: a folder under the system temp dir) and reuses that folder
// when it already holds labels.jsonl for the same seed. With --labels it
// scores an existing labelled set, such as the private holdout built from a
// real docket with the splitter-test-set harness; keep that set and its
// outputs outside the repository.
//
// --model uses DOCKET_SPLIT_MODEL and sends page text to that provider.
// --gate exits 1 when boundary precision or recall is below the minimums
// (the splitter gate, confirmed 2026-12-11: precision 0.90, recall 0.97;
// see docs/phase5-docket-loading.md).

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { boundaryModelFromEnv } from "../../src/lib/docket/boundaryModel";
import { parseLabels, scoreSplits } from "../../src/lib/docket/evalScore";
import { predictStreams } from "./predict";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(name);
const round = (x: number) => Math.round(x * 1000) / 1000;

async function main(): Promise<void> {
  const seed = arg("--seed") ?? "7";
  const split = arg("--split") ?? "test";
  let labels = arg("--labels");
  if (!labels) {
    const out = path.resolve(arg("--out") ?? path.join(os.tmpdir(), `nora-docket-split-eval-${seed}`));
    labels = path.join(out, "labels.jsonl");
    if (!existsSync(labels) || flag("--regenerate")) {
      const gen = spawnSync(
        process.env.PYTHON ?? "python3",
        [
          "-I",
          path.join(__dirname, "generate.py"),
          "--out",
          out,
          "--seed",
          seed,
          "--scanned-share",
          arg("--scanned-share") ?? "0",
        ],
        { stdio: "inherit" },
      );
      if (gen.status !== 0) throw new Error("generate.py failed (needs python3 with reportlab and pypdf)");
    }
  }
  const model = flag("--model") ? boundaryModelFromEnv() : null;
  if (flag("--model") && !model) throw new Error("--model given but DOCKET_SPLIT_MODEL is not set");
  const stripFraction = Number(arg("--strip-fraction") ?? 0.5);
  const { preds, undecided, modelDecided } = await predictStreams({
    labels,
    split,
    stripAll: flag("--strip-stamps"),
    stripFraction,
    stripSeed: arg("--strip-seed") ?? "1",
    model,
  });
  const score = scoreSplits(parseLabels(await readFile(labels, "utf8"), split), preds);
  const report = {
    labels,
    split,
    stripped: flag("--strip-stamps") ? "all" : stripFraction,
    splitter: model ? "rules + model" : "rules",
    pairsLeftOpen: undecided,
    pairsDecidedByModel: modelDecided,
    ...score,
  };
  const text = JSON.stringify(report, (_k, v: unknown) => (typeof v === "number" ? round(v) : v), 2);
  console.log(text);
  const json = arg("--json");
  if (json) await writeFile(json, text + "\n");
  if (flag("--gate")) {
    const minP = Number(arg("--min-precision") ?? 0.9);
    const minR = Number(arg("--min-recall") ?? 0.97);
    const fails = [
      score.boundaryPrecision < minP ? `precision ${round(score.boundaryPrecision)} < ${minP}` : null,
      score.boundaryRecall < minR ? `recall ${round(score.boundaryRecall)} < ${minR}` : null,
    ].filter(Boolean);
    if (fails.length) {
      console.error(`FAIL: boundary ${fails.join(", ")}`);
      process.exit(1);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
