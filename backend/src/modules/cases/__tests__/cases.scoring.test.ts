import { describe, expect, it } from "vitest";
import { getPack, type ScoringDefinition } from "../../../lib/jurisdictionPacks";
import { scoreCase, type ScoringInput } from "../cases.scoring";
import type { CaseBoard, CaseRequirement } from "../cases.requirements";
import type { CaseTracks } from "../cases.tracks";

const AGENCY = "00000000-0000-4000-8000-00000000000a";
const PARENT = "00000000-0000-4000-8000-00000000000f";

function requirement(id: string, obligor: "agency" | "parent", states: Record<string, string>, extra: Partial<CaseRequirement> = {}): CaseRequirement {
  return {
    id,
    clause_id: null,
    order_id: null,
    basis: "order",
    category: "service",
    created_at: "2026-01-01T00:00:00Z",
    status: "live",
    clause_changed: false,
    terms: { visibility: "shared", standing: "entered", body: { action: `do ${id}`, obligor_kind: obligor } },
    prior_terms_entry_ids: [],
    stages: Object.entries(states).map(([stage, state]) => ({ stage, state, entry_ids: [], draft_entry_ids: [] })),
    reached: null,
    gaps: [],
    occurrences: [],
    claims: [],
    ...extra,
  } as unknown as CaseRequirement;
}

function board(requirements: CaseRequirement[]): CaseBoard {
  return {
    case: {} as CaseBoard["case"],
    sides: [
      { id: AGENCY, kind: "agency", has_members: true, label: "Department" },
      { id: PARENT, kind: "parent", has_members: true, label: "Father" },
    ],
    orders: [],
    requirements,
  };
}

function tracks(partial: Partial<CaseTracks>): CaseTracks {
  return {
    as_of: "2026-03-01",
    visitation: { visits: [] } as unknown as CaseTracks["visitation"],
    permanency: {} as CaseTracks["permanency"],
    barriers: [],
    barrier_drafts: [],
    assistance: [],
    assistance_drafts: [],
    communications: [],
    communication_drafts: [],
    ...partial,
  };
}

function def(measure: ScoringDefinition["items"][number]["measure"], subject: "agency" | "parent" | "record", weight = 1) {
  return { id: `${subject}-${measure}`, title: measure, description: "", measure, subject, weight, reference: null };
}

function run(items: ScoringDefinition["items"], partial: Partial<ScoringInput>) {
  return scoreCase({
    definition: { title: "t", disclaimer: "d", items },
    asOf: "2026-03-01",
    board: board([]),
    tracks: tracks({}),
    documents: null,
    pendingAfterDays: 14,
    ...partial,
  });
}

describe("scoreCase", () => {
  it("counts a requirement met when completed or verified is settled, and sets disputed ones aside", () => {
    const result = run([def("requirements_settled", "parent")], {
      board: board([
        requirement("r1", "parent", { completed: "confirmed" }),
        requirement("r2", "parent", { completed: "claimed", verified: "verified" }),
        requirement("r3", "parent", { completed: "claimed" }),
        requirement("r4", "parent", { completed: "disputed" }),
        requirement("r5", "agency", { completed: "confirmed" }),
        requirement("r6", "parent", { completed: "confirmed" }, { status: "removed_by_order" }),
        requirement("r7", "parent", { completed: "confirmed" }, {
          basis: "case_plan",
          terms: { visibility: "side", body: { action: "x", obligor_kind: "parent" } } as CaseRequirement["terms"],
        }),
      ]),
    });
    const item = result.items[0];
    expect([item.met, item.counted, item.disputed]).toEqual([2, 3, 1]);
    expect(item.score).toBeCloseTo(2 / 3, 4);
    expect(item.basis.map((b) => b.id)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(item.by_basis).toEqual({ order: { met: 2, counted: 3 } });
  });

  it("rates the agency on a parent's requirement by communicated and enabled", () => {
    const result = run([def("requirements_enabled", "agency")], {
      board: board([
        requirement("p1", "parent", { communicated: "confirmed", enabled: "verified" }),
        requirement("p2", "parent", { communicated: "confirmed", enabled: "claimed" }),
        requirement("a1", "agency", { communicated: "confirmed", enabled: "confirmed" }),
      ]),
    });
    expect([result.items[0].met, result.items[0].counted]).toEqual([1, 2]);
  });

  it("charges a missed visit to the agency or the parent by its cause, and sets conflicts aside", () => {
    const visit = (key: string, status: string, cause: string | null, conflict = false) => ({
      visit_key: key, on: key, statements: [], chosen: { status, cause }, conflict,
    });
    const visits = [
      visit("2026-01-01", "held", null),
      visit("2026-01-08", "cancelled", "agency"),
      visit("2026-01-15", "no_show", "parent"),
      visit("2026-01-22", "cancelled", "provider", true),
    ];
    const t = tracks({ visitation: { visits } as unknown as CaseTracks["visitation"] });
    const result = run([def("visits_not_missed", "agency"), def("visits_not_missed", "parent")], { tracks: t });
    expect([result.items[0].met, result.items[0].counted, result.items[0].disputed]).toEqual([2, 3, 1]);
    expect([result.items[1].met, result.items[1].counted]).toEqual([2, 3]);
  });

  it("counts only substantiated barriers, and treats asserted ones as pending", () => {
    const barrier = (id: string, substantiation: string, addressed: boolean) =>
      ({ root_id: id, text: id, category: "transport", status: "open", substantiation, addressed }) as unknown as CaseTracks["barriers"][number];
    const result = run([def("barriers_addressed", "agency")], {
      tracks: tracks({
        barriers: [barrier("b1", "confirmed", true), barrier("b2", "evidenced", false), barrier("b3", "asserted", false), barrier("b4", "disputed", false)],
      }),
    });
    const item = result.items[0];
    expect([item.met, item.counted, item.pending, item.disputed]).toEqual([1, 2, 1, 1]);
  });

  it("gives accepted help the pending window before counting it undelivered", () => {
    const offer = (id: string, accepted_on: string, delivery: string | null) =>
      ({ root_id: id, text: id, category: "transport", response: "accepted", delivery, accepted_on, conflict: false, offer: "confirmed" }) as unknown as CaseTracks["assistance"][number];
    const result = run([def("help_delivered", "agency")], {
      tracks: tracks({ assistance: [offer("h1", "2026-01-01", "provided"), offer("h2", "2026-01-01", null), offer("h3", "2026-02-25", null)] }),
    });
    const item = result.items[0];
    expect([item.met, item.counted, item.pending]).toEqual([1, 2, 1]);
  });

  it("measures replies against the date asked, else the pending window, for the side addressed", () => {
    const message = (id: string, to: string, sent_on: string, reply_by: string | null, replied_on: string | null) =>
      ({ root_id: id, subject: id, to_side_id: to, reply_requested: true, sent_on, reply_by, replied_on, disputed: false }) as unknown as CaseTracks["communications"][number];
    const result = run([def("replies_on_time", "agency")], {
      board: board([]),
      tracks: tracks({
        communications: [
          message("m1", AGENCY, "2026-01-01", "2026-01-05", "2026-01-04"),
          message("m2", AGENCY, "2026-01-01", null, "2026-01-20"),
          message("m3", AGENCY, "2026-02-20", null, null),
          message("m4", PARENT, "2026-01-01", null, null),
        ],
      }),
    });
    const item = result.items[0];
    expect([item.met, item.counted, item.pending]).toEqual([1, 2, 1]);
  });

  it("weights items within a subject and leaves a subject unscored when nothing can be counted", () => {
    const result = run(
      [def("requirements_settled", "parent", 3), def("visits_not_missed", "parent", 1), def("help_delivered", "agency")],
      { board: board([requirement("r1", "parent", { completed: "confirmed" })]) },
    );
    const parent = result.subjects.find((s) => s.subject === "parent")!;
    expect(parent).toEqual({ subject: "parent", score: 1, items_scored: 1, items_total: 2 });
    const agency = result.subjects.find((s) => s.subject === "agency")!;
    expect(agency.score).toBeNull();
  });

  it("scores the required documents present", () => {
    const result = run([def("documents_present", "record")], {
      documents: [
        { documentTypeId: "a", instanceKey: null, level: "required", title: "A", stage: "x", expectedForms: [], present: true, confirmed: true, ruleId: "r" },
        { documentTypeId: "b", instanceKey: "1", level: "required", title: "B", stage: "x", expectedForms: [], present: false, confirmed: false, ruleId: "r" },
        { documentTypeId: "c", instanceKey: null, level: "optional", title: "C", stage: "x", expectedForms: [], present: false, confirmed: false, ruleId: "r" },
      ],
    });
    expect(result.items[0].basis.map((b) => [b.id, b.outcome])).toEqual([["a", "met"], ["b:1", "unmet"]]);
  });

  it("runs every item of the Wisconsin pack on an empty record without scoring anything", () => {
    const definition = getPack("us-wi-chips", "0.1.0")!.pack.scoring!;
    const result = run(definition.items, {});
    expect(result.items).toHaveLength(definition.items.length);
    expect(result.items.every((item) => item.score === null)).toBe(true);
    expect(result.subjects.map((s) => s.subject)).toEqual(["agency", "parent", "record"]);
  });
});
