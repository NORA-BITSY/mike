import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const mocks = vi.hoisted(() => ({ recordAudit: vi.fn() }));
vi.mock("../../../lib/audit", () => ({ recordAudit: mocks.recordAudit }));
import {
  addCaseStageClaim,
  getCaseBoard,
  listCaseOrders,
  recordCaseOrder,
  recordCaseRequirement,
  reviseCaseOrder,
  reviseCaseRequirementTerms,
} from "../cases.service";

// What the database decides (who sees which order, requirement or claim,
// which side a write lands on, what may reference what) is proved against
// Postgres by src/__tests__/sql/nora-case-requirements.isolation.sql. These
// tests cover what the service adds: validation before any query, the
// membership gate, reads only through the reader-scoped functions, refusal
// mapping, audit rows without text, and assembly of the board.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const SIDE = "33333333-3333-4333-8333-333333333333";
const AGENCY = "44444444-4444-4444-8444-444444444444";
const ORDER = "55555555-5555-4555-8555-555555555555";
const VERSION = "66666666-6666-4666-8666-666666666666";
const CLAUSE = "77777777-7777-4777-8777-777777777777";
const REQ = "88888888-8888-4888-8888-888888888888";
const DOC = "99999999-9999-4999-8999-999999999999";

const seat = () => ({
  case_id: CASE,
  title: "In re A.B.",
  jurisdiction: "us-wi",
  case_number: null,
  status: "active",
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
  member_id: "m1",
  side_id: SIDE,
  side_kind: "parent",
  side_label: "Father",
  role: "party",
  is_admin: true,
});

const gate = { rpc: "nora_case_memberships", data: [seat()] };
const audited = () =>
  mocks.recordAudit.mock.calls.map(
    (call) => call[1] as { action: string; detail: Record<string, unknown> },
  );

beforeEach(() => mocks.recordAudit.mockReset());

const orderBody = (over: Record<string, unknown> = {}) => ({
  visibility: "shared",
  order_kind: "dispositional",
  title: "Dispositional order",
  signed_on: "2024-06-01",
  clauses: [
    { clause_key: "C-1", text: "Attend AODA assessment." },
    { clause_key: "C-2", text: "Maintain a safe home." },
  ],
  ...over,
});

const requirementBody = (over: Record<string, unknown> = {}) => ({
  visibility: "shared",
  basis: "order",
  category: "assessment",
  clause_id: CLAUSE,
  terms: {
    action: "Complete an AODA assessment",
    obligor_kind: "parent",
    verifier_side_kind: "agency",
    due: { kind: "relative", days: 30, after: "order_signed" },
  },
  ...over,
});

describe("validation comes before any query", () => {
  it.each([
    ["no body", null],
    ["a bad visibility", orderBody({ visibility: "public" })],
    ["a bad kind", orderBody({ order_kind: "decree" })],
    ["no clauses", orderBody({ clauses: [] })],
    ["a repeated clause key", orderBody({ clauses: [{ clause_key: "1", text: "a" }, { clause_key: "1", text: "b" }] })],
    ["a reserved clause key", orderBody({ clauses: [{ clause_key: "removed:1", text: "a" }] })],
    ["pairing on a first version", orderBody({ clauses: [{ clause_key: "1", text: "a", prior_clause_key: "0" }] })],
    ["a bad date", orderBody({ signed_on: "June 1" })],
    ["a bad document id", orderBody({ case_document_id: "doc" })],
  ])("refuses an order with %s", async (_name, body) => {
    const fake = scriptedDb([]);
    expect(await recordCaseOrder(fake.db, { userId: USER, caseId: CASE, body })).toMatchObject({
      ok: false,
      kind: "validation",
    });
    fake.done();
  });

  it.each([
    ["basis order without a clause", requirementBody({ clause_id: null })],
    ["a clause on another basis", requirementBody({ basis: "case_plan" })],
    ["no action", requirementBody({ terms: { obligor_kind: "parent" } })],
    ["an unknown obligor", requirementBody({ terms: { action: "x", obligor_kind: "uncle" } })],
    ["a bad due", requirementBody({ terms: { action: "x", obligor_kind: "parent", due: { kind: "soon" } } })],
    ["a zero-day due", requirementBody({ terms: { action: "x", obligor_kind: "parent", due: { kind: "relative", days: 0, after: "x" } } })],
    ["a bad category", requirementBody({ category: "chores" })],
  ])("refuses a requirement with %s", async (_name, body) => {
    const fake = scriptedDb([]);
    expect(await recordCaseRequirement(fake.db, { userId: USER, caseId: CASE, body })).toMatchObject({
      ok: false,
      kind: "validation",
    });
    fake.done();
  });

  it.each([
    ["the required stage", { visibility: "shared", stage: "required", claim: "met" }],
    ["an unknown claim", { visibility: "shared", stage: "enabled", claim: "maybe" }],
    ["not applicable without a reason", { visibility: "shared", stage: "enabled", claim: "not_applicable" }],
    ["evidence without a document", { visibility: "shared", stage: "enabled", claim: "met", evidence: [{ page: 2 }] }],
    ["a page zero", { visibility: "shared", stage: "enabled", claim: "met", evidence: [{ case_document_id: DOC, page: 0 }] }],
  ])("refuses a claim on %s", async (_name, body) => {
    const fake = scriptedDb([]);
    expect(
      await addCaseStageClaim(fake.db, { userId: USER, caseId: CASE, requirementId: REQ, body }),
    ).toMatchObject({ ok: false, kind: "validation" });
    fake.done();
  });
});

describe("the gate and the read path", () => {
  it("answers not found for a non-member before writing", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(
      await recordCaseOrder(fake.db, { userId: USER, caseId: CASE, body: orderBody() }),
    ).toMatchObject({ ok: false, kind: "not_found" });
    fake.done();
  });

  it("answers not found for a requirement the caller cannot see, before writing", async () => {
    const fake = scriptedDb([gate, { rpc: "nora_case_requirements_for", data: [] }]);
    expect(
      await addCaseStageClaim(fake.db, {
        userId: USER,
        caseId: CASE,
        requirementId: REQ,
        body: { visibility: "shared", stage: "enabled", claim: "met" },
      }),
    ).toMatchObject({ ok: false, kind: "not_found", detail: "Requirement not found" });
    fake.done();
  });

  it("answers not found for an order the caller cannot see, before writing", async () => {
    const fake = scriptedDb([gate, { rpc: "nora_case_orders_for", data: [] }]);
    expect(
      await reviseCaseOrder(fake.db, {
        userId: USER,
        caseId: CASE,
        orderId: ORDER,
        body: { visibility: "shared", prior_version_id: VERSION, clauses: [{ clause_key: "1", text: "x" }] },
      }),
    ).toMatchObject({ ok: false, kind: "not_found", detail: "Order not found" });
    fake.done();
  });

  it("reads the phase 2 tables and the record only through reader-scoped functions", () => {
    for (const file of ["../cases.requirements.ts", "../cases.board.ts"]) {
      const source = readFileSync(path.resolve(__dirname, file), "utf8");
      for (const table of [
        "nora_case_entries",
        "nora_case_entry_responses",
        "nora_case_orders",
        "nora_case_order_versions",
        "nora_case_order_clauses",
        "nora_case_requirements",
        "nora_case_requirement_terms",
        "nora_case_stage_claims",
      ]) {
        expect(source, `${file} queries ${table}`).not.toMatch(
          new RegExp(`from\\(\\s*"${table}"\\s*\\)`),
        );
      }
    }
  });

  it("passes the reader to every read", async () => {
    const fake = scriptedDb([
      gate,
      { table: "nora_case_sides", data: [] },
      { table: "nora_case_members", data: [] },
      { rpc: "nora_case_entries_for", data: [] },
      { rpc: "nora_case_entry_responses_for", data: [] },
      { rpc: "nora_case_orders_for", data: [] },
      { rpc: "nora_case_order_versions_for", data: [] },
      { rpc: "nora_case_order_clauses_for", data: [] },
    ]);
    expect(await listCaseOrders(fake.db, { userId: USER, caseId: CASE })).toMatchObject({
      ok: true,
      data: { orders: [] },
    });
    for (const call of fake.calls.filter((c) => c.op === "rpc" && c.table !== "nora_case_memberships")) {
      expect(call.args).toEqual({ p_case_id: CASE, p_user_id: USER });
    }
    fake.done();
  });
});

describe("writes", () => {
  it("records an order and audits identifiers only", async () => {
    const fake = scriptedDb([
      gate,
      { rpc: "nora_record_case_order", data: [{ order_id: ORDER, version_id: VERSION, entry_id: "e1" }] },
    ]);
    const result = await recordCaseOrder(fake.db, {
      userId: USER,
      caseId: CASE,
      body: orderBody({ case_document_id: DOC.toUpperCase() }),
    });
    expect(result).toEqual({ ok: true, data: { order_id: ORDER, version_id: VERSION, entry_id: "e1" } });
    expect(fake.calls[1].args).toMatchObject({
      p_user_id: USER,
      p_visibility: "shared",
      p_case_document_id: DOC,
      p_clauses: [
        { clause_key: "C-1", text: "Attend AODA assessment." },
        { clause_key: "C-2", text: "Maintain a safe home." },
      ],
    });
    expect(audited()).toEqual([
      expect.objectContaining({
        action: "case.order.recorded",
        detail: {
          case_id: CASE,
          side_id: SIDE,
          order_id: ORDER,
          version_id: VERSION,
          entry_id: "e1",
          visibility: "shared",
          kind: "dispositional",
        },
      }),
    ]);
    expect(JSON.stringify(audited())).not.toContain("AODA");
    fake.done();
  });

  it("maps refusals to sentences without the database's message", async () => {
    for (const [code, kind] of [
      ["42501", "not_found"],
      ["23514", "validation"],
      ["55000", "conflict"],
    ] as const) {
      const fake = scriptedDb([
        gate,
        { rpc: "nora_record_case_order", error: { code, message: "internal: nora_case_check_document" } },
      ]);
      const result = await recordCaseOrder(fake.db, { userId: USER, caseId: CASE, body: orderBody() });
      expect(result).toMatchObject({ ok: false, kind });
      expect(JSON.stringify(result)).not.toContain("internal");
      fake.done();
    }
    expect(mocks.recordAudit).not.toHaveBeenCalled();
  });

  it("checks that a named obligor side is on the case and of the right kind", async () => {
    const fake = scriptedDb([gate, { table: "nora_case_sides", data: { id: AGENCY, kind: "agency" } }]);
    const result = await recordCaseRequirement(fake.db, {
      userId: USER,
      caseId: CASE,
      body: requirementBody({
        terms: { action: "x", obligor_kind: "parent", obligor_side_id: AGENCY },
      }),
    });
    expect(result).toMatchObject({ ok: false, kind: "validation" });
    fake.done();
  });

  it("records a requirement with its terms as the entry body", async () => {
    const fake = scriptedDb([
      gate,
      { rpc: "nora_record_case_requirement", data: [{ requirement_id: REQ, entry_id: "t1" }] },
    ]);
    expect(
      await recordCaseRequirement(fake.db, { userId: USER, caseId: CASE, body: requirementBody() }),
    ).toEqual({ ok: true, data: { requirement_id: REQ, entry_id: "t1" } });
    expect(fake.calls[1].args).toMatchObject({
      p_basis: "order",
      p_clause_id: CLAUSE,
      p_terms: {
        text: "Complete an AODA assessment",
        action: "Complete an AODA assessment",
        obligor_kind: "parent",
        verifier_side_kind: "agency",
        due: { kind: "relative", days: 30, after: "order_signed" },
      },
    });
    fake.done();
  });

  it("tells another side to dispute terms rather than rewrite them", async () => {
    const fake = scriptedDb([
      gate,
      { rpc: "nora_case_requirements_for", data: [{ id: REQ }] },
      { rpc: "nora_revise_case_requirement_terms", error: { code: "42501" } },
    ]);
    const result = await reviseCaseRequirementTerms(fake.db, {
      userId: USER,
      caseId: CASE,
      requirementId: REQ,
      body: { terms: { action: "x", obligor_kind: "parent" } },
    });
    expect(result).toMatchObject({ ok: false, kind: "forbidden" });
    expect(JSON.stringify(result)).toContain("Dispute them");
    fake.done();
  });

  it("adds a claim with its evidence and audits the stage, not the words", async () => {
    const fake = scriptedDb([
      gate,
      { rpc: "nora_case_requirements_for", data: [{ id: REQ }] },
      { rpc: "nora_add_case_stage_claim", data: [{ claim_id: "c1", entry_id: "e9" }] },
    ]);
    const secret = "Referral faxed to the treatment provider";
    const result = await addCaseStageClaim(fake.db, {
      userId: USER,
      caseId: CASE,
      requirementId: REQ,
      body: {
        visibility: "shared",
        stage: "enabled",
        claim: "met",
        as_of: "2024-07-01",
        detail: secret,
        evidence: [{ case_document_id: DOC, page: 2 }],
      },
    });
    expect(result).toEqual({ ok: true, data: { claim_id: "c1", entry_id: "e9" } });
    expect(fake.calls[2].args).toMatchObject({
      p_stage: "enabled",
      p_claim: "met",
      p_occurrence: "",
      p_supersedes_id: null,
      p_body: {
        text: secret,
        detail: secret,
        as_of: "2024-07-01",
        evidence: [{ case_document_id: DOC, page: 2 }],
      },
    });
    expect(audited()[0]).toMatchObject({
      action: "case.stage.claimed",
      detail: { requirement_id: REQ, stage: "enabled", claim: "met", count: 1 },
    });
    expect(JSON.stringify(audited())).not.toContain(secret);
    fake.done();
  });
});

describe("the board", () => {
  it("assembles orders, standing, requirement status and stage state", async () => {
    const entry = (id: string, side: string, over: Record<string, unknown> = {}) => ({
      id,
      case_id: CASE,
      side_id: side,
      author_user_id: USER,
      visibility: "shared",
      kind: "note",
      body: {},
      supersedes_id: null,
      withdrawn_at: null,
      withdrawn_by: null,
      created_at: `2026-12-10T00:00:0${id.length}Z`,
      ...over,
    });
    const response = (entryId: string, side: string, kind: string, at: string) => ({
      id: `r-${entryId}-${side}`,
      entry_id: entryId,
      case_id: CASE,
      side_id: side,
      author_user_id: null,
      response: kind,
      body: {},
      created_at: at,
    });
    const fake = scriptedDb([
      gate,
      {
        table: "nora_case_sides",
        data: [
          { id: SIDE, kind: "parent", label: "Father" },
          { id: AGENCY, kind: "agency", label: "Department" },
        ],
      },
      { table: "nora_case_members", data: [{ side_id: SIDE }, { side_id: AGENCY }] },
      {
        rpc: "nora_case_entries_for",
        data: [
          entry("ev1", SIDE, { kind: "order_version" }),
          entry("et1", SIDE, {
            kind: "requirement",
            body: { action: "Complete an AODA assessment", obligor_kind: "parent", verifier_side_kind: "agency" },
          }),
          entry("ec1", AGENCY, { kind: "stage_claim", body: { detail: "Told at hearing", as_of: "2024-06-01" } }),
          entry("ec2", SIDE, { kind: "stage_claim", visibility: "side" }),
        ],
      },
      {
        rpc: "nora_case_entry_responses_for",
        data: [
          response("ev1", AGENCY, "confirm", "2026-12-10T01:00:00Z"),
          response("et1", AGENCY, "confirm", "2026-12-10T01:00:01Z"),
          response("ec1", SIDE, "dispute", "2026-12-10T01:00:02Z"),
        ],
      },
      {
        rpc: "nora_case_orders_for",
        data: [{ id: ORDER, case_id: CASE, order_kind: "dispositional", title: "Order", entry_id: "ev1", created_at: "x" }],
      },
      {
        rpc: "nora_case_order_versions_for",
        data: [
          {
            id: VERSION,
            case_id: CASE,
            order_id: ORDER,
            version_no: 1,
            entry_id: "ev1",
            prior_version_id: null,
            signed_on: "2024-06-01",
            effective_on: null,
            case_document_id: null,
            created_at: "x",
          },
        ],
      },
      {
        rpc: "nora_case_order_clauses_for",
        data: [
          {
            id: CLAUSE,
            case_id: CASE,
            version_id: VERSION,
            clause_key: "C-1",
            position: 1,
            text: "Attend AODA assessment.",
            prior_clause_id: null,
            change: "added",
            created_at: "x",
          },
        ],
      },
      {
        rpc: "nora_case_requirements_for",
        data: [
          {
            id: REQ,
            case_id: CASE,
            clause_id: CLAUSE,
            basis: "order",
            category: "assessment",
            origin_entry_id: "et1",
            created_at: "x",
          },
        ],
      },
      {
        rpc: "nora_case_requirement_terms_for",
        data: [{ id: "t", requirement_id: REQ, entry_id: "et1", created_at: "x" }],
      },
      {
        rpc: "nora_case_stage_claims_for",
        data: [
          { id: "c1", case_id: CASE, requirement_id: REQ, stage: "communicated", claim: "met", occurrence: "", entry_id: "ec1", created_at: "x" },
          { id: "c2", case_id: CASE, requirement_id: REQ, stage: "attempted", claim: "met", occurrence: "", entry_id: "ec2", created_at: "x" },
        ],
      },
    ]);
    const result = await getCaseBoard(fake.db, { userId: USER, caseId: CASE });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [order] = result.data.orders;
    expect(order.operative_version_id).toBe(VERSION);
    expect(order.versions[0]).toMatchObject({ standing: "agreed", stances: { [AGENCY]: "confirm" } });
    const [requirement] = result.data.requirements;
    expect(requirement).toMatchObject({
      status: "live",
      order_id: ORDER,
      reached: "required",
      gaps: [],
      terms: { standing: "agreed", body: { action: "Complete an AODA assessment" } },
    });
    expect(Object.fromEntries(requirement.stages.map((cell) => [cell.stage, cell.state]))).toEqual({
      required: "confirmed",
      communicated: "disputed",
      enabled: "open",
      attempted: "open",
      completed: "open",
      verified: "open",
    });
    expect(requirement.stages.find((cell) => cell.stage === "attempted")?.draft_entry_ids).toEqual(["ec2"]);
    expect(requirement.claims.find((claim) => claim.id === "c1")).toMatchObject({
      detail: "Told at hearing",
      as_of: "2024-06-01",
      stances: { [SIDE]: "dispute" },
    });
    fake.done();
  });
});
