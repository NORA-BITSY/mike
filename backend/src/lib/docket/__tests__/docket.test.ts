import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { getPack } from "../../jurisdictionPacks";
import { extractPdfPageTexts } from "../../pdfText";
import {
  analyzeDocket,
  classifyDocument,
  claudeBoundaryModel,
  decidePair,
  extractFacts,
  isAllowedBoundaryModel,
  pageSignals,
  parseBoundaryAnswer,
  splitPages,
  stripStamps,
  type BoundaryModel,
} from "..";
import { boundaryModelFromEnv } from "../boundaryModel";

const pack = getPack("us-wi-chips")!.pack;

const stamp = (doc: number, page: number, of: number, kind = "Filed") =>
  `Case 2099JC000123 Document ${doc} ${kind} 03-01-2099 Page ${page} of ${of}`;

describe("page signals", () => {
  it("reads the clerk's stamp, the caption and the form footer", () => {
    const s = pageSignals(
      [
        stamp(22, 1, 2),
        "DATE SIGNED: March 1, 2099",
        "Electronically signed by Hon. Fictional Judge",
        "STATE OF WISCONSIN, CIRCUIT COURT, LAKESHORE COUNTY",
        "Order for Temporary Physical Custody",
        "(If the child is subject to ICWA, use form IW-1711 instead.)",
        "JD-1711, 05/24 Order for Temporary Physical Custody",
      ].join("\n"),
      4,
    );
    expect(s).toMatchObject({
      index: 4,
      stampCase: "2099JC000123",
      stampDocNos: [22],
      stampDate: "2099-03-01",
      stampKind: "filed",
      caption: true,
      eSigned: true,
      dateSigned: "2099-03-01",
    });
    // A form named in running text is not the page's form.
    expect(s.footerForms).toEqual(["JD-1711"]);
    expect(s.pageOf).toContainEqual({ page: 1, of: 2 });
  });

  it("reads a scanned stamp run into a fax header", () => {
    const s = pageSignals("9-Nov-2099 06:Case 2099JC0001235Z From X PatrickDocument 118 Scanned 11-19-2099 Page 1 of 3", 0);
    expect(s.stampDocNos).toEqual([118]);
    expect(s.stampKind).toBe("scanned");
    // Two stamps run together by OCR: a filing that attaches an earlier one.
    expect(pageSignals("Case 2099JC000123Case 2099TP000003 Document 275Document 48 Scanned 10-21-2099", 1).stampDocNos).toEqual([275, 48]);
  });

  it("sees a PROPOSED watermark as letters or as a word run into text", () => {
    expect(pageSignals("3. A.PROPOSED The concurrent goal", 0).proposedWatermark).toBe(true);
    expect(pageSignals("P\nR\nO\nP\nO\nS\nE\nD\nbody", 0).proposedWatermark).toBe(true);
    expect(pageSignals("PROPOSED ORDER ON MOTION", 0).proposedWatermark).toBe(false);
  });

  it("strips stamp lines to imitate a copy that was never e-filed", () => {
    expect(stripStamps(`${stamp(1, 1, 1)}\nBody`).trim()).toBe("Body");
  });
});

describe("splitter rules", () => {
  const sig = (text: string, i: number) => pageSignals(text, i);

  it("lets the stamp decide, and keeps an attached earlier filing with its filing", () => {
    expect(decidePair(sig(stamp(5, 1, 2), 0), sig(stamp(5, 2, 2), 1))).toMatchObject({ boundary: false, reason: "stamp_docno" });
    expect(decidePair(sig(stamp(5, 2, 2), 0), sig(stamp(6, 1, 1), 1))).toMatchObject({ boundary: true, reason: "stamp_docno" });
    // An attachment page carries its own stamp and the attaching filing's.
    expect(
      decidePair(sig(stamp(7, 1, 3), 0), sig(`${stamp(7, 2, 3)}\n${stamp(3, 1, 1)}`, 1)),
    ).toMatchObject({ boundary: false });
  });

  it("starts a new item where a stamped page meets an unstamped one, but not at a blank page", () => {
    const exhibit = "EXHIBIT A  Letter to the case manager, with enough words to read";
    // An exhibit filed as its own docket entry follows its motion: both stamped, the numbers decide.
    expect(decidePair(sig(stamp(250, 2, 2), 0), sig(`${stamp(251, 1, 1)}\n${exhibit}`, 1))).toMatchObject({
      boundary: true,
      reason: "stamp_docno",
    });
    // An unstamped upload next to a court filing, either way round.
    expect(decidePair(sig(`${stamp(250, 2, 2)}\nbody text of the motion`, 0), sig(exhibit, 1))).toMatchObject({
      boundary: true,
      reason: "stamp_presence",
    });
    expect(decidePair(sig(exhibit, 0), sig(`${stamp(9, 1, 3)}\nbody`, 1))).toMatchObject({ boundary: true, reason: "stamp_presence" });
    // A blank scan inside a filing has no text to carry the stamp.
    expect(decidePair(sig(`${stamp(9, 1, 3)}\nbody`, 0), sig("", 1))).toMatchObject({ boundary: false, reason: "blank" });
  });

  it("uses page numbering, captions and form changes without a stamp", () => {
    expect(decidePair(sig("Page 1 of 3", 0), sig("Page 2 of 3", 1))).toMatchObject({ boundary: false, reason: "page_sequence" });
    expect(decidePair(sig("Page 3 of 3", 0), sig("Page 1 of 2", 1))).toMatchObject({ boundary: true, reason: "page_one_of" });
    expect(decidePair(sig("text", 0), sig("STATE OF WISCONSIN\n\nCIRCUIT COURT - LAKESHORE COUNTY", 1))).toMatchObject({
      boundary: true,
      reason: "caption",
    });
    expect(decidePair(sig("JD-1724(CCAP), 02/2018 Notice", 0), sig("JD-1711, 05/24 Order", 1))).toMatchObject({
      boundary: true,
      reason: "form_changed",
    });
    expect(decidePair(sig("a letter with enough words to read", 0), sig("more of it, with enough words too", 1))).toBeNull();
  });

  it("asks the model only about open pairs, and keeps them together without one", async () => {
    const texts = ["Dear counsel, enclosed please find the records", "Second page of the letter, with more words", "INVOICE 1956 for services rendered in March"];
    const none = await splitPages(texts);
    expect(none.segments.map((s) => [s.firstPage, s.lastPage])).toEqual([[0, 2]]);
    expect(none.undecided).toBe(2);

    const decide = vi.fn(async (q: { page: number }) => ({ newDocument: q.page === 2, confidence: 0.9 }));
    const model: BoundaryModel = { id: "stub", decide };
    const withModel = await splitPages(texts, { model });
    expect(decide).toHaveBeenCalledTimes(2);
    expect(withModel.segments.map((s) => [s.firstPage, s.lastPage, s.reason])).toEqual([
      [0, 1, "first_page"],
      [2, 2, "model"],
    ]);
    expect(withModel.modelDecided).toBe(2);
  });

  it("does not take a low-confidence model answer", async () => {
    const model: BoundaryModel = { id: "stub", decide: async () => ({ newDocument: true, confidence: 0.2 }) };
    const r = await splitPages(["first page with enough words on it", "second page with enough words on it"], { model });
    expect(r.segments).toHaveLength(1);
  });
});

describe("boundary model", () => {
  it("is off unless DOCKET_SPLIT_MODEL names a Claude model", () => {
    expect(boundaryModelFromEnv({})).toBeNull();
    expect(boundaryModelFromEnv({ DOCKET_SPLIT_MODEL: "off" })).toBeNull();
    expect(boundaryModelFromEnv({ DOCKET_SPLIT_MODEL: "claude-haiku-5-5" })?.id).toBe("claude-haiku-5-5");
    expect(() => boundaryModelFromEnv({ DOCKET_SPLIT_MODEL: "gpt-5" })).toThrow();
    expect(isAllowedBoundaryModel("bedrock/us.anthropic.claude-haiku-5-5-v1:0")).toBe(true);
    expect(isAllowedBoundaryModel("bedrock/meta.llama3")).toBe(false);
  });

  it("reads only the JSON it asked for", () => {
    expect(parseBoundaryAnswer('{"new_document": true, "confidence": 0.8}')).toEqual({ newDocument: true, confidence: 0.8 });
    expect(parseBoundaryAnswer('Sure: {"new_document": false}')).toEqual({ newDocument: false, confidence: 0 });
    expect(parseBoundaryAnswer("yes")).toBeNull();
    expect(parseBoundaryAnswer('{"new_document": "yes"}')).toBeNull();
  });

  it("sends the two page ends through the provider layer, and treats a failure as no answer", async () => {
    const complete = vi.fn(async () => '{"new_document": true, "confidence": 0.7}');
    const model = claudeBoundaryModel("bedrock/us.anthropic.claude-haiku-5-5-v1:0", complete);
    await expect(model.decide({ page: 1, before: "end of A", after: "start of B" })).resolves.toEqual({
      newDocument: true,
      confidence: 0.7,
    });
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ model: "bedrock/us.anthropic.claude-haiku-5-5-v1:0", user: expect.stringContaining("start of B") }),
    );
    const failing = claudeBoundaryModel("claude-haiku-5-5", async () => {
      throw new Error("network");
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(failing.decide({ page: 1, before: "a", after: "b" })).resolves.toBeNull();
    spy.mockRestore();
  });
});

describe("classifier", () => {
  const classify = (texts: string[]) =>
    classifyDocument(pack.documents, texts, texts.map((t, i) => pageSignals(t, i)));

  it("trusts the footer form first", () => {
    const c = classify(["Genevieve Example Some heading\nJC-1611T, 11/23 Dispositional Order - Protection or Services with TPR Notice"]);
    expect(c).toMatchObject({ documentTypeId: "dispositional_order_tpr_notice", method: "form", formNumber: "JC-1611T", courtOrder: true });
  });

  it("uses the pack's extra form hints", () => {
    expect(classify(["x\nJD-1724(CCAP), 02/2018 Notice of Hearing (Juvenile)"]).documentTypeId).toBe("notice_of_hearing");
    expect(classify(["x\nJD-1791T, 12/24 Permanency Hearing Order with TPR Notice"]).documentTypeId).toBe(
      "permanency_hearing_order",
    );
  });

  it("falls back to the heading, but not for a motion about the thing", () => {
    expect(classify([`${stamp(9, 1, 1)}\nIN THE INTEREST OF\nCA-120 NOTICE OF APPEAL\nbody`]).documentTypeId).toBe(
      "notice_of_appeal",
    );
    expect(classify(["MOTION TO REVISE DISPOSITIONAL ORDER\nThe father moves..."]).documentTypeId).toBeNull();
    expect(classify(["Unsigned Notice of Appeal\nWISCONSIN COURT OF APPEALS"]).documentTypeId).toBeNull();
    expect(classify(["Judge's Response to Request to Change Placement/Revise Dispositional Order"]).documentTypeId).toBeNull();
  });

  it("tells a signed order from a proposed one on the same form", () => {
    const form = "JD-1791T, 12/24 Permanency Hearing Order with TPR Notice";
    const signed = classify([`${stamp(9, 1, 1)}\nDATE SIGNED: May 1, 2099\nElectronically signed by Judge\n${form}`]);
    expect(signed).toMatchObject({ courtOrder: true, signed: true, genre: "order" });
    const proposed = classify([`${stamp(9, 1, 1)}\nBY THE COURT:\n3. A.PROPOSED The concurrent goal\n${form}`]);
    expect(proposed).toMatchObject({ courtOrder: true, signed: false, genre: "proposed_order" });
    const paper = classify([`${stamp(9, 1, 1, "Scanned")}\nBY THE COURT\n${form}`]);
    expect(paper.signed).toBe(true);
    const unstampedParty = classify([`${stamp(9, 1, 1)}\nBY THE COURT:\n${form}`]);
    expect(unstampedParty.signed).toBe(false);
  });

  it("leaves what the pack does not list unclassified, with a genre", () => {
    const c = classify(["Invoice\nInvoice Number 1956"]);
    expect(c).toMatchObject({ documentTypeId: null, method: "none", genre: "invoice" });
  });
});

describe("extractors", () => {
  const run = (documentTypeId: string, texts: string[]) =>
    extractFacts({ documentTypeId, texts, pages: texts.map((t, i) => pageSignals(t, i)) });

  it("reads the hearing date of a permanency hearing order as an item", () => {
    const facts = run("permanency_hearing_order", ["A hearing was held on [Date] November 24, 2099 , which is the effective date"]);
    expect(facts).toEqual([
      expect.objectContaining({ collection: "permanencyHearings", itemKey: "2099-11-24", fact: "on", value: "2099-11-24" }),
      expect.objectContaining({ collection: "permanencyHearings", itemKey: "2099-11-24", fact: "held", value: true }),
    ]);
  });

  it("reads a dispositional order's signing date and the petition's filing date", () => {
    const disp = run("dispositional_order_tpr_notice", ["DATE SIGNED: January 29, 2099\nThis dispositional hearing was held on [Date] January 28, 2099"]);
    expect(disp).toContainEqual(expect.objectContaining({ fact: "dispositionalOrderOn", value: "2099-01-29" }));
    expect(disp).toContainEqual(expect.objectContaining({ fact: "outOfHomePlacement", value: true }));
    const petition = run("chips_petition", [`${stamp(3, 1, 4)}\nIN THE INTEREST OF\nAda Example\nDate of birth: 02-01-2098`]);
    expect(petition).toContainEqual(expect.objectContaining({ fact: "petitionFiledOn", value: "2099-03-01" }));
    expect(petition).toContainEqual(expect.objectContaining({ fact: "childBirthDate", value: "2098-02-01" }));
  });

  it("says nothing for a type it has no extractor for, except an ICWA form", () => {
    expect(run("gal_statement", ["Statement"])).toEqual([]);
    expect(run("gal_statement", ["IW-1799, 01/20 Statement"])).toEqual([
      expect.objectContaining({ fact: "isIndianChild", value: true }),
    ]);
  });

  it("never proposes a date that is not a real date", () => {
    expect(run("permanency_hearing_order", ["A hearing was held on [Date] 02/30/2099 ,"])).toEqual([]);
  });
});

describe("a fictional bundle, read through pdf.js", () => {
  it("splits it on the stamps, types each filing and reads its facts", async () => {
    const bytes = readFileSync(join(__dirname, "fixtures", "fictional-bundle.pdf"));
    const texts = await extractPdfPageTexts(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(texts).toHaveLength(4);
    const analysis = await analyzeDocket(pack, texts!);
    expect(
      analysis.segments.map((s) => [s.firstPage, s.lastPage, s.classification.documentTypeId, s.classification.signed]),
    ).toEqual([
      [0, 0, "notice_of_hearing", null],
      [1, 2, "tpc_order", true],
      [3, 3, "permanency_hearing_order", false],
    ]);
    expect(analysis.segments[0].itemKey).toBe("2099-04-02");
    expect(analysis.segments[1].facts.map((f) => [f.fact, f.value])).toEqual(
      expect.arrayContaining([
        ["custodyDecisionAt", "2099-03-01"],
        ["removedFromHome", true],
        ["childBirthDate", "2098-01-15"],
      ]),
    );
    // An unsigned order states nothing the court decided.
    expect(analysis.segments[2].facts).toEqual([]);
  });
});
