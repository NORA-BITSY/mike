import { describe, expect, it } from "vitest";
import {
  buildContext,
  type BoardEntry,
  type BoardResponse,
  type BoardSide,
} from "../cases.board";
import {
  deriveRecordStatus,
  type RecordEvent,
  type RecordEventRow,
} from "../cases.recordStatus";

// Pure derivation of a document's court record status. Who can see which
// events is decided by the database (nora_case_record_events_for) and proved
// in src/__tests__/sql/nora-case-record-status.isolation.sql. All data here
// is made up.

const PETITIONER = "side-petitioner";
const RESPONDENT = "side-respondent";
const COURT = "side-court";
const DOC = "doc-order";
const OTHER = "doc-other";

const sides = (courtSeated: boolean): BoardSide[] => [
  { id: PETITIONER, kind: "parent", has_members: true },
  { id: RESPONDENT, kind: "agency", has_members: true },
  { id: COURT, kind: "court", has_members: courtSeated },
];

let clock = 0;
const at = () => `2026-12-11T00:00:${String(clock++).padStart(2, "0")}Z`;

type Step = {
  event: RecordEvent;
  on: string;
  side?: string;
  visibility?: "shared" | "side";
  effective?: string;
  related?: string;
  doc?: string;
  withdrawn?: boolean;
};

function record(steps: Step[], responses: Array<[number, string, BoardResponse["response"]]> = [], courtSeated = true) {
  const entries: BoardEntry[] = [];
  const events: RecordEventRow[] = [];
  steps.forEach((step, i) => {
    const created = at();
    entries.push({
      id: `e${i}`,
      side_id: step.side ?? COURT,
      visibility: step.visibility ?? "shared",
      supersedes_id: null,
      withdrawn_at: step.withdrawn ? created : null,
      created_at: created,
    });
    events.push({
      id: `r${i}`,
      case_id: "case",
      case_document_id: step.doc ?? DOC,
      entry_id: `e${i}`,
      event: step.event,
      occurred_on: step.on,
      effective_on: step.effective ?? null,
      related_document_id: step.related ?? null,
      created_at: created,
    });
  });
  const ctx = buildContext({
    sides: sides(courtSeated),
    entries,
    responses: responses.map(([i, side, response]) => ({
      entry_id: `e${i}`,
      side_id: side,
      response,
      created_at: at(),
    })),
  });
  return (asOf = "2026-12-11") => deriveRecordStatus({ ctx, caseDocumentId: DOC, events, asOf });
}

describe("court record status", () => {
  it("is unrecorded with no events, and ignores events about other documents", () => {
    const s = record([{ event: "entered", on: "2026-01-05", doc: OTHER }])();
    expect(s.status).toBe("unrecorded");
    expect(s.operative).toBe("no");
    expect(s.basis).toBeNull();
    expect(s.timeline).toEqual([]);
  });

  it("treats a proposed order as a request, not an order", () => {
    const s = record([
      { event: "filed", on: "2026-01-02", side: PETITIONER },
      { event: "proposed", on: "2026-01-02", side: PETITIONER },
    ])();
    expect(s.status).toBe("proposed");
    expect(s.operative).toBe("no");
    expect(s.request_only).toBe(true);
    expect(s.basis).toBe("claimed");
  });

  it("keeps a declined order as evidence of the request only", () => {
    const s = record([
      { event: "proposed", on: "2026-01-02", side: PETITIONER },
      { event: "declined", on: "2026-01-20" },
    ])();
    expect(s.status).toBe("declined");
    expect(s.operative).toBe("no");
    expect(s.request_only).toBe(true);
    expect(s.since).toBe("2026-01-20");
  });

  it("does not treat signing as entry", () => {
    const s = record([{ event: "signed", on: "2026-02-01" }])();
    expect(s.status).toBe("signed");
    expect(s.operative).toBe("unconfirmed");
    expect(s.problems.map((p) => p.code)).toContain("entry_unconfirmed");
  });

  it("is operative once entered, from its effective day", () => {
    const run = record([
      { event: "signed", on: "2026-02-01" },
      { event: "entered", on: "2026-02-02", effective: "2026-03-01" },
    ]);
    expect(run("2026-02-15")).toMatchObject({ status: "entered", operative: "not_yet", effective_on: "2026-03-01" });
    expect(run("2026-03-01")).toMatchObject({ status: "entered", operative: "yes", basis: "court" });
  });

  it("suspends an order while stayed and restores it when the stay lifts", () => {
    const stayed = record([
      { event: "entered", on: "2026-02-02" },
      { event: "stayed", on: "2026-02-10", related: OTHER },
    ])();
    expect(stayed).toMatchObject({ status: "stayed", operative: "no", related: { stayed: OTHER } });
    const lifted = record([
      { event: "entered", on: "2026-02-02" },
      { event: "stayed", on: "2026-02-10" },
      { event: "stay_lifted", on: "2026-03-10" },
    ])();
    expect(lifted).toMatchObject({ status: "entered", operative: "yes", since: "2026-03-10" });
  });

  it("ends an order when vacated or superseded", () => {
    expect(record([
      { event: "entered", on: "2026-02-02" },
      { event: "vacated", on: "2026-04-01", related: OTHER },
    ])()).toMatchObject({ status: "vacated", operative: "no", related: { vacated: OTHER } });
    expect(record([
      { event: "entered", on: "2026-02-02" },
      { event: "superseded", on: "2026-05-01", related: OTHER },
    ])()).toMatchObject({ status: "superseded", operative: "no" });
  });

  it("never reads an appeal as a stay", () => {
    const s = record([
      { event: "entered", on: "2026-02-02" },
      { event: "appealed", on: "2026-02-20", side: PETITIONER, related: OTHER },
    ])();
    expect(s.status).toBe("entered");
    expect(s.operative).toBe("yes");
    expect(s.appeal).toEqual({ noticed_on: "2026-02-20", mandate_on: null });
    expect(s.problems.map((p) => p.code)).toContain("appeal_without_stay");
    expect(s.basis).toBe("claimed");
  });

  it("records a mandate only after an appeal, without changing the status", () => {
    const s = record([
      { event: "entered", on: "2026-02-02" },
      { event: "appealed", on: "2026-02-20" },
      { event: "mandate_issued", on: "2026-09-01" },
    ])();
    expect(s.status).toBe("entered");
    expect(s.appeal).toEqual({ noticed_on: "2026-02-20", mandate_on: "2026-09-01" });
    const orphan = record([
      { event: "entered", on: "2026-02-02" },
      { event: "mandate_issued", on: "2026-09-01" },
    ])();
    expect(orphan.appeal).toBeNull();
    expect(orphan.problems[0]).toMatchObject({ code: "out_of_order", entry_id: "e1" });
  });

  it("ignores steps that cannot follow, and says so", () => {
    const s = record([
      { event: "proposed", on: "2026-01-02", side: PETITIONER },
      { event: "stayed", on: "2026-01-03" },
      { event: "vacated", on: "2026-01-04" },
    ])();
    expect(s.status).toBe("proposed");
    expect(s.problems.map((p) => [p.code, p.entry_id])).toEqual([
      ["out_of_order", "e1"],
      ["out_of_order", "e2"],
    ]);
    expect(s.timeline.map((t) => t.counted)).toEqual([true, false, false]);
  });

  it("orders steps by the day they happened, not the day they were recorded", () => {
    const s = record([
      { event: "entered", on: "2026-02-02" },
      { event: "proposed", on: "2026-01-15", side: PETITIONER },
    ])();
    expect(s.status).toBe("entered");
    expect(s.timeline.map((t) => t.event)).toEqual(["proposed", "entered"]);
    expect(s.problems).toEqual([]);
  });

  it("flags a document recorded as both declined and entered", () => {
    const s = record([
      { event: "proposed", on: "2026-01-02", side: PETITIONER },
      { event: "declined", on: "2026-01-10", side: RESPONDENT },
      { event: "entered", on: "2026-01-11", side: PETITIONER },
    ])();
    expect(s.status).toBe("declined");
    expect(s.problems.map((p) => p.code)).toEqual(["conflict"]);
  });

  it("leaves a disputed step out and uses the weakest basis of the rest", () => {
    const s = record(
      [
        { event: "entered", on: "2026-02-02", side: RESPONDENT },
        { event: "stayed", on: "2026-02-10", side: PETITIONER },
      ],
      [[1, RESPONDENT, "dispute"]],
    )();
    expect(s.status).toBe("entered");
    expect(s.basis).toBe("claimed");
    expect(s.problems.map((p) => p.code)).toEqual(["disputed"]);
  });

  it("counts a court confirmation as court basis, and agreement when no court sits", () => {
    expect(record([{ event: "entered", on: "2026-02-02", side: RESPONDENT }], [[0, COURT, "confirm"]])().basis).toBe("court");
    expect(
      record([{ event: "entered", on: "2026-02-02", side: RESPONDENT }], [[0, PETITIONER, "confirm"]], false)().basis,
    ).toBe("agreed");
  });

  it("marks a private step, and skips withdrawn ones", () => {
    const s = record([
      { event: "entered", on: "2026-02-02" },
      { event: "appealed", on: "2026-02-20", side: PETITIONER, visibility: "side" },
      { event: "vacated", on: "2026-03-01", withdrawn: true },
    ])();
    expect(s.status).toBe("entered");
    expect(s.basis).toBe("private");
    expect(s.timeline.find((t) => t.event === "vacated")).toMatchObject({ standing: "withdrawn", counted: false });
  });

  it("takes a second side's record of the same step as support, not a new step", () => {
    const s = record([
      { event: "entered", on: "2026-02-02" },
      { event: "stayed", on: "2026-02-10" },
      { event: "entered", on: "2026-02-02", side: PETITIONER },
    ])();
    expect(s.status).toBe("stayed");
    expect(s.problems).toEqual([]);
    expect(s.timeline.every((t) => t.counted)).toBe(true);
  });
});
