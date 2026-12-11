// Made-up case data only: no names, numbers or facts from any real matter.
import { describe, expect, it } from "vitest";
import { sealManifest } from "../../../lib/manifestSigning";
import { buildContext, type BoardResponse } from "../cases.board";
import { buildProofReport, buildTimeline, dateOf, type ProofDocument } from "../cases.proof";
import { buildReportBody, reportCsv } from "../cases.report";
import type { CaseEvaluation } from "../cases.manifest";
import type { EntryRow } from "../cases.requirements";

const AGENCY = "00000000-0000-4000-8000-00000000000a";
const PARENT = "00000000-0000-4000-8000-00000000000f";
const DOC_SHARED = "10000000-0000-4000-8000-000000000001";
const DOC_PRIVATE = "10000000-0000-4000-8000-000000000002";
const DOC_WITHDRAWN = "10000000-0000-4000-8000-000000000003";

const documents: ProofDocument[] = [
  { id: DOC_SHARED, title: "Visit log, spring", side_id: AGENCY, visibility: "shared", filed_on: "2099-03-02", withdrawn_at: null, page_count: 4 },
  { id: DOC_PRIVATE, title: "My notes", side_id: PARENT, visibility: "side", filed_on: "2099-03-03", withdrawn_at: null, page_count: 2 },
  { id: DOC_WITHDRAWN, title: "Old upload", side_id: PARENT, visibility: "shared", filed_on: "2099-01-01", withdrawn_at: "2099-01-02T00:00:00Z", page_count: 1 },
];

let seq = 0;
function entry(kind: string, body: Record<string, unknown>, extra: Partial<EntryRow> = {}): EntryRow {
  seq += 1;
  return {
    id: `e${String(seq).padStart(2, "0")}`,
    case_id: "c1",
    side_id: PARENT,
    visibility: "shared",
    supersedes_id: null,
    withdrawn_at: null,
    withdrawn_by: null,
    created_at: `2099-04-${String(seq).padStart(2, "0")}T00:00:00Z`,
    author_user_id: null,
    kind,
    body,
    ...extra,
  };
}

function fixture() {
  seq = 0;
  const entries = [
    entry("visit", { text: "Visit held for two hours", on: "2099-03-01", evidence: [{ case_document_id: DOC_SHARED, page: 2 }] }),
    entry("statement", { text: "The worker cancelled the visit", occurred_on: "2099-03-08", evidence: [{ case_document_id: DOC_SHARED }] }),
    entry("communication", { text: "Asked for the visit schedule", sent_on: "2099-03-05", evidence: [{ case_document_id: DOC_PRIVATE, page: 1 }] }),
    entry("barrier", { text: "No bus runs to the visit site", raised_on: "2099-02-20" }),
    entry("statement", { text: "Placement report was late", occurred_on: "2099-02-25", evidence: [{ case_document_id: DOC_SHARED, page: 9 }] }),
    entry("statement", { text: "Records were filed", evidence: [{ case_document_id: DOC_WITHDRAWN, page: 1 }] }),
    entry("statement", { text: "Agency says visit attended", occurred_on: "2099-03-01", evidence: [{ case_document_id: DOC_SHARED, page: 3 }] }, { side_id: AGENCY }),
    entry("statement", { text: "Parent private draft", occurred_on: "2099-03-04" }, { visibility: "side" }),
    entry("statement", { text: "Withdrawn statement", occurred_on: "2099-03-04" }, { withdrawn_at: "2099-04-30T00:00:00Z" }),
    entry("report_signoff", { text: "Signed", as_of: "2099-04-01", report_digest: "0".repeat(64) }),
    entry("statement", { text: "They fabricated the visit notes", occurred_on: "2099-03-09" }),
  ];
  const responses: BoardResponse[] = [
    { entry_id: "e07", side_id: PARENT, response: "dispute", created_at: "2099-04-20T00:00:00Z" },
    { entry_id: "e01", side_id: AGENCY, response: "confirm", created_at: "2099-04-20T00:00:00Z" },
  ];
  const ctx = buildContext({
    sides: [
      { id: AGENCY, kind: "agency", has_members: true },
      { id: PARENT, kind: "parent", has_members: true },
    ],
    entries,
    responses,
  });
  const board = {
    orders: [
      {
        id: "o1",
        order_kind: "dispositional",
        title: "Dispositional order",
        created_at: "2099-01-10T00:00:00Z",
        operative_version_id: "v1",
        versions: [
          { id: "v1", entry_id: "ov1", side_id: AGENCY, visibility: "shared", withdrawn_at: null, standing: "entered", version_no: 1, signed_on: "2099-01-15", effective_on: "2099-01-20", case_document_id: DOC_SHARED },
          { id: "v2", entry_id: "ov2", side_id: PARENT, visibility: "side", withdrawn_at: null, standing: "draft", version_no: 2, signed_on: "2099-02-01", effective_on: null, case_document_id: null },
        ],
      },
    ],
  } as unknown as CaseEvaluation["board"];
  return { entries, ctx, board, responses };
}

describe("dateOf", () => {
  it("reads each kind's own date field, then occurred_on, then a dated case fact", () => {
    expect(dateOf(entry("communication", { sent_on: "2099-01-02", occurred_on: "2099-01-01" }))).toEqual({ on: "2099-01-02", from: "sent_on" });
    expect(dateOf(entry("note", { occurred_on: "2099-01-01" }))).toEqual({ on: "2099-01-01", from: "occurred_on" });
    expect(dateOf(entry("case_fact", { fact: "removedOn", value: "2099-01-05" }))).toEqual({ on: "2099-01-05", from: "value" });
    expect(dateOf(entry("note", { occurred_on: "soon" }))).toBeNull();
  });
});

describe("buildProofReport", () => {
  it("supports only statements that cite a page of a shared live document and are not disputed", () => {
    const { entries, ctx, board } = fixture();
    const proof = buildProofReport({ entries, ctx, board, documents, sharedOnly: true });
    expect(proof.supported.map((l) => l.entry_id)).toEqual(["e01"]);
    expect(proof.supported[0].citations[0]).toMatchObject({ title: "Visit log, spring", page: 2, usable: true });

    const reasons = Object.fromEntries(proof.not_yet_proven.map((l) => [l.entry_id, l.reasons]));
    expect(reasons).toEqual({
      e02: ["no_page_cited"],
      e03: ["cited_document_not_available"],
      e04: ["no_document_cited"],
      e05: ["page_beyond_document"],
      e06: ["cited_document_not_available"],
      e07: ["disputed"],
      e11: ["no_document_cited"],
    });
    expect(proof.not_yet_proven.find((l) => l.entry_id === "e07")?.disputed_by).toEqual([PARENT]);
  });

  it("leaves out drafts, withdrawn statements and record-keeping kinds", () => {
    const { entries, ctx, board } = fixture();
    const proof = buildProofReport({ entries, ctx, board, documents, sharedOnly: true });
    const ids = [...proof.supported, ...proof.not_yet_proven].map((l) => l.entry_id);
    expect(ids).not.toContain("e08");
    expect(ids).not.toContain("e09");
    expect(ids).not.toContain("e10");
  });

  it("puts dated lines first in date order and undated lines last", () => {
    const { entries, ctx, board } = fixture();
    const proof = buildProofReport({ entries, ctx, board, documents, sharedOnly: true });
    expect(proof.not_yet_proven.map((l) => l.on)).toEqual(["2099-02-20", "2099-02-25", "2099-03-01", "2099-03-05", "2099-03-08", "2099-03-09", null]);
  });

  it("flags an uncited accusation and counts it", () => {
    const { entries, ctx, board } = fixture();
    const proof = buildProofReport({ entries, ctx, board, documents, sharedOnly: true });
    const line = proof.not_yet_proven.find((l) => l.entry_id === "e11");
    expect(line?.safety.map((f) => f.category)).toEqual(["unsupported_accusation"]);
    expect(proof.safety_counts).toEqual({ unsupported_accusation: 1 });
  });

  it("carries the fixed sentences on what the sections do not mean", () => {
    const { entries, ctx, board } = fixture();
    const proof = buildProofReport({ entries, ctx, board, documents, sharedOnly: true });
    expect(proof.limits.supported).toMatch(/does not mean a court has found it true/);
    expect(proof.limits.not_yet_proven).toMatch(/does not mean the statement is false/);
  });
});

describe("buildTimeline", () => {
  it("orders filings, orders and statements by date, shared only for the report", () => {
    const { entries, ctx, board } = fixture();
    const timeline = buildTimeline({ entries, ctx, board, documents, sharedOnly: true });
    expect(timeline.events.map((e) => [e.on, e.key])).toEqual([
      ["2099-01-15", "order:v1:signed"],
      ["2099-01-20", "order:v1:effective"],
      ["2099-02-20", "entry:e04"],
      ["2099-02-25", "entry:e05"],
      ["2099-03-01", "entry:e01"],
      ["2099-03-01", "entry:e07"],
      ["2099-03-02", `document:${DOC_SHARED}`],
      ["2099-03-05", "entry:e03"],
      ["2099-03-08", "entry:e02"],
      ["2099-03-09", "entry:e11"],
    ]);
    expect(timeline.undated.map((u) => u.entry_id)).toEqual(["e06"]);
    expect(JSON.stringify(timeline)).not.toContain("private draft");
    expect(JSON.stringify(timeline)).not.toContain("My notes");
  });

  it("shows the reader's own drafts and private filings, marked, when not sealed", () => {
    const { entries, ctx, board } = fixture();
    const timeline = buildTimeline({ entries, ctx, board, documents, sharedOnly: false });
    const keys = timeline.events.map((e) => e.key);
    expect(keys).toContain("entry:e08");
    expect(keys).toContain("order:v2:signed");
    expect(timeline.events.find((e) => e.key === `document:${DOC_PRIVATE}`)?.visibility).toBe("side");
    expect(keys).not.toContain(`document:${DOC_WITHDRAWN}`);
    expect(keys).not.toContain("entry:e09");
  });
});

describe("report with phase D sections", () => {
  function evaluation(): CaseEvaluation {
    const { entries, ctx, board } = fixture();
    return {
      board: {
        ...board,
        case: { case_id: "c1", title: "In re Example", case_number: "2099XX0001", jurisdiction: "us-wi", status: "active", side_id: PARENT, side_kind: "parent" },
        sides: [{ id: AGENCY, kind: "agency", label: "Agency" }, { id: PARENT, kind: "parent", label: "Parent" }],
        requirements: [],
      },
      day: "2099-05-01",
      loaded: null,
      result: null,
      tracks: {
        visitation: { status: "active", totals: {}, suspensions: [] },
        permanency: { current: null, history: [], conflict: false, goal_changed_without_order: false, out_of_home: null, removed_on: null, months_in_care_last_22_months: null, fifteen_of_22_on: null },
        barriers: [], assistance: [], communications: [],
      },
      entries,
      responses: [],
      ctx,
    } as unknown as CaseEvaluation;
  }

  it("seals the timeline and proof into the report and writes them to the CSV", () => {
    const shared = documents.filter((d) => d.visibility === "shared");
    const report = sealManifest(buildReportBody(evaluation(), shared));
    expect(report.format).toBe("nora-case-report-v2");
    expect(report.proof.supported).toHaveLength(1);
    const csv = reportCsv(report);
    expect(csv).toContain("supported,e01,Visit held for two hours");
    expect(csv).toContain("Visit log, spring p. 2");
    expect(csv).toContain("not yet proven,e04");
    expect(csv).toContain("timeline,order:v1:signed");
  });
});
