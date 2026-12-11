import { describe, expect, it } from "vitest";
import { evaluateCase, getPack } from "../../../lib/jurisdictionPacks";
import { buildContext, type BoardResponse, type BoardSide } from "../cases.board";
import { buildCaseInput } from "../cases.flags";
import type { CaseBoard, CaseRequirement, EntryRow } from "../cases.requirements";
import { daysFrom, deriveTracks, trackFlagInput, type TrackInput } from "../cases.tracks";

const FATHER = "side-father";
const AGENCY = "side-agency";
const COURT = "side-court";
const AS_OF = "2025-10-31";
const loaded = getPack("us-wi-chips")!;

const sides = (court = false): BoardSide[] => [
  { id: FATHER, kind: "parent", has_members: true },
  { id: AGENCY, kind: "agency", has_members: true },
  { id: COURT, kind: "court", has_members: court },
];

let clock = 0;
function entry(over: Partial<EntryRow> & { id: string; kind: string; body: Record<string, unknown> }): EntryRow {
  clock += 1;
  return {
    case_id: "case",
    side_id: FATHER,
    author_user_id: "u",
    visibility: "shared",
    supersedes_id: null,
    withdrawn_at: null,
    withdrawn_by: null,
    created_at: `2025-10-01T00:${String(Math.floor(clock / 60)).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}Z`,
    ...over,
  };
}

const respond = (entry_id: string, side_id: string, response: BoardResponse["response"]): BoardResponse => ({
  entry_id,
  side_id,
  response,
  created_at: "2025-10-02T00:00:00Z",
});

function board(requirements: CaseRequirement[] = []): CaseBoard {
  return {
    case: {
      case_id: "case",
      title: "In re A.B.",
      jurisdiction: "us-wi",
      case_number: null,
      status: "active",
      created_at: "",
      updated_at: "",
      member_id: "m",
      side_id: FATHER,
      side_kind: "parent",
      side_label: "Father",
      role: "party",
      is_admin: true,
    },
    sides: sides().map((s) => ({ ...s, label: s.kind })),
    orders: [],
    requirements,
  };
}

function requirement(id: string, category: string, action: string, completed = "open"): CaseRequirement {
  return {
    id,
    clause_id: null,
    order_id: null,
    basis: "order",
    category,
    created_at: "2025-01-01T00:00:00Z",
    status: "live",
    clause_changed: false,
    terms: {
      entry_id: `terms-${id}`,
      side_id: AGENCY,
      author_user_id: "u",
      visibility: "shared",
      created_at: "2025-01-01T00:00:00Z",
      withdrawn_at: null,
      standing: "agreed",
      stances: {},
      responses: [],
      body: { action, obligor_kind: "parent" },
    },
    prior_terms_entry_ids: [],
    stages: ["required", "communicated", "enabled", "attempted", "completed", "verified"].map((stage) => ({
      stage,
      state: stage === "completed" ? completed : stage === "required" ? "confirmed" : "open",
      entry_ids: [],
      draft_entry_ids: [],
    })),
    reached: "required",
    gaps: [],
    occurrences: [],
    claims: [],
  } as unknown as CaseRequirement;
}

function derive(
  entries: EntryRow[],
  over: Partial<Omit<TrackInput, "ctx" | "entries">> & { responses?: BoardResponse[]; court?: boolean } = {},
) {
  const { responses = [], court, ...rest } = over;
  const ctx = buildContext({ sides: sides(court), entries, responses });
  return deriveTracks({
    ctx,
    entries,
    board: board(),
    readerSideId: FATHER,
    asOf: AS_OF,
    facts: {},
    placementChanges: [],
    visitWindowDays: 30,
    ...rest,
  });
}

const visit = (id: string, on: string, status: string, cause: string | null, over: Partial<EntryRow> = {}) =>
  entry({ id, kind: "visit", body: { visit_key: on, on, status, ...(cause ? { cause } : {}) }, ...over });

describe("visitation", () => {
  it("compares each side's statement of the same visit and counts only what they agree on", () => {
    const entries = [
      visit("v1", "2025-10-01", "held", null),
      visit("v2", "2025-10-08", "cancelled", "agency"),
      visit("v3", "2025-10-08", "cancelled", "parent", { side_id: AGENCY }),
      visit("v4", "2025-10-15", "no_show", "parent", { side_id: AGENCY }),
      visit("v5", "2025-08-01", "cancelled", "provider"),
      // A private draft is listed for its side and counted nowhere.
      visit("v6", "2025-10-22", "cancelled", "agency", { visibility: "side" }),
    ];
    const tracks = derive(entries);
    const v = tracks.visitation;
    expect(v.visits.map((x) => [x.visit_key, x.conflict])).toEqual([
      ["2025-08-01", false],
      ["2025-10-01", false],
      ["2025-10-08", true],
      ["2025-10-15", false],
    ]);
    expect(v.totals).toMatchObject({ recorded: 4, held: 1, missed_parent: 1, missed_agency_side: 1, disputed: 1 });
    // The window is the 30 days ending on as_of: October 2 to 31.
    expect(v.window).toMatchObject({ recorded: 2, held: 0, missed_parent: 1, missed_agency_side: 0, disputed: 1 });
    expect(v.visit_drafts.map((d) => d.entry_id)).toEqual(["v6"]);

    const input = trackFlagInput({ tracks, board: board(), trackCollections: [] });
    expect(input.conflicts.map((c) => [c.subject, c.id])).toEqual([["visit", "2025-10-08"]]);
    expect(input.checks.find((c) => c.subject === "visitation")?.values).toMatchObject({ missedByOthers: 0 });
  });

  it("a correction replaces the side's own statement of the same visit", () => {
    const entries = [
      visit("v1", "2025-10-20", "cancelled", "agency"),
      visit("v2", "2025-10-20", "held", null, { supersedes_id: "v1" }),
    ];
    const [only] = derive(entries).visitation.visits;
    expect(only.statements.map((s) => [s.entry_id, s.root_id])).toEqual([["v2", "v1"]]);
    expect(only.chosen?.status).toBe("held");
  });

  it("measures a suspension from the change that began it to the one that ended it", () => {
    const suspend = entry({
      id: "c1",
      kind: "visitation_change",
      side_id: AGENCY,
      body: { change: "suspended", effective_on: "2025-09-25", authority: "agency_decision", reason: "Memo" },
    });
    const open = derive([suspend]).visitation;
    expect(open.status).toBe("suspended");
    expect(open.suspensions).toEqual([
      expect.objectContaining({ id: "c1", started_on: "2025-09-25", ended_on: null, in_effect: true, days: 36 }),
    ]);

    const reinstate = entry({
      id: "c2",
      kind: "visitation_change",
      side_id: AGENCY,
      body: { change: "reinstated", effective_on: "2025-10-10", authority: "court_order" },
    });
    const ended = derive([suspend, reinstate]).visitation;
    expect(ended.status).toBe("active");
    expect(ended.suspensions[0]).toMatchObject({ ended_on: "2025-10-10", in_effect: false, days: 15 });
  });
});

describe("permanency", () => {
  const goal = (id: string, g: string, setOn: string, source: string, over: Partial<EntryRow> = {}) =>
    entry({ id, kind: "permanency_goal", side_id: AGENCY, body: { goal: g, set_on: setOn, source }, ...over });

  it("keeps the goal history, the current goal, and whether it changed without an order", () => {
    const tracks = derive([
      goal("g1", "reunification", "2024-06-01", "court_order"),
      goal("g2", "adoption", "2025-09-01", "staffing"),
    ]);
    expect(tracks.permanency.history.map((g) => g.goal)).toEqual(["reunification", "adoption"]);
    expect(tracks.permanency.current?.goal).toBe("adoption");
    expect(tracks.permanency.goal_changed_without_order).toBe(true);
    expect(tracks.permanency.conflict).toBe(false);
  });

  it("is in conflict when the sides' latest goals differ", () => {
    const tracks = derive([
      goal("g1", "adoption", "2025-09-01", "staffing"),
      goal("g2", "reunification", "2025-09-01", "court_order", { side_id: FATHER }),
    ]);
    expect(tracks.permanency.conflict).toBe(true);
  });

  it("counts days out of home in the last 22 months and finds the 15-of-22 date", () => {
    const tracks = derive([], { facts: { removedOn: "2024-03-01" } });
    expect(tracks.permanency.out_of_home).toBe(true);
    expect(tracks.permanency.fifteen_of_22_on).toBe("2025-06-01");
    expect(tracks.permanency.days_in_care_last_22_months).toBe(daysFrom("2024-03-01", AS_OF));

    const home = derive([], {
      facts: { removedOn: "2024-03-01" },
      placementChanges: [{ key: "p1", on: "2024-09-01", kind: "out_to_in" }],
    });
    expect(home.permanency.out_of_home).toBe(false);
    expect(home.permanency.fifteen_of_22_on).toBeNull();
    expect(home.permanency.days_in_care_last_22_months).toBe(daysFrom("2024-03-01", "2024-09-01"));
  });
});

describe("barriers and assistance", () => {
  const barrier = (id: string, over: Partial<EntryRow> = {}, body: Record<string, unknown> = {}) =>
    entry({
      id,
      kind: "barrier",
      body: {
        category: "transportation",
        text: "No car; the provider is 40 miles away",
        raised_on: "2025-09-01",
        status: "open",
        requirement_ids: ["req-1"],
        ...body,
      },
      ...over,
    });
  const offer = (id: string, barrierIds: string[]) =>
    entry({
      id,
      kind: "assistance",
      side_id: AGENCY,
      body: { category: "transportation", text: "Gas cards", offered_on: "2025-09-10", barrier_ids: barrierIds },
    });
  const outcome = (id: string, assistanceId: string, value: string, on: string, side_id = FATHER) =>
    entry({ id, kind: "assistance_outcome", side_id, body: { assistance_id: assistanceId, outcome: value, on } });

  it("grades how far a barrier is substantiated", () => {
    const entries = [
      barrier("b1"),
      barrier("b2", {}, { evidence: [{ case_document_id: "d" }] }),
      barrier("b3"),
      barrier("b4"),
      entry({ id: "free", kind: "barrier", body: { text: "free text from phase 0" } }),
    ];
    const tracks = derive(entries, {
      responses: [respond("b3", AGENCY, "confirm"), respond("b4", AGENCY, "dispute")],
    });
    expect(tracks.barriers.map((b) => [b.entry_id, b.substantiation])).toEqual([
      ["b1", "asserted"],
      ["b2", "evidenced"],
      ["b3", "confirmed"],
      ["b4", "disputed"],
    ]);
  });

  it("follows offers through acceptance and delivery, and flags disagreement", () => {
    const entries = [
      barrier("b1"),
      offer("a1", ["b1"]),
      outcome("o1", "a1", "accepted", "2025-09-11"),
      outcome("o2", "a1", "provided", "2025-09-20", AGENCY),
      outcome("o3", "a1", "not_provided", "2025-09-21"),
    ];
    const tracks = derive(entries);
    const [a] = tracks.assistance;
    expect(a).toMatchObject({ response: "accepted", accepted_on: "2025-09-11", conflict: true });
    // Disputed delivery does not address the barrier.
    expect(tracks.barriers[0]).toMatchObject({ assistance_ids: ["a1"], addressed: false });

    const agreed = derive(entries.slice(0, 4));
    expect(agreed.assistance[0]).toMatchObject({ delivery: "provided", conflict: false });
    expect(agreed.barriers[0].addressed).toBe(true);
  });

  it("an offer names a barrier by any entry of its chain", () => {
    const entries = [
      barrier("b1"),
      barrier("b2", { supersedes_id: "b1" }, { status: "open", text: "Still no car" }),
      offer("a1", ["b2"]),
    ];
    const tracks = derive(entries);
    expect(tracks.barriers.map((b) => [b.entry_id, b.root_id, b.assistance_ids])).toEqual([["b2", "b1", ["a1"]]]);
  });
});

describe("communications", () => {
  it("links replies from another side and reports what awaits one", () => {
    const entries = [
      entry({
        id: "m1",
        kind: "communication",
        body: {
          channel: "email",
          sent_on: "2025-09-01",
          subject: "Visit schedule",
          to_side_id: AGENCY,
          reply_requested: true,
          reply_by: "2025-09-08",
        },
      }),
      entry({
        id: "m2",
        kind: "communication",
        body: { channel: "email", sent_on: "2025-09-03", subject: "Follow-up", in_reply_to: "m1" },
      }),
      entry({
        id: "m3",
        kind: "communication",
        side_id: AGENCY,
        body: { channel: "email", sent_on: "2025-09-20", subject: "Re: visit schedule", in_reply_to: "m1" },
      }),
    ];
    const tracks = derive(entries);
    const first = tracks.communications.find((c) => c.entry_id === "m1")!;
    // The father's own follow-up is not a reply.
    expect(first).toMatchObject({ replies: ["m3"], replied_on: "2025-09-20" });
    const input = trackFlagInput({ tracks, board: board(), trackCollections: [] });
    expect(input.requests).toEqual([
      expect.objectContaining({ id: "m1", sentOn: "2025-09-01", respondedOn: "2025-09-20", owner: "agency" }),
    ]);
    expect(input.checks.find((c) => c.subject === "communication")?.values).toMatchObject({
      replied: true,
      daysPastReplyBy: daysFrom("2025-09-08", AS_OF),
    });
  });
});

describe("flags from the tracks, through the Wisconsin pack", () => {
  it("raises the phase 4 rules and feeds suspensions to the pack's own clock", async () => {
    clock = 0;
    const req = requirement("req-1", "service", "Complete parenting classes at the provider");
    const entries = [
      entry({
        id: "c1",
        kind: "visitation_change",
        side_id: AGENCY,
        body: { change: "suspended", effective_on: "2025-09-25", authority: "agency_decision", reason: "Memo" },
      }),
      visit("v1", "2025-10-20", "cancelled", "provider"),
      entry({
        id: "b1",
        kind: "barrier",
        created_at: "2025-09-02T00:00:00Z",
        body: {
          category: "transportation",
          text: "No car",
          raised_on: "2025-09-01",
          status: "open",
          requirement_ids: ["req-1"],
        },
      }),
      entry({
        id: "a1",
        kind: "assistance",
        side_id: AGENCY,
        body: { category: "payment", text: "Bus fare", offered_on: "2025-10-01", barrier_ids: [] },
      }),
      entry({ id: "o1", kind: "assistance_outcome", body: { assistance_id: "a1", outcome: "accepted", on: "2025-10-02" } }),
      entry({
        id: "m1",
        kind: "communication",
        body: { channel: "letter", sent_on: "2025-10-01", subject: "Records", to_side_id: AGENCY, reply_by: "2025-10-15" },
      }),
      // A suspension item fact: the order requires a written explanation.
      entry({
        id: "f1",
        kind: "case_fact",
        body: { fact: "orderRequiresExplanation", collection: "suspensions", item_key: "c1", value: true },
      }),
    ];
    const b = board([req]);
    const ctx = buildContext({ sides: sides(), entries, responses: [respond("b1", AGENCY, "confirm")] });
    const tracks = deriveTracks({
      ctx,
      entries,
      board: b,
      readerSideId: FATHER,
      asOf: AS_OF,
      facts: { removedOn: "2024-03-01", outOfHomePlacement: true },
      placementChanges: [],
      visitWindowDays: 30,
    });
    const t = trackFlagInput({ tracks, board: b, trackCollections: [{ name: "suspensions", track: "visitation" }] });
    expect(t.items.suspensions).toEqual([expect.objectContaining({ key: "c1", startedOn: "2025-09-25", days: 36 })]);

    const input = buildCaseInput({
      pack: loaded.pack,
      asOf: AS_OF,
      facts: [
        {
          key: "suspensions/c1/orderRequiresExplanation",
          fact: "orderRequiresExplanation",
          collection: "suspensions",
          item_key: "c1",
          value: true,
          source: "stated",
          statements: [],
          drafts: [],
          conflict: false,
        },
      ],
      derived: { removedOn: "2024-03-01", outOfHomePlacement: true },
      classifications: [],
      requirementItems: t.items,
      requirements: [],
      requests: t.requests,
      conflicts: t.conflicts,
      resolutions: [{ flagKey: "missing:suspension:c1:order", state: "resolved", reason: "Order 2025-09-24 named" }],
      tracks: t.checks,
    });
    const result = await evaluateCase(loaded, input);
    const keys = result.flags.map((f) => `${f.key} ${f.ruleId.split("/").pop()} ${f.state}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        "missing:suspension:c1:order f015 resolved",
        "missing:suspension:c1:notice f016 open",
        "unfinished:visitation:visits f017 open",
        "missing:permanency:goal f018 open",
        "infeasible:feasibility:req-1 f021 open",
        "pending:barrier:b1 f020 open",
        "pending:assistance:a1 f022 open",
        "clock:communication:m1 f023 open",
        "pending:request:m1 f006 open",
      ]),
    );
    const infeasible = result.flags.find((f) => f.type === "infeasible")!;
    expect(infeasible).toMatchObject({ severity: "high", title: "Blocked by an unaddressed barrier: Complete parenting classes at the provider" });
    // The pack's own suspension clock now runs off the track's suspension.
    expect(result.clocks.find((c) => c.clockId === "suspension_review")).toMatchObject({ instanceKey: "c1", dueOn: "2025-10-25" });
  });
});
