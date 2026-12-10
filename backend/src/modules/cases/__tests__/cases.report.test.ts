import { describe, expect, it } from "vitest";
import { sealManifest } from "../../../lib/manifestSigning";
import { buildReportBody, reportCsv, signoffsOf } from "../cases.report";
import type { CaseEvaluation } from "../cases.manifest";

const AGENCY = "00000000-0000-4000-8000-00000000000a";
const PARENT = "00000000-0000-4000-8000-00000000000f";

function evaluation(readerSide: string, extra: Partial<CaseEvaluation> = {}): CaseEvaluation {
  const requirement = (id: string, visibility: string) => ({
    id, basis: "order", category: "service", status: "live", reached: "required", gaps: [],
    terms: { visibility, standing: "entered", body: { action: `act ${id}`, obligor_kind: "parent" } },
    stages: [{ stage: "required", state: "confirmed" }],
  });
  return {
    board: {
      case: { case_id: "c1", title: "In re A", case_number: "2099JC1", jurisdiction: "us-wi", status: "active", side_id: readerSide, side_kind: readerSide === AGENCY ? "agency" : "parent" },
      sides: [{ id: AGENCY, kind: "agency", label: "Department" }, { id: PARENT, kind: "parent", label: "Father" }],
      orders: [
        { id: "o1", title: "Dispositional order", order_kind: "dispositional", operative_version_id: "v1", versions: [{ id: "v1", visibility: "shared", withdrawn_at: null }] },
        { id: "o2", title: "Draft", order_kind: "other", operative_version_id: null, versions: [{ id: "v2", visibility: "side", withdrawn_at: null }] },
      ],
      requirements: [requirement("r1", "shared"), requirement(readerSide === AGENCY ? "agency-draft" : "parent-draft", "side")],
    },
    day: "2026-03-01",
    loaded: null,
    result: null,
    resolutions: { resolutions: [] },
    tracks: {
      visitation: { status: "active", totals: { recorded: 1 }, suspensions: [] },
      permanency: { current: null, history: [], conflict: false, goal_changed_without_order: false, out_of_home: true, removed_on: "2025-01-01", months_in_care_last_22_months: 14, fifteen_of_22_on: null },
      barriers: [], barrier_drafts: [{ root_id: "private" }], assistance: [], communications: [],
    },
    entries: [],
    responses: [],
    ctx: { superseded: new Set<string>() },
    ...extra,
  } as unknown as CaseEvaluation;
}

describe("buildReportBody", () => {
  it("is the same report, with the same digest, whichever side reads it", () => {
    const fromAgency = sealManifest(buildReportBody(evaluation(AGENCY)));
    const fromParent = sealManifest(buildReportBody(evaluation(PARENT)));
    expect(fromAgency.digest.value).toMatch(/^[0-9a-f]{64}$/);
    expect(fromAgency.digest).toEqual(fromParent.digest);
  });

  it("leaves out private requirements and orders with no shared version", () => {
    const body = buildReportBody(evaluation(AGENCY));
    expect(body.requirements.map((r) => r.id)).toEqual(["r1"]);
    expect(body.orders.map((o) => o.id)).toEqual(["o1"]);
    expect(JSON.stringify(body)).not.toContain("private");
  });
});

describe("signoffsOf", () => {
  it("lists live shared sign-offs and marks those naming this report", () => {
    const base = evaluation(AGENCY);
    const report = sealManifest(buildReportBody(base));
    const entry = (id: string, side: string, digest: string, extra: Record<string, unknown> = {}) => ({
      id, kind: "report_signoff", side_id: side, visibility: "shared", withdrawn_at: null, created_at: `2026-03-0${id.length}T00:00:00Z`,
      body: { as_of: "2026-03-01", report_digest: digest }, ...extra,
    });
    const signoffs = signoffsOf(
      evaluation(AGENCY, {
        entries: [
          entry("a", PARENT, report.digest.value),
          entry("bb", AGENCY, "0".repeat(64)),
          entry("ccc", AGENCY, report.digest.value, { withdrawn_at: "2026-03-02T00:00:00Z" }),
        ] as unknown as CaseEvaluation["entries"],
      }),
      report,
    );
    expect(signoffs.map((s) => [s.entry_id, s.side_label, s.matches])).toEqual([["bb", "Department", false], ["a", "Father", true]]);
  });
});

describe("reportCsv", () => {
  it("writes one row per requirement and ends with the digest", () => {
    const report = sealManifest(buildReportBody(evaluation(AGENCY)));
    const lines = reportCsv(report).trimEnd().split("\r\n");
    expect(lines[0]).toBe("section,id,title,who,status,detail");
    expect(lines[1]).toContain("requirement,r1,act r1,parent");
    expect(lines.at(-1)).toContain(report.digest.value);
  });
});
