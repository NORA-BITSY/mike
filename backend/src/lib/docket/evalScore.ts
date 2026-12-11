// Score predicted document starts against labelled page streams: the
// metrics of the splitter test set harness (splitter_testset.py evaluate),
// in TypeScript so the eval needs no Python to score.
//
// Page 0 always starts a document and is left out of boundary scores.
//   boundary precision / recall / F1   micro-averaged over all streams
//   segment P / R / F1                 a predicted document counts only if
//                                      both its first and last page match
//   stream accuracy                    share of streams split perfectly
//   95% bootstrap intervals over streams for boundary P, R and F1
//   boundary recall by the type of the document that starts there

export type LabelledStream = {
  stream: string;
  split: string;
  pages: number;
  boundaries: number[];
  docs: Array<{ source: string; type: string; start: number; end: number }>;
};

export type Predictions = Record<string, number[]>;

type Counts = { btp: number; bfp: number; bfn: number; stp: number; sfp: number; sfn: number; perfect: number };

export type SplitScore = {
  streams: number;
  boundaryPrecision: number;
  boundaryRecall: number;
  boundaryF1: number;
  boundaryPrecisionCi95: [number, number];
  boundaryRecallCi95: [number, number];
  boundaryF1Ci95: [number, number];
  segmentPrecision: number;
  segmentRecall: number;
  segmentF1: number;
  streamAccuracy: number;
  trueBoundaries: number;
  predictedBoundaries: number;
  boundaryRecallByType: Record<string, number>;
};

function segments(bounds: number[], n: number): Set<string> {
  const b = [...new Set([0, ...bounds.filter((x) => x >= 0 && x < n)])].sort((x, y) => x - y);
  return new Set(b.map((start, i) => `${start}-${i + 1 < b.length ? b[i + 1]! - 1 : n - 1}`));
}

function countsFor(gold: LabelledStream, pred: number[]): Counts {
  const n = gold.pages;
  const g = new Set(gold.boundaries.filter((x) => x !== 0));
  const p = new Set(pred.filter((x) => x > 0 && x < n));
  const gs = segments(gold.boundaries, n);
  const ps = segments(pred, n);
  const inter = <T>(a: Set<T>, b: Set<T>) => [...a].filter((x) => b.has(x)).length;
  const btp = inter(g, p);
  const stp = inter(gs, ps);
  return {
    btp,
    bfp: p.size - btp,
    bfn: g.size - btp,
    stp,
    sfp: ps.size - stp,
    sfn: gs.size - stp,
    perfect: g.size === p.size && btp === g.size ? 1 : 0,
  };
}

function prf(tp: number, fp: number, fn: number): [number, number, number] {
  const p = tp + fp ? tp / (tp + fp) : 1;
  const r = tp + fn ? tp / (tp + fn) : 1;
  return [p, r, p + r ? (2 * p * r) / (p + r) : 0];
}

function total(rows: Counts[]): Counts {
  const t: Counts = { btp: 0, bfp: 0, bfn: 0, stp: 0, sfp: 0, sfn: 0, perfect: 0 };
  for (const r of rows) for (const k of Object.keys(t) as Array<keyof Counts>) t[k] += r[k];
  return t;
}

/** Small seeded generator so the intervals are the same on every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ci95(values: number[]): [number, number] {
  if (!values.length) return [0, 0];
  const v = [...values].sort((a, b) => a - b);
  return [v[Math.floor(0.025 * v.length)]!, v[Math.floor(0.975 * v.length) - 1]!];
}

export function scoreSplits(
  labels: LabelledStream[],
  preds: Predictions,
  options: { bootstrap?: number; seed?: number } = {},
): SplitScore {
  const rows = labels.map((s) => countsFor(s, preds[s.stream] ?? [0]));
  const t = total(rows);
  const [bp, br, bf] = prf(t.btp, t.bfp, t.bfn);
  const [sp, sr, sf] = prf(t.stp, t.sfp, t.sfn);
  const rand = mulberry32(options.seed ?? 0);
  const boots: [number[], number[], number[]] = [[], [], []];
  for (let i = 0; i < (options.bootstrap ?? 1000) && rows.length; i++) {
    const smp = rows.map(() => rows[Math.floor(rand() * rows.length)]!);
    const s = total(smp);
    prf(s.btp, s.bfp, s.bfn).forEach((x, k) => boots[k]!.push(x));
  }
  const byType = new Map<string, [number, number]>();
  for (const s of labels) {
    const p = new Set(preds[s.stream] ?? [0]);
    for (const d of s.docs.slice(1)) {
      const cur = byType.get(d.type) ?? [0, 0];
      cur[1] += 1;
      if (p.has(d.start)) cur[0] += 1;
      byType.set(d.type, cur);
    }
  }
  return {
    streams: rows.length,
    boundaryPrecision: bp,
    boundaryRecall: br,
    boundaryF1: bf,
    boundaryPrecisionCi95: ci95(boots[0]),
    boundaryRecallCi95: ci95(boots[1]),
    boundaryF1Ci95: ci95(boots[2]),
    segmentPrecision: sp,
    segmentRecall: sr,
    segmentF1: sf,
    streamAccuracy: t.perfect / Math.max(rows.length, 1),
    trueBoundaries: t.btp + t.bfn,
    predictedBoundaries: t.btp + t.bfp,
    boundaryRecallByType: Object.fromEntries(
      [...byType.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, [hit, all]]) => [k, hit / all]),
    ),
  };
}

export function parseLabels(jsonl: string, split: string): LabelledStream[] {
  return jsonl
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LabelledStream)
    .filter((s) => split === "all" || s.split === split);
}
