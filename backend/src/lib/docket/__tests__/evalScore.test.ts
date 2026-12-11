import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { parseLabels, scoreSplits, type LabelledStream } from "../evalScore";

const stream = (name: string, pages: number, boundaries: number[], types: string[]): LabelledStream => ({
  stream: name,
  split: "test",
  pages,
  boundaries,
  docs: boundaries.map((start, i) => ({
    source: `${types[i]}_${i}.pdf`,
    type: types[i]!,
    start,
    end: (boundaries[i + 1] ?? pages) - 1,
  })),
});

describe("scoreSplits", () => {
  const labels = [stream("s1", 10, [0, 3, 6], ["order", "motion", "exhibit"]), stream("s2", 4, [0, 2], ["notice", "order"])];

  it("scores a perfect split as 1 everywhere", () => {
    const s = scoreSplits(labels, { s1: [0, 3, 6], s2: [0, 2] }, { bootstrap: 50 });
    expect(s.boundaryPrecision).toBe(1);
    expect(s.boundaryRecall).toBe(1);
    expect(s.segmentF1).toBe(1);
    expect(s.streamAccuracy).toBe(1);
    expect(s.boundaryRecallCi95).toEqual([1, 1]);
  });

  it("counts a missed and an extra boundary like the harness", () => {
    // s1: finds 3, misses 6, adds 8; s2: no prediction at all (scored as no splits)
    const s = scoreSplits(labels, { s1: [0, 3, 8] }, { bootstrap: 0 });
    expect(s.trueBoundaries).toBe(3);
    expect(s.predictedBoundaries).toBe(2);
    expect(s.boundaryPrecision).toBeCloseTo(1 / 2);
    expect(s.boundaryRecall).toBeCloseTo(1 / 3);
    // segments: gold s1 {0-2,3-5,6-9} pred {0-2,3-7,8-9}; s2 gold {0-1,2-3} pred {0-3}
    expect(s.segmentPrecision).toBeCloseTo(1 / 4);
    expect(s.segmentRecall).toBeCloseTo(1 / 5);
    expect(s.streamAccuracy).toBe(0);
    expect(s.boundaryRecallByType).toEqual({ exhibit: 0, motion: 1, order: 0 });
  });

  it("ignores page 0 and out-of-range predictions", () => {
    const s = scoreSplits([labels[1]!], { s2: [0, 2, 9, -1] }, { bootstrap: 0 });
    expect(s.boundaryPrecision).toBe(1);
    expect(s.boundaryRecall).toBe(1);
  });

  it("gives the same intervals for the same seed", () => {
    const a = scoreSplits(labels, { s1: [0, 3] }, { bootstrap: 200, seed: 3 });
    const b = scoreSplits(labels, { s1: [0, 3] }, { bootstrap: 200, seed: 3 });
    expect(a.boundaryF1Ci95).toEqual(b.boundaryF1Ci95);
  });

  it("filters labels by split", () => {
    const jsonl = [labels[0], { ...labels[1]!, split: "dev" }].map((l) => JSON.stringify(l)).join("\n");
    expect(parseLabels(jsonl, "test").map((s) => s.stream)).toEqual(["s1"]);
    expect(parseLabels(jsonl, "all")).toHaveLength(2);
  });
});

// The eval must stay fictional: the generator, its profile and the docket
// fixtures may only carry made-up case numbers (year 2099), and the profile
// may only hold counts.
describe("docket eval files are fictional", () => {
  const backend = path.resolve(__dirname, "../../../..");
  const dirs = [path.join(backend, "scripts/docket-split-eval"), path.join(__dirname, "fixtures")];
  const files = dirs.flatMap((d) =>
    readdirSync(d)
      .filter((f) => /\.(py|ts|json|md|tsv|txt)$/.test(f))
      .map((f) => path.join(d, f)),
  );

  it("finds the files to check", () => {
    expect(files.some((f) => f.endsWith("generate.py"))).toBe(true);
  });

  it.each(files)("%s names only made-up case numbers", (file) => {
    const text = readFileSync(file, "utf8");
    const numbers = text.match(/\b\d{4}\s?[A-Z]{2}\s?\d{6}\b/g) ?? [];
    expect(numbers.filter((n) => !n.startsWith("2099"))).toEqual([]);
  });

  it("profile.json holds counts only", () => {
    const profile = JSON.parse(readFileSync(path.join(dirs[0]!, "profile.json"), "utf8")) as Record<string, unknown>;
    const strings: string[] = [];
    const walk = (v: unknown, key: string) => {
      if (typeof v === "string" && key !== "about") strings.push(v);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
    };
    walk(profile, "");
    expect(strings).toEqual([]);
    const keys = Object.keys(profile.types as object);
    expect(keys.every((k) => /^[a-z]+$/.test(k))).toBe(true);
  });
});
