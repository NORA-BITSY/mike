import { beforeEach, describe, expect, it, vi } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";

const mocks = vi.hoisted(() => ({ recordAudit: vi.fn() }));
vi.mock("../../../lib/audit", () => ({ recordAudit: mocks.recordAudit }));
import { TRACK_ROUTES, getCaseTracks, recordCaseTrackEntry } from "../cases.service";
import { buildTrackBody, type TrackRoute } from "../cases.tracking";

// The database rules are proved by src/__tests__/sql/nora-case-tracks.isolation.sql,
// derivation by cases.tracks.test.ts, and the whole path through PostgREST by
// src/__tests__/integration/cases.tracks.supabase.test.ts. These cover what the
// service adds: validation before any query, the membership gate, refusal
// mapping, and audit rows that carry no text.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const SIDE = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const ENTRY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REQ = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const gate = () => ({
  rpc: "nora_case_memberships",
  data: [
    {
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
    },
  ],
});
const audited = () => mocks.recordAudit.mock.calls.map((call) => call[1] as { action: string; detail: Record<string, unknown> });

beforeEach(() => mocks.recordAudit.mockReset());

const VALID: Record<TrackRoute, Record<string, unknown>> = {
  visits: { on: "2025-10-08", status: "cancelled", cause: "agency", minutes_scheduled: 120, requirement_id: REQ },
  "visitation-changes": { change: "suspended", effective_on: "2025-09-25", authority: "agency_decision", reason: "Memo" },
  "permanency-goals": { goal: "reunification", concurrent_goal: "adoption", set_on: "2025-11-24", source: "court_order" },
  barriers: { category: "transportation", text: "No car", raised_on: "2025-09-01", requirement_ids: [REQ] },
  assistance: { category: "payment", text: "Bus fare", offered_on: "2025-09-10", barrier_ids: [ENTRY], to_side_id: OTHER },
  "assistance-outcomes": { assistance_id: ENTRY, outcome: "accepted", on: "2025-09-11" },
  communications: { channel: "email", sent_on: "2025-09-01", subject: "Visit schedule", reply_by: "2025-09-08" },
};

describe("buildTrackBody", () => {
  it("accepts a valid body for every track statement", () => {
    for (const route of Object.keys(TRACK_ROUTES) as TrackRoute[]) {
      expect(buildTrackBody(route, VALID[route]).ok, route).toBe(true);
    }
  });

  it("refuses what the kind guard would refuse, with a sentence", () => {
    const refused: Array<[TrackRoute, Record<string, unknown>]> = [
      ["visits", { on: "2025-10-08", status: "cancelled" }],
      ["visits", { on: "2025-02-30", status: "held" }],
      ["visits", { on: "2025-10-08", status: "held", minutes_held: 2000 }],
      ["visits", { on: "2025-10-08", status: "held", slot: 100 }],
      ["visitation-changes", { change: "suspended", effective_on: "2025-09-25", authority: "agency_decision" }],
      ["visitation-changes", { change: "expanded", effective_on: "2025-09-25", ends_on: "2025-09-01", authority: "court_order" }],
      ["permanency-goals", { goal: "adoption", concurrent_goal: "adoption", set_on: "2025-11-24", source: "court_order" }],
      ["permanency-goals", { goal: "tpr", set_on: "2025-11-24", source: "court_order" }],
      ["barriers", { category: "transportation", text: " ", raised_on: "2025-09-01" }],
      ["barriers", { category: "transportation", text: "x", raised_on: "2025-09-01", requirement_ids: ["not-an-id"] }],
      ["assistance", { category: "magic", text: "x", offered_on: "2025-09-10" }],
      ["assistance-outcomes", { outcome: "accepted", on: "2025-09-11" }],
      ["communications", { channel: "email", sent_on: "2025-09-10", subject: "x", reply_by: "2025-09-01" }],
      ["communications", { channel: "email", sent_on: "2025-09-10", subject: "x", reply_requested: "yes" }],
    ];
    for (const [route, body] of refused) {
      const result = buildTrackBody(route, body);
      expect(result.ok, `${route} ${JSON.stringify(body)}`).toBe(false);
    }
  });

  it("keys a visit by its date, and a second visit that day by its slot", () => {
    const first = buildTrackBody("visits", { on: "2025-10-08", status: "held" });
    const second = buildTrackBody("visits", { on: "2025-10-08", status: "held", slot: 2 });
    expect(first.ok && first.value.body.visit_key).toBe("2025-10-08");
    expect(second.ok && second.value.body.visit_key).toBe("2025-10-08.2");
    // A held visit carries no cause, even if one was sent.
    const held = buildTrackBody("visits", { on: "2025-10-08", status: "held", cause: "agency" });
    expect(held.ok && "cause" in held.value.body).toBe(false);
  });

  it("asks for a reply when a reply date is given", () => {
    const built = buildTrackBody("communications", VALID.communications);
    expect(built.ok && built.value.body.reply_requested).toBe(true);
  });
});

describe("recordCaseTrackEntry", () => {
  it("refuses an unknown track and a malformed body before any query", async () => {
    const fake = scriptedDb([]);
    expect(await recordCaseTrackEntry(fake.db, { userId: USER, caseId: CASE, track: "toString", body: {} })).toMatchObject({
      ok: false,
      kind: "not_found",
    });
    expect(
      await recordCaseTrackEntry(fake.db, { userId: USER, caseId: CASE, track: "visits", body: { visibility: "public", ...VALID.visits } }),
    ).toMatchObject({ ok: false, kind: "validation" });
    expect(await recordCaseTrackEntry(fake.db, { userId: USER, caseId: CASE, track: "visits", body: { visibility: "shared" } })).toMatchObject({
      ok: false,
      kind: "validation",
    });
    fake.done();
  });

  it("keeps CHIPS tracks to CHIPS cases, and messages to every case type", async () => {
    const eviction = () => {
      const g = gate();
      return { ...g, data: [{ ...g.data[0], case_type: "housing_eviction" }] };
    };
    let fake = scriptedDb([eviction()]);
    expect(
      await recordCaseTrackEntry(fake.db, { userId: USER, caseId: CASE, track: "visits", body: { visibility: "shared", ...VALID.visits } }),
    ).toMatchObject({ ok: false, kind: "validation", detail: "This kind of case does not keep that track." });
    fake.done();
    fake = scriptedDb([eviction(), { rpc: "nora_add_case_track_entry", data: ENTRY }]);
    expect(
      await recordCaseTrackEntry(fake.db, {
        userId: USER,
        caseId: CASE,
        track: "communications",
        body: { visibility: "shared", ...VALID.communications },
      }),
    ).toMatchObject({ ok: true });
    fake.done();
  });

  it("hides a case the caller is not on", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(
      await recordCaseTrackEntry(fake.db, { userId: USER, caseId: CASE, track: "barriers", body: { visibility: "shared", ...VALID.barriers } }),
    ).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("writes through nora_add_case_track_entry and audits the kind, not the text", async () => {
    const fake = scriptedDb([gate(), { rpc: "nora_add_case_track_entry", data: ENTRY }]);
    const result = await recordCaseTrackEntry(fake.db, {
      userId: USER,
      caseId: CASE,
      track: "barriers",
      body: { visibility: "shared", ...VALID.barriers, assistance_needed: "Gas cards or a bus pass" },
    });
    expect(result).toEqual({ ok: true, data: { entry_id: ENTRY } });
    expect(fake.calls[1].args).toMatchObject({
      p_case_id: CASE,
      p_user_id: USER,
      p_kind: "barrier",
      p_visibility: "shared",
      p_body: { text: "No car", category: "transportation", status: "open", requirement_ids: [REQ] },
    });
    expect(audited()).toEqual([
      expect.objectContaining({ action: "case.track.recorded", detail: expect.objectContaining({ kind: "barrier", entry_id: ENTRY }) }),
    ]);
    expect(JSON.stringify(audited())).not.toMatch(/No car|bus pass/);
  });

  it("checks the side an offer is addressed to", async () => {
    let fake = scriptedDb([gate(), { table: "nora_case_sides", data: null }]);
    expect(
      await recordCaseTrackEntry(fake.db, { userId: USER, caseId: CASE, track: "assistance", body: { visibility: "shared", ...VALID.assistance } }),
    ).toMatchObject({ ok: false, kind: "validation" });
    fake = scriptedDb([gate(), { table: "nora_case_sides", data: { id: SIDE } }]);
    expect(
      await recordCaseTrackEntry(fake.db, {
        userId: USER,
        caseId: CASE,
        track: "assistance",
        body: { visibility: "shared", ...VALID.assistance, to_side_id: SIDE },
      }),
    ).toMatchObject({ ok: false, kind: "validation" });
  });

  it("maps a refused reference onto a sentence that says nothing of what exists", async () => {
    const fake = scriptedDb([gate(), { rpc: "nora_add_case_track_entry", error: { code: "23514" } }]);
    const result = await recordCaseTrackEntry(fake.db, {
      userId: USER,
      caseId: CASE,
      track: "assistance-outcomes",
      body: { visibility: "shared", ...VALID["assistance-outcomes"] },
    });
    expect(result).toMatchObject({ ok: false, kind: "validation" });
    expect(audited()).toEqual([]);
  });
});

describe("getCaseTracks", () => {
  it("refuses a bad as_of before any query, and hides a case the caller is not on", async () => {
    let fake = scriptedDb([]);
    expect(await getCaseTracks(fake.db, { userId: USER, caseId: CASE, asOf: "soon" })).toMatchObject({ ok: false, kind: "validation" });
    fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(await getCaseTracks(fake.db, { userId: USER, caseId: CASE })).toMatchObject({ ok: false, kind: "not_found" });
  });
});
