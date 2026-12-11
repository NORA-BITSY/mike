// Run the docket splitter (src/lib/docket) over labelled page streams and
// return its predicted document starts per stream, in the harness format
// ({"s0001": [0, 3, 8], ...}). Used by ../docket-split-eval.ts (CLI) and
// run.ts (generate + predict + score).
//
// stripFraction strips the e-filing stamps from that share of the source
// documents only, chosen by the same crc32 hash as the harness, to imitate a
// case file that mixes court e-filings with uploads that were never e-filed.
// A model, when given, sends page text to its provider.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";

import type { BoundaryModel } from "../../src/lib/docket";
import { stripStamps } from "../../src/lib/docket/pageSignals";
import { splitPages } from "../../src/lib/docket/splitter";
import { extractPdfPageTexts } from "../../src/lib/pdfText";

export type PredictOptions = {
  labels: string;
  split: string;
  stripAll?: boolean;
  stripFraction?: number;
  stripSeed?: string;
  model?: BoundaryModel | null;
};

export type PredictResult = {
  preds: Record<string, number[]>;
  undecided: number;
  modelDecided: number;
};

type LabelLine = {
  stream: string;
  split: string;
  docs: Array<{ source: string; start: number; end: number }>;
};

export async function predictStreams(options: PredictOptions): Promise<PredictResult> {
  const streamsDir = path.join(path.dirname(path.resolve(options.labels)), "streams");
  const lines = (await readFile(options.labels, "utf8")).split("\n").filter(Boolean);
  const stripFraction = options.stripFraction ?? 0;
  const stripSeed = options.stripSeed ?? "1";
  const preds: Record<string, number[]> = {};
  let undecided = 0;
  let modelDecided = 0;
  for (const line of lines) {
    const s = JSON.parse(line) as LabelLine;
    if (options.split !== "all" && s.split !== options.split) continue;
    const bytes = await readFile(path.join(streamsDir, `${s.stream}.pdf`));
    const texts = await extractPdfPageTexts(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    if (!texts) throw new Error(`${s.stream} could not be read`);
    const stripped = new Set<number>();
    for (const d of s.docs) {
      const h = (crc32(Buffer.from(path.basename(d.source) + stripSeed, "utf8")) % 1000) / 1000;
      if (options.stripAll || h < stripFraction) for (let i = d.start; i <= d.end; i++) stripped.add(i);
    }
    const input = texts.map((t, i) => (stripped.has(i) ? stripStamps(t) : t));
    const result = await splitPages(input, { model: options.model ?? null });
    preds[s.stream] = result.segments.map((seg) => seg.firstPage);
    undecided += result.undecided;
    modelDecided += result.modelDecided;
  }
  return { preds, undecided, modelDecided };
}
