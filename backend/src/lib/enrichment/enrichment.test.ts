import crypto from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildCaseExportJsonl, caseExportRecords, verifyCaseExportJsonl, type CaseExportInput } from "./export";
import { enrichmentModelChain, modelCandidates, parseFindings } from "./model";
import { ruleCandidates } from "./rules";
import { locateQuote, quoteHolds, verifyCandidates } from "./verify";

const PAGE =
  "STATE OF WISCONSIN CIRCUIT COURT PIERCE COUNTY. In the interest of R.T., a child. Case 2099JC000777. " +
  "Dispositional order. Hearing held on March 3, 2025 before Judge Alma Pierce. Attorney Dana Ruiz appeared " +
  "for the father. See Wis. Stat. § 48.355(2) and s. 48.38; State v. Doe, 2019 WI 23, 385 Wis. 2d 1. " +
  "Next review 06/01/2025. Filed 13/45/2025.";

describe("rules", () => {
  const found = ruleCandidates(PAGE, { firstOfDocument: true, jurisdiction: "us-wi" });
  const of = (kind: string) => found.filter((c) => c.kind === kind).map((c) => c.value);

  it("finds case numbers, dates, courts, statutes, citations and titled people", () => {
    expect(of("case_number")).toEqual(["2099JC000777"]);
    expect(of("date")).toEqual(["2025-03-03", "2025-06-01"]);
    expect(of("court")).toEqual(["Circuit Court"]);
    expect(of("statute")).toEqual(["Wis. Stat. § 48.355(2)", "Wis. Stat. § 48.38"]);
    expect(of("citation")).toEqual(["2019 WI 23", "385 Wis. 2d 1"]);
    expect(of("person")).toEqual(["Alma Pierce", "Dana Ruiz"]);
    expect(found.find((c) => c.kind === "person" && c.value === "Alma Pierce")?.detail).toEqual({ role: "judge" });
    expect(of("document_type")).toEqual(["order"]);
  });

  it("drops impossible dates and reads document type only on page 1", () => {
    expect(of("date")).not.toContain(null);
    expect(ruleCandidates(PAGE, { jurisdiction: "us-wi" }).some((c) => c.kind === "document_type")).toBe(false);
  });

  it("quotes its source exactly, every time", () => {
    for (const c of found) expect(quoteHolds(c, PAGE)).toBe(true);
  });

  it("does not take a role word for a name", () => {
    expect(ruleCandidates("The Judge of the Circuit Court ordered it.").filter((c) => c.kind === "person")).toEqual([]);
  });
});

describe("verify", () => {
  it("keeps exact quotes and refuses anything else", () => {
    const passage = { id: 7, page: 2, body: "The parent shall attend two visits per week." };
    const result = verifyCandidates([
      {
        passage,
        candidates: [
          { kind: "key_fact", value: "Two visits a week", quote: "two visits per week", quoteStart: 24, method: "m" },
          { kind: "key_fact", value: "Moved offset", quote: "two visits per week", quoteStart: 23, method: "m" },
          { kind: "key_fact", value: "Paraphrase", quote: "two visits each week", quoteStart: 24, method: "m" },
          { kind: "key_fact", value: " ", quote: "two", quoteStart: 24, method: "m" },
        ],
      },
    ]);
    expect(result.accepted.map((a) => [a.value, a.page, a.passageId])).toEqual([["Two visits a week", 2, 7]]);
    expect(result.rejected).toBe(3);
  });

  it("drops the same finding seen again in an overlapping passage", () => {
    const c = { kind: "date" as const, value: "2025-03-03", quote: "March 3, 2025", quoteStart: 0, method: "m" };
    const result = verifyCandidates([
      { passage: { id: 1, page: 1, body: "March 3, 2025 hearing" }, candidates: [c] },
      { passage: { id: 2, page: 1, body: "March 3, 2025 hearing again" }, candidates: [c] },
    ]);
    expect(result.accepted).toHaveLength(1);
  });

  it("locates a model quote despite re-spacing, but never a changed word", () => {
    const body = "The father attended four of ten sessions.";
    expect(locateQuote("attended  four\nof ten", body)).toEqual({ quote: "attended four of ten", quoteStart: 11 });
    expect(locateQuote("attended five of ten", body)).toBeNull();
    expect(locateQuote("Attended four", body)).toBeNull();
  });
});

describe("model pass", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off unless switched on with managed models", () => {
    expect(enrichmentModelChain({})).toEqual([]);
    expect(enrichmentModelChain({ NORA_ENRICHMENT_MODEL: "on" })).toEqual([]);
  });

  it("reads only the asked-for JSON", () => {
    expect(parseFindings("nope")).toEqual([]);
    expect(parseFindings('{"findings":[{"passage":1,"kind":"date","value":"x","quote":"y"},{"passage":"1"}]}')).toHaveLength(1);
  });

  it("keeps findings whose quote is in the named passage and refuses the rest", async () => {
    const passages = [
      { id: 10, page: 1, body: "The court ordered supervised visits twice weekly." },
      { id: 11, page: 2, body: "Bus passes were provided in March." },
    ];
    const reply = JSON.stringify({
      findings: [
        { passage: 1, kind: "key_fact", value: "Supervised visits twice a week", quote: "ordered supervised visits twice weekly" },
        { passage: 1, kind: "key_fact", value: "Invented", quote: "Bus passes were provided" },
        { passage: 2, kind: "key_fact", value: "Bus passes given", quote: "Bus passes were provided in March" },
        { passage: 2, kind: "mood", value: "x", quote: "Bus" },
        { passage: 9, kind: "date", value: "x", quote: "March" },
      ],
    });
    const complete = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(reply);
    const result = await modelCandidates(passages, ["first", "second"], complete);
    expect(result.model).toBe("second");
    expect(result.failedCalls).toBe(1);
    expect(result.rejected).toBe(3);
    const kept = verifyCandidates(result.found).accepted;
    expect(kept.map((k) => [k.page, k.quote])).toEqual([
      [1, "ordered supervised visits twice weekly"],
      [2, "Bus passes were provided in March"],
    ]);
  });
});

describe("export", () => {
  const input: CaseExportInput = {
    case: { id: "c1", case_number: "2099JC000777", title: "In re R.T." },
    exportedAt: "2026-12-11T00:00:00.000Z",
    documents: [{ id: "d1", title: "Order", filed_on: "2025-03-03", side_id: "s1", visibility: "shared", content_sha256: "ab" }],
    passages: [
      { id: 1, case_document_id: "d1", page_start: 1, page_end: 1, passage_index: 0, body: PAGE },
      { id: 2, case_document_id: "dX", page_start: 1, page_end: 1, passage_index: 0, body: "private text" },
    ],
    items: [
      { id: 5, case_document_id: "d1", passage_id: 1, page: 1, kind: "case_number", value: "2099JC000777", detail: null, quote: "2099JC000777", quote_start: PAGE.indexOf("2099JC000777"), source: "rules", method: "rules:case_number", model: null },
      { id: 6, case_document_id: "d1", passage_id: 1, page: 1, kind: "key_fact", value: "A hearing was held", quote: "Hearing held on March 3, 2025", quote_start: PAGE.indexOf("Hearing held"), source: "model", method: "model:findings-v1", model: "m" },
      { id: 7, case_document_id: "dX", passage_id: 2, page: 1, kind: "person", value: "X", quote: "private", quote_start: 0, source: "rules", method: "r", model: null },
    ],
  };

  afterEach(() => vi.unstubAllEnvs());

  it("writes LocalRAG-style records and leaves out anything not on a listed document", () => {
    const records = caseExportRecords(input);
    expect(records.map((r) => r.record)).toEqual(["manifest", "document", "chunk", "entity", "mention", "claim"]);
    expect(JSON.stringify(records)).not.toContain("private text");
    expect(records.find((r) => r.record === "chunk")).toMatchObject({ id: "chunk:1", locator: "page 1", ordinal: 0 });
  });

  it("seals the file and notices any change", () => {
    const text = buildCaseExportJsonl(input);
    expect(verifyCaseExportJsonl(text)).toEqual({ ok: true, signed: false, records: 6 });
    expect(verifyCaseExportJsonl(text.replace("A hearing was held", "No hearing was held"))).toMatchObject({ ok: false, reason: "records_changed" });
    const lines = text.trimEnd().split("\n");
    expect(verifyCaseExportJsonl([...lines.slice(0, 2), ...lines.slice(3)].join("\n"))).toMatchObject({ ok: false });
  });

  it("records in the sealed manifest that a side's own private documents are included", () => {
    const own = { id: "d2", title: "Notes", filed_on: null, side_id: "s1", visibility: "side", content_sha256: "cd" };
    const plain = caseExportRecords(input)[0];
    expect(plain).toMatchObject({ scope: "shared_documents_only", private_material: { included: false } });
    const text = buildCaseExportJsonl({ ...input, ownPrivateOf: "s1", documents: [...input.documents, own] });
    const manifest = JSON.parse(text.split("\n")[0]);
    expect(manifest).toMatchObject({ scope: "shared_and_own_side_private", private_material: { included: true, side_id: "s1", documents: 1 } });
    expect(verifyCaseExportJsonl(text)).toMatchObject({ ok: true });
    expect(verifyCaseExportJsonl(text.replace('"included":true', '"included":false'))).toMatchObject({ ok: false });
  });

  it("refuses private documents it was not asked for, and any other side's", () => {
    const own = { id: "d2", title: "Notes", filed_on: null, side_id: "s1", visibility: "side", content_sha256: "cd" };
    expect(() => caseExportRecords({ ...input, documents: [own] })).toThrow();
    expect(() => caseExportRecords({ ...input, ownPrivateOf: "s2", documents: [own] })).toThrow();
  });

  it("signs with the manifest key and checks the signature", () => {
    vi.stubEnv("MANIFEST_SIGNING_KEY", crypto.randomBytes(32).toString("hex"));
    const text = buildCaseExportJsonl(input);
    const seal = JSON.parse(text.trimEnd().split("\n").pop() as string);
    expect(verifyCaseExportJsonl(text, { publicKeyHex: seal.signature.public_key })).toMatchObject({ ok: true, signed: true });
    expect(verifyCaseExportJsonl(text, { publicKeyHex: "00".repeat(32) })).toMatchObject({ ok: false, reason: "other_key" });
  });
});
