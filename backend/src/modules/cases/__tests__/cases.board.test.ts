import { describe, expect, it } from "vitest";
import {
  buildContext,
  claimStageState,
  clauseStatus,
  operativeVersion,
  progressOf,
  requiredStageState,
  standingOf,
  type BoardClaim,
  type BoardClause,
  type BoardEntry,
  type BoardResponse,
  type BoardSide,
  type BoardVersion,
  type StageCell,
} from "../cases.board";

// Pure derivation: standing, operative version, clause continuity, stage
// state and progress. Who can see which rows is decided by the database and
// proved in src/__tests__/sql/nora-case-requirements.isolation.sql.

const FATHER = "side-father";
const AGENCY = "side-agency";
const MOTHER = "side-mother";
const COURT = "side-court";

const sides = (over: Partial<Record<string, Partial<BoardSide>>> = {}): BoardSide[] =>
  [
    { id: FATHER, kind: "parent", has_members: true },
    { id: AGENCY, kind: "agency", has_members: true },
    { id: MOTHER, kind: "parent", has_members: true },
    { id: COURT, kind: "court", has_members: false },
  ].map((side) => ({ ...side, ...(over[side.id] ?? {}) }) as BoardSide);

let clock = 0;
const at = () => `2026-12-10T00:00:${String(clock++).padStart(2, "0")}Z`;

const entry = (id: string, side: string, over: Partial<BoardEntry> = {}): BoardEntry => ({
  id,
  side_id: side,
  visibility: "shared",
  supersedes_id: null,
  withdrawn_at: null,
  created_at: at(),
  ...over,
});

const say = (
  entryId: string,
  side: string,
  response: BoardResponse["response"],
): BoardResponse => ({ entry_id: entryId, side_id: side, response, created_at: at() });

describe("standing", () => {
  it("is proposed until every other seated side confirms, then agreed when no court sits", () => {
    const e = entry("e", FATHER);
    let ctx = buildContext({ sides: sides(), entries: [e], responses: [say("e", AGENCY, "confirm")] });
    expect(standingOf(ctx, "e")).toBe("proposed");
    ctx = buildContext({
      sides: sides(),
      entries: [e],
      responses: [say("e", AGENCY, "confirm"), say("e", MOTHER, "confirm")],
    });
    expect(standingOf(ctx, "e")).toBe("agreed");
  });

  it("is never agreed while a court side has members; the court's word enters it", () => {
    const withCourt = sides({ [COURT]: { has_members: true } });
    const e = entry("e", FATHER);
    const confirmedByParties = [say("e", AGENCY, "confirm"), say("e", MOTHER, "confirm")];
    expect(
      standingOf(buildContext({ sides: withCourt, entries: [e], responses: confirmedByParties }), "e"),
    ).toBe("proposed");
    expect(
      standingOf(
        buildContext({
          sides: withCourt,
          entries: [e],
          responses: [...confirmedByParties, say("e", COURT, "confirm")],
        }),
        "e",
      ),
    ).toBe("entered");
  });

  it("is entered when the court wrote it, even over a dispute", () => {
    const e = entry("e", COURT);
    const ctx = buildContext({ sides: sides(), entries: [e], responses: [say("e", FATHER, "dispute")] });
    expect(standingOf(ctx, "e")).toBe("entered");
  });

  it("is contested while any side's latest word is a dispute, and recovers when it confirms", () => {
    const e = entry("e", AGENCY);
    const disputed = [say("e", FATHER, "dispute")];
    expect(standingOf(buildContext({ sides: sides(), entries: [e], responses: disputed }), "e")).toBe(
      "contested",
    );
    const reconsidered = [
      ...disputed,
      say("e", FATHER, "comment"),
      say("e", FATHER, "confirm"),
      say("e", MOTHER, "confirm"),
    ];
    expect(
      standingOf(buildContext({ sides: sides(), entries: [e], responses: reconsidered }), "e"),
    ).toBe("agreed");
  });

  it("ignores a side's word on its own entry and treats silence as nothing", () => {
    const e = entry("e", FATHER);
    const ctx = buildContext({ sides: sides(), entries: [e], responses: [say("e", FATHER, "confirm")] });
    expect(standingOf(ctx, "e")).toBe("proposed");
  });

  it("reports drafts, withdrawals and supersessions as such", () => {
    const draft = entry("d", FATHER, { visibility: "side" });
    const gone = entry("w", FATHER, { withdrawn_at: at() });
    const old = entry("o", FATHER);
    const next = entry("n", FATHER, { supersedes_id: "o" });
    const ctx = buildContext({ sides: sides(), entries: [draft, gone, old, next], responses: [] });
    expect(standingOf(ctx, "d")).toBe("draft");
    expect(standingOf(ctx, "w")).toBe("withdrawn");
    expect(standingOf(ctx, "o")).toBe("superseded");
    expect(standingOf(ctx, "n")).toBe("proposed");
  });
});

describe("the operative version and clause continuity", () => {
  const v1: BoardVersion = { id: "v1", order_id: "o", version_no: 1, entry_id: "ev1", prior_version_id: null };
  const v2: BoardVersion = { id: "v2", order_id: "o", version_no: 2, entry_id: "ev2", prior_version_id: "v1" };
  const v3: BoardVersion = { id: "v3", order_id: "o", version_no: 3, entry_id: "ev3", prior_version_id: "v1" };
  const clauses: BoardClause[] = [
    { id: "a1", version_id: "v1", prior_clause_id: null, change: "added" },
    { id: "b1", version_id: "v1", prior_clause_id: null, change: "added" },
    { id: "a2", version_id: "v2", prior_clause_id: "a1", change: "changed" },
    { id: "b2", version_id: "v2", prior_clause_id: "b1", change: "removed" },
    { id: "c2", version_id: "v2", prior_clause_id: null, change: "added" },
  ];

  it("is the newest entered version, else the newest agreed, else none", () => {
    const court = (id: string) => entry(id, COURT);
    expect(
      operativeVersion(
        buildContext({ sides: sides(), entries: [court("ev1"), entry("ev2", FATHER)], responses: [] }),
        [v1, v2],
      )?.id,
    ).toBe("v1");
    expect(
      operativeVersion(
        buildContext({ sides: sides(), entries: [court("ev1"), court("ev2")], responses: [] }),
        [v1, v2],
      )?.id,
    ).toBe("v2");
    expect(
      operativeVersion(
        buildContext({ sides: sides(), entries: [entry("ev1", FATHER)], responses: [] }),
        [v1],
      ),
    ).toBeNull();
  });

  it("follows a clause forward: live and changed, removed, or not yet in force", () => {
    expect(clauseStatus({ clauseId: "a1", clauses, versions: [v1, v2], operative: v2 })).toEqual({
      status: "live",
      changed: true,
    });
    expect(clauseStatus({ clauseId: "b1", clauses, versions: [v1, v2], operative: v2 })).toEqual({
      status: "removed_by_order",
      changed: false,
    });
    expect(clauseStatus({ clauseId: "c2", clauses, versions: [v1, v2], operative: v1 })).toEqual({
      status: "pending_order",
      changed: false,
    });
    expect(clauseStatus({ clauseId: "a1", clauses, versions: [v1, v2], operative: null }).status).toBe(
      "pending_order",
    );
  });

  it("treats a clause on another branch of revisions as not in force", () => {
    expect(clauseStatus({ clauseId: "c2", clauses, versions: [v1, v2, v3], operative: v3 }).status).toBe(
      "pending_order",
    );
  });
});

describe("stage state", () => {
  const claim = (id: string, over: Partial<BoardClaim> = {}): BoardClaim => ({
    id: `c-${id}`,
    requirement_id: "r",
    stage: "enabled",
    claim: "met",
    occurrence: "",
    entry_id: id,
    ...over,
  });

  it("is open with no claim, and claimed while no other side has answered", () => {
    const ctx = buildContext({ sides: sides(), entries: [entry("x", AGENCY)], responses: [] });
    expect(claimStageState(ctx, "enabled", [], null).state).toBe("open");
    expect(claimStageState(ctx, "enabled", [claim("x")], null).state).toBe("claimed");
  });

  it("is confirmed by one other side, and disputed by any", () => {
    const e = entry("x", AGENCY);
    const confirmed = buildContext({ sides: sides(), entries: [e], responses: [say("x", FATHER, "confirm")] });
    expect(claimStageState(confirmed, "enabled", [claim("x")], null).state).toBe("confirmed");
    const disputed = buildContext({
      sides: sides(),
      entries: [e],
      responses: [say("x", FATHER, "confirm"), say("x", MOTHER, "dispute")],
    });
    expect(claimStageState(disputed, "enabled", [claim("x")], null).state).toBe("disputed");
  });

  it("is disputed when two sides claim different things", () => {
    const ctx = buildContext({
      sides: sides(),
      entries: [entry("x", AGENCY), entry("y", FATHER)],
      responses: [],
    });
    expect(
      claimStageState(ctx, "communicated", [claim("x"), claim("y", { claim: "not_met" })], null).state,
    ).toBe("disputed");
  });

  it("counts only live shared claims, and lists the reader's drafts apart", () => {
    const ctx = buildContext({
      sides: sides(),
      entries: [
        entry("old", AGENCY),
        entry("new", AGENCY, { supersedes_id: "old" }),
        entry("gone", FATHER, { withdrawn_at: at() }),
        entry("draft", FATHER, { visibility: "side" }),
      ],
      responses: [say("old", FATHER, "dispute")],
    });
    const cell = claimStageState(
      ctx,
      "enabled",
      [claim("old"), claim("new"), claim("gone", { claim: "not_met" }), claim("draft")],
      null,
    );
    expect(cell).toEqual({
      stage: "enabled",
      state: "claimed",
      entry_ids: ["new"],
      draft_entry_ids: ["draft"],
    });
  });

  it("is verified by an undisputed 'met' from the named verifier's kind of side", () => {
    const ctx = buildContext({ sides: sides(), entries: [entry("v", AGENCY), entry("p", FATHER)], responses: [] });
    expect(claimStageState(ctx, "verified", [claim("v", { stage: "verified" })], "agency").state).toBe(
      "verified",
    );
    expect(claimStageState(ctx, "verified", [claim("p", { stage: "verified" })], "agency").state).toBe(
      "claimed",
    );
  });

  it("maps a confirmed claim to its value", () => {
    const ctx = buildContext({
      sides: sides(),
      entries: [entry("x", FATHER)],
      responses: [say("x", AGENCY, "confirm")],
    });
    for (const [value, state] of [
      ["partly_met", "partly_met"],
      ["not_met", "not_met"],
      ["not_applicable", "not_applicable"],
    ] as const) {
      expect(claimStageState(ctx, "attempted", [claim("x", { claim: value })], null).state).toBe(state);
    }
  });

  it("takes 'required' from the standing of the terms", () => {
    const agreed = buildContext({
      sides: sides(),
      entries: [entry("t", FATHER)],
      responses: [say("t", AGENCY, "confirm"), say("t", MOTHER, "confirm")],
    });
    expect(requiredStageState(agreed, "t").state).toBe("confirmed");
    const draft = buildContext({ sides: sides(), entries: [entry("t", FATHER, { visibility: "side" })], responses: [] });
    expect(requiredStageState(draft, "t")).toMatchObject({ state: "open", draft_entry_ids: ["t"] });
  });
});

describe("progress", () => {
  const cells = (states: Record<string, StageCell["state"]>): StageCell[] =>
    Object.entries(states).map(([stage, state]) => ({
      stage: stage as StageCell["stage"],
      state,
      entry_ids: [],
      draft_entry_ids: [],
    }));

  it("reaches the end of the unbroken settled run", () => {
    expect(
      progressOf(cells({ required: "confirmed", communicated: "confirmed", enabled: "claimed" })),
    ).toEqual({ reached: "communicated", gaps: [] });
  });

  it("reports earlier stages left unsettled behind a settled one", () => {
    expect(
      progressOf(
        cells({
          required: "confirmed",
          communicated: "disputed",
          enabled: "open",
          attempted: "confirmed",
          completed: "verified",
        }),
      ),
    ).toEqual({ reached: "required", gaps: ["communicated", "enabled"] });
  });

  it("has reached nothing while the terms are unsettled", () => {
    expect(progressOf(cells({ required: "claimed" }))).toEqual({ reached: null, gaps: [] });
  });
});
