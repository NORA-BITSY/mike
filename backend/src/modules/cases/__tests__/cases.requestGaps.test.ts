import { describe, expect, it } from "vitest";
import { buildContext, type BoardResponse, type BoardSide } from "../cases.board";
import {
  INFERENCE_LIMIT,
  buildRequestGaps,
  categoryKey,
  expectedItemsOf,
  receiptOf,
} from "../cases.requestGaps";
import type { EntryRow } from "../cases.requirements";

// Made-up sides and records only.
const TENANT = "side-tenant";
const OFFICE = "side-office";

const sides: BoardSide[] = [
  { id: TENANT, kind: "parent", has_members: true },
  { id: OFFICE, kind: "agency", has_members: true },
];

let clock = 0;
function entry(over: Partial<EntryRow> & { id: string; kind: string; body: Record<string, unknown> }): EntryRow {
  clock += 1;
  return {
    case_id: "case",
    side_id: TENANT,
    author_user_id: "u",
    visibility: "shared",
    supersedes_id: null,
    withdrawn_at: null,
    withdrawn_by: null,
    created_at: `2026-11-01T00:00:${String(clock).padStart(2, "0")}Z`,
    ...over,
  };
}

const request = (id: string, expected: Array<{ category: string; label: string }>, over: Partial<EntryRow> = {}) =>
  entry({ id, kind: "request", body: { title: `Request ${id}`, sent_on: "2026-01-10", expected }, ...over });

const receipt = (
  id: string,
  requestId: string,
  categories: string[],
  over: Partial<EntryRow> = {},
  completeness = "not_said",
) =>
  entry({
    id,
    kind: "request_receipt",
    body: {
      request_entry_id: requestId,
      received_on: "2026-02-01",
      completeness,
      items: categories.map((category) => ({ category })),
    },
    ...over,
  });

const dispute = (entry_id: string, side_id: string): BoardResponse => ({
  entry_id,
  side_id,
  response: "dispute",
  created_at: "2026-11-02T00:00:00Z",
});

function report(entries: EntryRow[], responses: BoardResponse[] = [], reader = TENANT) {
  const ctx = buildContext({ sides, entries, responses });
  return buildRequestGaps({ ctx, entries, readerSideId: reader });
}

const LEDGER = { category: "rent_ledger", label: "Rent ledger" };
const REPORTS = { category: "inspection_reports", label: "Inspection reports" };

describe("categoryKey", () => {
  it("turns a label into a stable lower-case key", () => {
    expect(categoryKey("Visit logs (2026)")).toBe("visit_logs_2026");
    expect(categoryKey("  Case Notes  ")).toBe("case_notes");
    expect(categoryKey("!!!")).toBe("");
  });
});

describe("expectedItemsOf", () => {
  it("derives categories from labels and refuses duplicates", () => {
    const good = expectedItemsOf([{ label: "Rent ledger" }, { label: "Emails", category: "Email messages" }]);
    expect(good).toEqual({
      ok: true,
      value: [
        { category: "rent_ledger", label: "Rent ledger" },
        { category: "email_messages", label: "Emails" },
      ],
    });
    const dup = expectedItemsOf([{ label: "Rent ledger" }, { label: "rent ledger" }]);
    expect(dup.ok).toBe(false);
  });

  it("treats a missing list as none and refuses a non-list", () => {
    expect(expectedItemsOf(undefined)).toEqual({ ok: true, value: [] });
    expect(expectedItemsOf("everything").ok).toBe(false);
    expect(expectedItemsOf([{ category: "x" }]).ok).toBe(false);
  });
});

describe("receiptOf", () => {
  it("needs a day and a list, and defaults completeness to not_said", () => {
    const parsed = receiptOf({
      visibility: "shared",
      received_on: "2026-02-01",
      items: [{ category: "Rent ledger", case_document_id: "3F1C2B9A-0000-4000-8000-000000000001" }],
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        visibility: "shared",
        received_on: "2026-02-01",
        completeness: "not_said",
        responder_statement: null,
        items: [{ category: "rent_ledger", case_document_id: "3f1c2b9a-0000-4000-8000-000000000001" }],
        supersedes_id: null,
      },
    });
    expect(receiptOf({ visibility: "shared", items: [] }).ok).toBe(false);
    expect(receiptOf({ visibility: "shared", received_on: "2026-02-01" }).ok).toBe(false);
    expect(receiptOf({ visibility: "shared", received_on: "2026-02-01", items: [], completeness: "maybe" }).ok).toBe(
      false,
    );
    expect(
      receiptOf({ visibility: "shared", received_on: "2026-02-01", items: [{ category: "x", case_document_id: "nope" }] })
        .ok,
    ).toBe(false);
  });
});

describe("buildRequestGaps", () => {
  it("lists expected categories that have not come back, with the inference limit", () => {
    const out = report([request("r1", [LEDGER, REPORTS]), receipt("c1", "r1", ["rent_ledger"])]);
    expect(out.inference_limit).toBe(INFERENCE_LIMIT);
    expect(out.requests).toHaveLength(1);
    const gap = out.requests[0];
    expect(gap.status).toBe("gaps");
    expect(gap.missing).toEqual([REPORTS]);
    expect(gap.received_categories).toEqual(["rent_ledger"]);
    expect(out.counts.gaps).toBe(1);
  });

  it("says nothing_recorded before any receipt, and all_expected_seen once everything is in", () => {
    expect(report([request("r1", [LEDGER])]).requests[0].status).toBe("nothing_recorded");
    const done = report([
      request("r1", [LEDGER, REPORTS]),
      receipt("c1", "r1", ["rent_ledger"]),
      receipt("c2", "r1", ["inspection_reports", "photos"], { side_id: OFFICE }, "said_complete"),
    ]).requests[0];
    expect(done.status).toBe("all_expected_seen");
    expect(done.missing).toEqual([]);
    expect(done.unlisted).toEqual(["photos"]);
    expect(done.responder_said).toBe("said_complete");
  });

  it("does not count a receipt another side disputes", () => {
    const out = report(
      [request("r1", [LEDGER, REPORTS]), receipt("c1", "r1", ["rent_ledger", "inspection_reports"], { side_id: OFFICE })],
      [dispute("c1", TENANT)],
    ).requests[0];
    expect(out.status).toBe("nothing_recorded");
    expect(out.receipts[0].disputed).toBe(true);
    expect(out.missing).toEqual([LEDGER, REPORTS]);
  });

  it("follows a corrected request and its receipts across versions", () => {
    const out = report([
      request("r1", [LEDGER]),
      receipt("c1", "r1", ["rent_ledger"]),
      request("r2", [LEDGER, REPORTS], { supersedes_id: "r1" }),
    ]).requests;
    expect(out).toHaveLength(1);
    expect(out[0].entry_id).toBe("r2");
    expect(out[0].entry_ids).toEqual(["r1", "r2"]);
    expect(out[0].missing).toEqual([REPORTS]);
  });

  it("uses only the latest version of a corrected receipt", () => {
    const out = report([
      request("r1", [LEDGER, REPORTS]),
      receipt("c1", "r1", ["rent_ledger", "inspection_reports"]),
      receipt("c2", "r1", ["rent_ledger"], { supersedes_id: "c1" }),
    ]).requests[0];
    expect(out.receipts.map((r) => r.entry_id)).toEqual(["c2"]);
    expect(out.missing).toEqual([REPORTS]);
  });

  it("reports only the reader's own side's requests", () => {
    const entries = [request("r1", [LEDGER]), request("o1", [REPORTS], { side_id: OFFICE })];
    expect(report(entries).requests.map((r) => r.entry_id)).toEqual(["r1"]);
    expect(report(entries, [], OFFICE).requests.map((r) => r.entry_id)).toEqual(["o1"]);
  });

  it("leaves out withdrawn requests and withdrawn receipts", () => {
    const out = report([
      request("r1", [LEDGER], { withdrawn_at: "2026-11-03T00:00:00Z" }),
      request("r2", [LEDGER]),
      receipt("c1", "r2", ["rent_ledger"], { withdrawn_at: "2026-11-03T00:00:00Z" }),
    ]);
    expect(out.requests.map((r) => r.entry_id)).toEqual(["r2"]);
    expect(out.requests[0].status).toBe("nothing_recorded");
  });

  it("has nothing to compare when a request lists no expected items", () => {
    const out = report([request("r1", []), receipt("c1", "r1", ["rent_ledger"])]).requests[0];
    expect(out.status).toBe("no_expected_items");
    expect(out.unlisted).toEqual(["rent_ledger"]);
  });

  it("never suggests a next step: the report carries no action or ranking fields", () => {
    const out = report([request("r1", [LEDGER])]);
    const keys = new Set(Object.keys(out.requests[0]));
    for (const banned of ["action", "next_step", "rank", "score", "priority", "recommendation"]) {
      expect(keys.has(banned)).toBe(false);
    }
  });
});
