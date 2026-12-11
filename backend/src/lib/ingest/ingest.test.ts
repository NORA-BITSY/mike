// Made-up text only: no real case, party or court document is used here.
import { describe, expect, it } from "vitest";
import { inventoryDropboxFiles, nameProblems, type InventoryEntry } from "./dropboxInventory";
import { canonicalJson, inputHash, isCurrent } from "./inputHash";
import {
  documentSignature,
  estimateJaccard,
  findDuplicates,
  isPageSignature,
  minhash,
  NUM_PERM,
  pageSignatures,
  shingles,
  type SignedDocument,
} from "./nearDuplicates";

// A small seeded generator so every run makes the same made-up pages.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
const VOCAB = (
  "court motion order hearing filed party petitioner respondent agency report visit schedule " +
  "exhibit record notice service clerk judge witness statement request response deadline plan " +
  "review placement transcript appeal stay finding evidence counsel guardian condition support " +
  "barrier contact housing school county department attached signed proposed declined entered"
).split(" ");
function page(seed: number, words = 220): string {
  const r = rng(seed);
  return Array.from({ length: words }, () => VOCAB[Math.floor(r() * VOCAB.length)]).join(" ");
}
function doc(id: string, pages: string[], sha = `sha-${id}`): SignedDocument {
  return { id, sha256: sha, pageCount: pages.length, pages: pageSignatures(pages) };
}

describe("input hashes", () => {
  it("ignores key order and changes with any input", () => {
    const a = inputHash("search_index", "v1", { b: 1, a: "x", nested: { z: true, y: [1, 2] } });
    const b = inputHash("search_index", "v1", { nested: { y: [1, 2], z: true }, a: "x", b: 1 });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(inputHash("search_index", "v2", { b: 1, a: "x", nested: { z: true, y: [1, 2] } })).not.toBe(a);
    expect(inputHash("search_index", "v1", { b: 2, a: "x", nested: { z: true, y: [1, 2] } })).not.toBe(a);
    expect(inputHash("case_number_check", "v1", { b: 1, a: "x", nested: { z: true, y: [1, 2] } })).not.toBe(a);
  });

  it("treats a missing key like an absent one and keeps null distinct from a value", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(inputHash("search_index", "v", { m: null })).not.toBe(inputHash("search_index", "v", { m: "x" }));
  });

  it("never calls a row without a hash, or a failed row, current", () => {
    const h = inputHash("search_index", "v", { a: 1 });
    expect(isCurrent(null, h)).toBe(false);
    expect(isCurrent({ input_hash: null }, h)).toBe(false);
    expect(isCurrent({ input_hash: h, status: "failed" }, h)).toBe(false);
    expect(isCurrent({ input_hash: h, status: "indexed" }, h)).toBe(true);
    expect(isCurrent({ input_hash: h, status: "indexed" }, inputHash("search_index", "v", { a: 2 }))).toBe(false);
  });
});

describe("MinHash signatures", () => {
  it("are deterministic and estimate similarity", () => {
    const p = page(1);
    expect(minhash(shingles(p))).toEqual(minhash(shingles(p)));
    expect(estimateJaccard(minhash(shingles(p)), minhash(shingles(p)))).toBe(1);
    expect(estimateJaccard(minhash(shingles(p)), minhash(shingles(page(2))))).toBeLessThan(0.2);
  });

  it("skip pages with too little text and keep page numbers", () => {
    const sigs = pageSignatures([page(1), "Page 2 of 3", "", page(3)]);
    expect(sigs.map((s) => s.page)).toEqual([1, 4]);
    expect(sigs.every(isPageSignature)).toBe(true);
    expect(sigs[0].sig).toHaveLength(NUM_PERM);
  });

  it("make a document signature that is the MinHash of all its pages", () => {
    const pages = [page(10), page(11)];
    const union = new Set([...shingles(pages[0]), ...shingles(pages[1])]);
    expect(documentSignature(pageSignatures(pages))).toEqual(minhash(union));
    expect(documentSignature([])).toBeNull();
  });

  it("rejects a stored signature of the wrong shape", () => {
    expect(isPageSignature({ page: 1, shingles: 3, sig: [1, 2] })).toBe(false);
    expect(isPageSignature({ page: 0, shingles: 3, sig: new Array(NUM_PERM).fill(1) })).toBe(false);
    expect(isPageSignature(null)).toBe(false);
  });
});

describe("findDuplicates", () => {
  const motion = [page(100), page(101), page(102)];
  // The same motion re-filed: a clerk's stamp on page 1, nothing else.
  const restamped = [`FILED 03-04-2031 CLERK OF COURT ${motion[0]}`, motion[1], motion[2]];
  // A ten-page bundle with the motion attached as pages 5 to 7.
  const bundle = [page(200), page(201), page(202), page(203), ...motion, page(204), page(205), page(206)];
  const unrelated = [page(300), page(301)];

  it("finds a re-stamped copy, an attached copy and an exact copy, and nothing else", () => {
    const findings = findDuplicates([
      doc("a-motion", motion),
      doc("b-restamped", restamped),
      doc("c-bundle", bundle),
      doc("d-unrelated", unrelated),
      doc("e-same-bytes", motion, "sha-a-motion"),
    ]);
    expect(findings.filter((f) => f.kind === "same_bytes")).toEqual([
      { kind: "same_bytes", documents: ["a-motion", "e-same-bytes"] },
    ]);
    const near = findings.filter((f) => f.kind === "near_duplicate");
    expect(near.map((f) => f.documents)).toContainEqual(["a-motion", "b-restamped"]);
    for (const f of near) expect(f.similarity).toBeGreaterThanOrEqual(0.8);
    const contained = findings.filter((f) => f.kind === "contained");
    const motionInBundle = contained.find((f) => f.part === "a-motion" && f.within === "c-bundle");
    expect(motionInBundle).toMatchObject({ pages: { from: 5, to: 7 }, matchedPages: 3, partPages: 3 });
    expect(findings.some((f) => JSON.stringify(f).includes("d-unrelated"))).toBe(false);
  });

  it("does not call two different filings on the same subject copies", () => {
    const findings = findDuplicates([doc("x", [page(400), page(401)]), doc("y", [page(402), page(403)])]);
    expect(findings).toEqual([]);
  });

  it("skips boilerplate shared by many documents instead of flagging them all", () => {
    const cover = page(999);
    const docs = Array.from({ length: 60 }, (_, i) =>
      doc(`form-${String(i).padStart(2, "0")}`, [cover, page(1000 + i * 3), page(1001 + i * 3), page(1002 + i * 3)]),
    );
    expect(findDuplicates(docs)).toEqual([]);
  });

  it("handles documents with no text pages", () => {
    expect(findDuplicates([doc("scan-1", ["", ""]), doc("scan-2", [""])])).toEqual([]);
  });

  it("stays fast on a large case", () => {
    const docs = Array.from({ length: 300 }, (_, i) =>
      doc(`d${i}`, Array.from({ length: 10 }, (_, p) => page(5000 + i * 10 + p))),
    );
    const t = Date.now();
    findDuplicates(docs);
    expect(Date.now() - t).toBeLessThan(5000);
  });
});

describe("Dropbox dry run inventory", () => {
  const H = (n: number) => n.toString(16).padStart(64, "0");
  const e = (id: string, name: string, size: number, hash: number | null, path = `/Case/${name}`): InventoryEntry => ({
    id: `id:${id}`,
    name,
    path,
    size,
    contentHash: hash === null ? null : H(hash),
  });
  const opts = { maxBytes: 1000, batchLimit: 3, accepts: (n: string) => /\.pdf$/i.test(n) };

  it("says what an import would do with each file", () => {
    const report = inventoryDropboxFiles(
      [
        e("new1", "Motion.pdf", 100, 1),
        e("filed", "Order.pdf", 100, 2),
        e("changed", "Plan.pdf", 100, 3),
        e("copy", "Order copy.pdf", 100, 4),
        e("legacy", "Report.pdf", 100, 5),
        e("new1", "Motion.pdf", 100, 1),
        e("big", "Transcript.pdf", 5000, 6),
        e("doc", "Letter.docx", 100, 7),
        e("twin", "Motion (1).pdf", 100, 1),
      ],
      [
        { sourceRef: "id:filed", contentHash: H(2) },
        { sourceRef: "id:changed", contentHash: H(99) },
        { sourceRef: "id:other", contentHash: H(4) },
        { sourceRef: "id:legacy", contentHash: null },
      ],
      opts,
    );
    expect(report.files.map((f) => [f.id, f.verdict])).toEqual([
      ["id:new1", "new"],
      ["id:filed", "already_filed"],
      ["id:changed", "changed_since_import"],
      ["id:copy", "same_bytes_filed"],
      ["id:legacy", "previously_imported"],
      ["id:new1", "repeat_in_selection"],
      ["id:big", "too_large"],
      ["id:doc", "unsupported_type"],
      ["id:twin", "repeat_in_selection"],
    ]);
    expect(report.totals.would_import).toBe(3);
    expect(report.totals.would_import_bytes).toBe(300);
    expect(report.totals.by_extension).toEqual({ pdf: 8, docx: 1 });
    expect(report.import_file_ids).toEqual(["id:new1", "id:changed", "id:legacy"]);
    expect(report.over_batch_limit).toBe(false);
  });

  it("caps the import list at one batch and says so", () => {
    const entries = Array.from({ length: 5 }, (_, i) => e(`f${i}`, `F${i}.pdf`, 10, i + 1));
    const report = inventoryDropboxFiles(entries, [], opts);
    expect(report.import_file_ids).toHaveLength(3);
    expect(report.over_batch_limit).toBe(true);
  });

  it("names malformed file names and paths", () => {
    expect(nameProblems({ name: "ok.pdf", path: "/a/ok.pdf" })).toEqual([]);
    expect(nameProblems({ name: " bad\u0007name", path: "/x" })).toEqual([
      "control_characters",
      "leading_or_trailing_space",
      "no_extension",
    ]);
    expect(nameProblems({ name: "a?.pdf", path: `/${"d".repeat(300)}/a?.pdf` })).toEqual([
      "path_too_long",
      "reserved_characters",
    ]);
  });
});
