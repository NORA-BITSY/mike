import { describe, expect, it } from "vitest";
import { evaluateCase, getPack } from "../../../lib/jurisdictionPacks";
import { buildContext, type BoardResponse, type BoardSide } from "../cases.board";
import {
  buildCaseInput,
  derivedFacts,
  factConflicts,
  packRequests,
  pendingRequests,
  requirementChecks,
  requirementItems,
  resolveDocumentTypes,
  resolveFacts,
  resolveResolutions,
  type DocumentTypeRow,
} from "../cases.flags";
import type { CaseBoard, CaseRequirement, EntryRow } from "../cases.requirements";

const FATHER = "side-father";
const AGENCY = "side-agency";
const COURT = "side-court";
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
    created_at: `2026-11-01T00:00:${String(clock).padStart(2, "0")}Z`,
    ...over,
  };
}

const respond = (entry_id: string, side_id: string, response: BoardResponse["response"]): BoardResponse => ({
  entry_id,
  side_id,
  response,
  created_at: "2026-11-02T00:00:00Z",
});

const fact = (id: string, name: string, value: unknown, over: Partial<EntryRow> = {}) =>
  entry({ id, kind: "case_fact", body: { fact: name, value }, ...over });

function emptyBoard(over: Partial<CaseBoard> = {}): CaseBoard {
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
    sides: [],
    orders: [],
    requirements: [],
    ...over,
  };
}

function requirement(over: Partial<CaseRequirement> & { body?: Partial<CaseRequirement["terms"]["body"]>; states?: Record<string, string> } = {}): CaseRequirement {
  const { body, states, ...rest } = over;
  const stages = ["required", "communicated", "enabled", "attempted", "completed", "verified"].map((stage) => ({
    stage,
    state: states?.[stage] ?? (stage === "required" ? "confirmed" : "open"),
    entry_ids: [],
    draft_entry_ids: [],
  }));
  return {
    id: "req-1",
    clause_id: null,
    order_id: null,
    basis: "case_plan",
    category: "service",
    created_at: "2026-11-01T00:00:00Z",
    status: "live",
    clause_changed: false,
    terms: {
      entry_id: "terms-1",
      side_id: AGENCY,
      author_user_id: "u",
      visibility: "shared",
      created_at: "2026-11-01T00:00:00Z",
      withdrawn_at: null,
      standing: "agreed",
      stances: {},
      responses: [],
      body: {
        action: "Attend parenting classes",
        obligor_kind: "parent",
        standard: "Certificate of completion",
        verifier_side_kind: "agency",
        due: { kind: "date", on: "2027-03-01" },
        ...body,
      },
    },
    prior_terms_entry_ids: [],
    stages: stages as CaseRequirement["stages"],
    reached: "required",
    gaps: [],
    occurrences: [],
    claims: [],
    ...rest,
  } as CaseRequirement;
}

describe("resolveFacts", () => {
  it("takes the latest statement, but a court side's word wins", () => {
    const entries = [fact("f1", "removedOn", "2024-03-01"), fact("f2", "removedOn", "2024-03-02", { side_id: AGENCY })];
    const ctx = buildContext({ sides: sides(), entries, responses: [] });
    const [removed] = resolveFacts({ ctx, entries, readerSideId: FATHER });
    expect(removed).toMatchObject({ value: "2024-03-02", source: "stated", conflict: true });
    expect(removed.statements.map((s) => s.entry_id)).toEqual(["f1", "f2"]);

    const withCourt = [...entries, fact("f3", "removedOn", "2024-03-01", { side_id: COURT, created_at: "2026-10-01T00:00:00Z" })];
    const courtCtx = buildContext({ sides: sides(true), entries: withCourt, responses: [] });
    expect(resolveFacts({ ctx: courtCtx, entries: withCourt, readerSideId: FATHER })[0].value).toBe("2024-03-01");
  });

  it("is not in conflict when the sides agree and nobody disputes", () => {
    const entries = [fact("f1", "petitionFiled", true), fact("f2", "petitionFiled", true, { side_id: AGENCY })];
    const ctx = buildContext({ sides: sides(), entries, responses: [] });
    expect(resolveFacts({ ctx, entries, readerSideId: FATHER })[0].conflict).toBe(false);
    const disputed = buildContext({ sides: sides(), entries, responses: [respond("f1", AGENCY, "dispute")] });
    expect(resolveFacts({ ctx: disputed, entries, readerSideId: FATHER })[0].conflict).toBe(true);
  });

  it("follows corrections, ignores withdrawals, and keeps private drafts out of the value", () => {
    const entries = [
      fact("f1", "removedOn", "2024-01-01"),
      fact("f2", "removedOn", "2024-03-01", { supersedes_id: "f1" }),
      fact("f3", "removedFromHome", true, { withdrawn_at: "2026-11-05T00:00:00Z" }),
      fact("f4", "outOfHomePlacement", true, { visibility: "side" }),
      fact("f5", "visitationDenied", true, { visibility: "side", side_id: AGENCY }),
    ];
    const ctx = buildContext({ sides: sides(), entries, responses: [] });
    const facts = resolveFacts({ ctx, entries, readerSideId: FATHER });
    expect(facts.find((f) => f.fact === "removedOn")).toMatchObject({ value: "2024-03-01", conflict: false });
    expect(facts.find((f) => f.fact === "removedFromHome")).toBeUndefined();
    expect(facts.find((f) => f.fact === "outOfHomePlacement")).toMatchObject({ value: null, source: null, drafts: [{ entry_id: "f4" }] });
    expect(facts.find((f) => f.fact === "visitationDenied")).toBeUndefined();
  });

  it("keys item facts by collection and item, and reports conflicts with their values", () => {
    const entries = [
      fact("f1", "kind", "out_to_out", { body: { fact: "kind", value: "out_to_out", collection: "placementChanges", item_key: "pc1" } }),
      fact("f2", "kind", "in_to_out", { side_id: AGENCY, body: { fact: "kind", value: "in_to_out", collection: "placementChanges", item_key: "pc1" } }),
    ];
    const ctx = buildContext({ sides: sides(), entries, responses: [] });
    const facts = resolveFacts({ ctx, entries, readerSideId: FATHER });
    expect(facts[0].key).toBe("placementChanges/pc1/kind");
    expect(factConflicts(loaded.pack, facts)).toEqual([
      {
        subject: "fact",
        id: "placementChanges/pc1/kind",
        title: "kind of placementChanges item pc1",
        values: [{ value: "out_to_out", sideIds: [FATHER] }, { value: "in_to_out", sideIds: [AGENCY] }],
        entryIds: ["f1", "f2"],
      },
    ]);
  });
});

describe("derivedFacts", () => {
  it("reads disposition from an operative dispositional order, and closure from the case", () => {
    const board = emptyBoard({
      orders: [
        {
          id: "o1",
          order_kind: "dispositional",
          title: "Dispositional order",
          created_at: "",
          operative_version_id: "v1",
          versions: [{ id: "v1", signed_on: "2024-06-01" } as CaseBoard["orders"][number]["versions"][number]],
        },
        { id: "o2", order_kind: "dispositional", title: "Unagreed", created_at: "", operative_version_id: null, versions: [] },
      ],
    });
    expect(derivedFacts(board)).toEqual({ dispositionEntered: true, dispositionalOrderOn: "2024-06-01" });
    expect(derivedFacts(emptyBoard({ case: { ...emptyBoard().case, status: "closed" } }))).toEqual({ caseClosed: true });
  });
});

describe("resolveDocumentTypes", () => {
  const docs = [
    { id: "d1", title: "Petition", visibility: "shared" as const, withdrawn_at: null },
    { id: "d2", title: "Notes", visibility: "side" as const, withdrawn_at: null },
    { id: "d3", title: "Withdrawn", visibility: "shared" as const, withdrawn_at: "2026-11-03T00:00:00Z" },
  ];
  const row = (id: string, docId: string, typeId: string, entryId: string): DocumentTypeRow => ({
    id,
    case_id: "case",
    case_document_id: docId,
    entry_id: entryId,
    pack_id: "us-wi-chips",
    document_type_id: typeId,
    instance_key: "",
    created_at: "",
  });

  it("confirms a type once another side confirms it, or the court states it", () => {
    const entries = [entry({ id: "t1", kind: "document_type", body: {} })];
    const unanswered = buildContext({ sides: sides(), entries, responses: [] });
    const rows = [row("r1", "d1", "chips_petition", "t1")];
    expect(resolveDocumentTypes({ ctx: unanswered, rows, documents: docs, packId: "us-wi-chips", readerSideId: FATHER }).classifications[0].confirmed).toBe(false);
    const confirmed = buildContext({ sides: sides(), entries, responses: [respond("t1", AGENCY, "confirm")] });
    expect(resolveDocumentTypes({ ctx: confirmed, rows, documents: docs, packId: "us-wi-chips", readerSideId: FATHER }).classifications[0].confirmed).toBe(true);
    const alone = buildContext({ sides: [{ id: FATHER, kind: "parent", has_members: true }], entries, responses: [] });
    expect(resolveDocumentTypes({ ctx: alone, rows, documents: docs, packId: "us-wi-chips", readerSideId: FATHER }).classifications[0].confirmed).toBe(true);
  });

  it("counts only shared statements on shared, live documents of this pack", () => {
    const entries = [
      entry({ id: "t1", kind: "document_type", body: {} }),
      entry({ id: "t2", kind: "document_type", body: {}, visibility: "side" }),
      entry({ id: "t3", kind: "document_type", body: {} }),
      entry({ id: "t4", kind: "document_type", body: {} }),
    ];
    const ctx = buildContext({ sides: sides(), entries, responses: [] });
    const rows = [
      row("r1", "d2", "tpc_order", "t1"),
      row("r2", "d1", "tpc_order", "t2"),
      row("r3", "d3", "tpc_order", "t3"),
      { ...row("r4", "d1", "tpc_order", "t4"), pack_id: "us-mn-chips" },
    ];
    const result = resolveDocumentTypes({ ctx, rows, documents: docs, packId: "us-wi-chips", readerSideId: FATHER });
    expect(result.classifications).toEqual([]);
    expect(result.drafts.map((d) => d.entry_id).sort()).toEqual(["t1", "t2"]);
  });

  it("puts a document in conflict when sides type it differently", () => {
    const entries = [
      entry({ id: "t1", kind: "document_type", body: {} }),
      entry({ id: "t2", kind: "document_type", body: {}, side_id: AGENCY }),
    ];
    const ctx = buildContext({ sides: sides(), entries, responses: [] });
    const rows = [row("r1", "d1", "tpc_order", "t1"), row("r2", "d1", "tpc_request", "t2")];
    const result = resolveDocumentTypes({ ctx, rows, documents: docs, packId: "us-wi-chips", readerSideId: FATHER });
    expect(result.classifications).toHaveLength(2);
    expect(result.conflicts).toMatchObject([{ subject: "document", id: "d1", title: 'what "Petition" is' }]);
  });
});

describe("requirementChecks and requirementItems", () => {
  it("lists missing terms, computes a relative due date from the signed order, and marks completion", () => {
    const board = emptyBoard({
      orders: [
        {
          id: "o1",
          order_kind: "dispositional",
          title: "Order",
          created_at: "",
          operative_version_id: "v1",
          versions: [{ id: "v1", signed_on: "2024-06-01" } as CaseBoard["orders"][number]["versions"][number]],
        },
      ],
      requirements: [
        requirement({ id: "a", body: { standard: undefined, verifier_side_kind: undefined, due: undefined } }),
        requirement({ id: "b", order_id: "o1", body: { due: { kind: "relative", days: 30, after: "order_signed" } }, states: { completed: "confirmed" } }),
        requirement({ id: "c", status: "removed_by_order" }),
        requirement({ id: "d", states: { communicated: "disputed" }, gaps: ["communicated"] }),
      ],
    });
    const checks = requirementChecks(board);
    expect(checks.map((c) => c.id)).toEqual(["a", "b", "d"]);
    expect(checks[0]).toMatchObject({ missingTerms: ["standard", "due", "verifier"], dueOn: null, owner: "parent" });
    expect(checks[1]).toMatchObject({ missingTerms: [], dueOn: "2024-07-01", done: true });
    expect(checks[2]).toMatchObject({ disputedStages: ["communicated"], gaps: ["communicated"] });
  });

  it("draws ordered services, assessments and tests from live requirements", () => {
    const board = emptyBoard({
      requirements: [
        requirement({ id: "svc", category: "service", states: { attempted: "confirmed" } }),
        requirement({ id: "asm", category: "assessment" }),
        requirement({ id: "old", category: "testing", status: "withdrawn" }),
      ],
    });
    const items = requirementItems(loaded.pack, board);
    expect(items.orderedServices).toEqual([{ key: "svc", title: "Attend parenting classes", started: true }]);
    expect(items.orderedAssessments).toEqual([{ key: "asm", title: "Attend parenting classes", completed: false }]);
    expect(items.tests).toEqual([]);
  });
});

describe("pendingRequests", () => {
  it("keeps a request pending until the side it went to answers", () => {
    const entries = [
      entry({ id: "q1", kind: "request", body: { title: "ICPC record", sent_on: "2026-10-01", to_side_id: AGENCY } }),
      entry({ id: "q2", kind: "request", body: { title: "Visit log" } }),
    ];
    const ctx = buildContext({ sides: sides(), entries, responses: [respond("q1", COURT, "comment"), respond("q2", AGENCY, "comment")] });
    const requests = pendingRequests({ ctx, entries, board: emptyBoard() });
    expect(requests.map((r) => [r.entry_id, r.sent_on, r.responded_on])).toEqual([
      ["q1", "2026-10-01", null],
      ["q2", "2026-11-01", "2026-11-02"],
    ]);
    expect(packRequests(requests, new Map([[AGENCY, "agency"]]))[0]).toMatchObject({ id: "q1", owner: "agency" });
  });

  it("waits on unanswered shared claims and terms, but not on the court or on a side alone", () => {
    const entries = [
      entry({ id: "terms-1", kind: "requirement", body: {}, side_id: AGENCY }),
      entry({ id: "claim-1", kind: "stage_claim", body: {} }),
      entry({ id: "claim-2", kind: "stage_claim", body: {}, side_id: COURT }),
    ];
    const board = emptyBoard({
      requirements: [
        requirement({
          claims: [
            { entry_id: "claim-1", stage: "attempted" },
            { entry_id: "claim-2", stage: "enabled" },
          ] as CaseRequirement["claims"],
        }),
      ],
    });
    const ctx = buildContext({ sides: sides(true), entries, responses: [respond("terms-1", FATHER, "confirm")] });
    expect(pendingRequests({ ctx, entries, board }).map((r) => [r.entry_id, r.source, r.title])).toEqual([
      ["claim-1", "stage_claim", "Answer the attempted claim: Attend parenting classes"],
    ]);
    const own = entries.map((e) => ({ ...e, side_id: FATHER }));
    const alone = buildContext({ sides: [{ id: FATHER, kind: "parent", has_members: true }], entries: own, responses: [] });
    expect(pendingRequests({ ctx: alone, entries: own, board })).toEqual([]);
  });
});

describe("resolveResolutions", () => {
  it("applies a shared, undisputed resolution and reopens a disputed one", () => {
    const entries = [
      entry({ id: "x1", kind: "flag_resolution", body: { flag_key: "missing:document:notice_of_rights", state: "not_applicable", reason: "Given orally" } }),
      entry({ id: "x2", kind: "flag_resolution", body: { flag_key: "missing:document:tpc_order", state: "resolved", reason: "Filed today" } }),
      entry({ id: "x3", kind: "flag_resolution", visibility: "side", body: { flag_key: "missing:document:tpc_request", state: "resolved", reason: "Draft" } }),
    ];
    const ctx = buildContext({ sides: sides(), entries, responses: [respond("x2", AGENCY, "dispute")] });
    const result = resolveResolutions({ ctx, entries, readerSideId: FATHER });
    expect(result.applied).toEqual([{ flagKey: "missing:document:notice_of_rights", state: "not_applicable", reason: "Given orally" }]);
    expect(result.resolutions.map((r) => [r.entry_id, r.applied])).toEqual([["x1", true], ["x2", false]]);
    expect(result.drafts.map((r) => r.entry_id)).toEqual(["x3"]);
  });
});

describe("a new case, end to end through the pack", () => {
  it("shows what is missing, unclear, overdue and contradictory", async () => {
    const entries = [
      fact("f1", "removedBeforeDisposition", true),
      fact("f2", "petitionFiled", true),
      fact("f3", "removedFromHome", true),
      fact("f4", "removedOn", "2026-08-01"),
      fact("f5", "removedOn", "2026-08-03", { side_id: AGENCY }),
      entry({ id: "t1", kind: "document_type", body: {}, side_id: AGENCY }),
    ];
    const ctx = buildContext({ sides: sides(), entries, responses: [respond("t1", FATHER, "confirm")] });
    const board = emptyBoard({
      requirements: [requirement({ body: { standard: undefined, due: { kind: "date", on: "2026-11-15" } } })],
    });
    const facts = resolveFacts({ ctx, entries, readerSideId: FATHER });
    const types = resolveDocumentTypes({
      ctx,
      rows: [{ id: "r1", case_id: "case", case_document_id: "d1", entry_id: "t1", pack_id: "us-wi-chips", document_type_id: "chips_petition", instance_key: "", created_at: "" }],
      documents: [{ id: "d1", title: "Petition", visibility: "shared", withdrawn_at: null }],
      packId: "us-wi-chips",
      readerSideId: FATHER,
    });
    const input = buildCaseInput({
      pack: loaded.pack,
      asOf: "2026-12-10",
      facts,
      derived: derivedFacts(board),
      classifications: types.classifications,
      requirementItems: requirementItems(loaded.pack, board),
      requirements: requirementChecks(board),
      requests: [],
      conflicts: [...factConflicts(loaded.pack, facts), ...types.conflicts],
      resolutions: [],
    });
    expect(input.facts).toMatchObject({ removedOn: "2026-08-03", petitionFiled: true });
    expect(input.collections?.orderedServices).toHaveLength(1);

    const result = await evaluateCase(loaded, input);
    const keys = result.flags.map((f) => f.key);
    expect(keys).toContain("missing:document:tpc_order");
    expect(keys).toContain("missing:document:service_referral:req-1");
    expect(keys).not.toContain("missing:document:chips_petition");
    expect(keys).toContain("unclear:requirement:req-1");
    expect(keys).toContain("clock:requirement:req-1");
    expect(keys).toContain("contradictory:fact:removedOn");
    // 60 days from the agency's removal date has passed with no plan filed.
    expect(result.flags.find((f) => f.key === "clock:clock:permanency_plan_due")).toMatchObject({ severity: "high" });
  });
});
