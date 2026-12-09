import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scriptedDb } from "../../../__tests__/helpers/scriptedDb";
import {
  CASE_ROLES,
  CASE_SIDE_KINDS,
  ROLES_FOR_SIDE,
  acceptCaseInvitation,
  addCaseEntry,
  cancelCaseInvitation,
  createCase,
  getCase,
  inviteToCase,
  listCaseEntries,
  listMyCaseInvitations,
  removeCaseMember,
  respondToCaseEntry,
  withdrawCaseEntry,
} from "../cases.service";

// What the database decides (who sees which entry, who may write as which
// side) is proved against Postgres by src/__tests__/sql/nora-cases.isolation.sql.
// These tests cover what THIS file adds around it: nothing is queried before
// the payload is valid and the caller is on the case, the record is reached
// only through the reader-scoped functions, and a refusal from the database
// becomes the right HTTP-shaped answer without its message.

const USER = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const SIDE = "33333333-3333-4333-8333-333333333333";
const OTHER_SIDE = "44444444-4444-4444-8444-444444444444";
const ENTRY = "55555555-5555-4555-8555-555555555555";
const INVITATION = "66666666-6666-4666-8666-666666666666";

const seat = (over: Record<string, unknown> = {}) => ({
  case_id: CASE,
  title: "In re A.B.",
  jurisdiction: "us-wi",
  case_number: null,
  status: "active",
  created_at: "2026-12-09T00:00:00Z",
  updated_at: "2026-12-09T00:00:00Z",
  member_id: "77777777-7777-4777-8777-777777777777",
  side_id: SIDE,
  side_kind: "parent",
  side_label: "Father",
  role: "party",
  is_admin: true,
  ...over,
});

describe("the membership gate", () => {
  it("answers not found for a case the caller is not on, and reads nothing else", async () => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(await getCase(fake.db, { userId: USER, caseId: CASE })).toEqual({
      ok: false,
      kind: "not_found",
      detail: "Case not found",
    });
    expect(fake.calls[0].args).toEqual({ p_user_id: USER, p_case_id: CASE });
    fake.done();
  });

  it("never sends a malformed case id to the database", async () => {
    const fake = scriptedDb([]);
    for (const call of [
      () => getCase(fake.db, { userId: USER, caseId: "not-a-uuid" }),
      () => listCaseEntries(fake.db, { userId: USER, caseId: "1 or 1=1" }),
      () => removeCaseMember(fake.db, { userId: USER, caseId: "x", memberId: ENTRY }),
      () => withdrawCaseEntry(fake.db, { userId: USER, caseId: "x", entryId: ENTRY }),
    ]) {
      expect(await call()).toMatchObject({ ok: false, kind: "not_found" });
    }
    fake.done();
  });

  it.each([
    ["an entry", () => ({ visibility: "shared", kind: "note", text: "x" }), addCaseEntry],
    ["an invitation", () => ({ email: "a@example.test", role: "counsel" }), inviteToCase],
  ] as const)("stops %s for a non-member before the write", async (_name, body, run) => {
    const fake = scriptedDb([{ rpc: "nora_case_memberships", data: [] }]);
    expect(await run(fake.db, { userId: USER, caseId: CASE, body: body() })).toMatchObject({
      ok: false,
      kind: "not_found",
    });
    fake.done();
  });
});

describe("reading the record", () => {
  it("reads entries and responses only through the reader-scoped functions", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      {
        rpc: "nora_case_entries_for",
        data: [
          { id: ENTRY, side_id: OTHER_SIDE, visibility: "shared" },
          { id: "e2", side_id: SIDE, visibility: "side" },
        ],
      },
      {
        rpc: "nora_case_entry_responses_for",
        data: [{ id: "r1", entry_id: ENTRY, side_id: SIDE, response: "dispute" }],
      },
    ]);
    const result = await listCaseEntries(fake.db, { userId: USER, caseId: CASE });
    expect(result).toMatchObject({
      ok: true,
      data: {
        entries: [
          { id: ENTRY, responses: [{ id: "r1", response: "dispute" }] },
          { id: "e2", responses: [] },
        ],
      },
    });
    // Both reads carry the READER, so the database decides what comes back.
    expect(fake.calls[1].args).toEqual({ p_case_id: CASE, p_user_id: USER });
    expect(fake.calls[2].args).toEqual({ p_case_id: CASE, p_user_id: USER });
    fake.done();
  });

  it("has no direct query against the record tables anywhere in the module", () => {
    const source = readFileSync(path.resolve(__dirname, "../cases.service.ts"), "utf8");
    expect(source).not.toMatch(/from\(\s*"nora_case_entries"\s*\)/);
    expect(source).not.toMatch(/from\(\s*"nora_case_entry_responses"\s*\)/);
  });

  it("shows a member only their own side's pending invitations, and those they sent", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { table: "nora_case_sides", data: [] },
      { table: "nora_case_members", data: [] },
      {
        table: "nora_case_invitations",
        data: [
          { id: "own", side_id: SIDE, invited_by: "someone", email: "mine@example.test" },
          { id: "sent", side_id: OTHER_SIDE, invited_by: USER, email: "agency@example.test" },
          { id: "theirs", side_id: OTHER_SIDE, invited_by: "someone", email: "secret@example.test" },
        ],
      },
    ]);
    const result = await getCase(fake.db, { userId: USER, caseId: CASE });
    expect(result).toMatchObject({
      ok: true,
      data: { invitations: [{ id: "own" }, { id: "sent" }] },
    });
    expect(JSON.stringify(result)).not.toContain("secret@example.test");
    // Removed members are not listed.
    expect(fake.calls[2].filters).toContainEqual(["is", "removed_at", null]);
    fake.done();
  });
});

describe("writing to the record", () => {
  it.each([
    [{ visibility: "public", kind: "note", text: "x" }, "visibility"],
    [{ visibility: "shared", kind: "rumour", text: "x" }, "kind"],
    [{ visibility: "shared", kind: "note", text: "   " }, "text"],
    [{ visibility: "shared", kind: "note", text: "x".repeat(10_001) }, "text"],
    [{ visibility: "shared", kind: "note", text: "x", occurred_on: "03/04/2026" }, "occurred_on"],
    [{ visibility: "shared", kind: "note", text: "x", supersedes_id: "nope" }, "supersedes_id"],
    ["not an object", "needs"],
  ])("rejects %j before any query", async (body, word) => {
    const fake = scriptedDb([]);
    const result = await addCaseEntry(fake.db, { userId: USER, caseId: CASE, body });
    expect(result).toMatchObject({ ok: false, kind: "validation" });
    expect((result as { detail: string }).detail).toContain(word);
    fake.done();
  });

  it("sends the author and never a side: the database derives it", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_add_case_entry", data: ENTRY },
    ]);
    const result = await addCaseEntry(fake.db, {
      userId: USER,
      caseId: CASE,
      // A caller trying to speak as another side is simply ignored.
      body: {
        visibility: "shared",
        kind: "statement",
        text: "  Attended on 3 March.  ",
        occurred_on: "2026-03-03",
        side_id: OTHER_SIDE,
        author_user_id: "someone-else",
      },
    });
    expect(result).toEqual({ ok: true, data: { id: ENTRY } });
    expect(fake.calls[1].args).toEqual({
      p_case_id: CASE,
      p_user_id: USER,
      p_visibility: "shared",
      p_kind: "statement",
      p_body: { text: "Attended on 3 March.", occurred_on: "2026-03-03" },
      p_supersedes_id: null,
    });
    fake.done();
  });

  it.each([
    ["42501", "not_found"],
    ["23505", "conflict"],
    ["55000", "conflict"],
    ["23514", "validation"],
  ])("maps a %s refusal to %s without the database's message", async (code, kind) => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_add_case_entry", error: { code, message: "internal detail: nora_case_entries_guard" } },
    ]);
    const result = await addCaseEntry(fake.db, {
      userId: USER,
      caseId: CASE,
      body: { visibility: "shared", kind: "note", text: "x" },
    });
    expect(result).toMatchObject({ ok: false, kind });
    expect(JSON.stringify(result)).not.toContain("internal detail");
    fake.done();
  });

  it("treats an unrecognized database error as internal, not as a refusal", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_add_case_entry", error: { code: "08006", message: "connection failure" } },
    ]);
    expect(
      await addCaseEntry(fake.db, {
        userId: USER,
        caseId: CASE,
        body: { visibility: "shared", kind: "note", text: "x" },
      }),
    ).toMatchObject({ ok: false, kind: "error" });
    fake.done();
  });

  it("refuses withdrawing another side's entry as forbidden", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_withdraw_case_entry", error: { code: "42501" } },
    ]);
    expect(
      await withdrawCaseEntry(fake.db, { userId: USER, caseId: CASE, entryId: ENTRY }),
    ).toMatchObject({ ok: false, kind: "forbidden" });
    fake.done();
  });

  it("requires words for a dispute or comment, not for a confirmation", async () => {
    const none = scriptedDb([]);
    for (const response of ["dispute", "comment"]) {
      expect(
        await respondToCaseEntry(none.db, { userId: USER, caseId: CASE, entryId: ENTRY, body: { response } }),
      ).toMatchObject({ ok: false, kind: "validation" });
    }
    expect(
      await respondToCaseEntry(none.db, { userId: USER, caseId: CASE, entryId: ENTRY, body: { response: "agree" } }),
    ).toMatchObject({ ok: false, kind: "validation" });
    none.done();

    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_respond_to_case_entry", data: "r1" },
    ]);
    expect(
      await respondToCaseEntry(fake.db, { userId: USER, caseId: CASE, entryId: ENTRY, body: { response: "confirm" } }),
    ).toEqual({ ok: true, data: { id: "r1" } });
    expect(fake.calls[1].args).toEqual({
      p_entry_id: ENTRY,
      p_user_id: USER,
      p_response: "confirm",
      p_body: {},
    });
    fake.done();
  });

  it("answers not found for another side's private entry, as for no entry", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_respond_to_case_entry", error: { code: "42501" } },
    ]);
    expect(
      await respondToCaseEntry(fake.db, {
        userId: USER,
        caseId: CASE,
        entryId: ENTRY,
        body: { response: "dispute", text: "No." },
      }),
    ).toEqual({ ok: false, kind: "not_found", detail: "Entry not found" });
    fake.done();
  });
});

describe("opening a case and inviting people", () => {
  it.each([
    [{ title: "", side_kind: "parent", side_label: "Father", role: "party" }, "title"],
    [{ title: "x", jurisdiction: "Wisconsin", side_kind: "parent", side_label: "Father", role: "party" }, "jurisdiction"],
    [{ title: "x", side_kind: "judge", side_label: "Court", role: "clerk" }, "side_kind"],
    [{ title: "x", side_kind: "parent", side_label: "Father", role: "judicial_officer" }, "parent side"],
    [{ title: "x", side_kind: "agency", side_label: "Department", role: "party" }, "agency side"],
  ])("rejects %j before any query", async (body, word) => {
    const fake = scriptedDb([]);
    const result = await createCase(fake.db, { userId: USER, body });
    expect(result).toMatchObject({ ok: false, kind: "validation" });
    expect((result as { detail: string }).detail).toContain(word);
    fake.done();
  });

  it("creates the case, the creator's side and membership in one call", async () => {
    const fake = scriptedDb([
      { rpc: "nora_create_case", data: CASE },
      { rpc: "nora_case_memberships", data: [seat()] },
    ]);
    const result = await createCase(fake.db, {
      userId: USER,
      body: { title: " In re A.B. ", jurisdiction: "us-wi", side_kind: "parent", side_label: "Father", role: "party" },
    });
    expect(result).toMatchObject({ ok: true, data: { case_id: CASE, is_admin: true } });
    expect(fake.calls[0].args).toEqual({
      p_user_id: USER,
      p_title: "In re A.B.",
      p_jurisdiction: "us-wi",
      p_case_number: null,
      p_side_kind: "parent",
      p_side_label: "Father",
      p_role: "party",
    });
    fake.done();
  });

  it("defaults an invitation to the caller's own side", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_invite_to_case", data: INVITATION },
    ]);
    expect(
      await inviteToCase(fake.db, {
        userId: USER,
        caseId: CASE,
        body: { email: " Lawyer@Example.Test ", role: "counsel" },
      }),
    ).toEqual({ ok: true, data: { id: INVITATION } });
    expect(fake.calls[1].args).toMatchObject({
      p_email: "lawyer@example.test",
      p_side_id: SIDE,
      p_new_side_kind: null,
      p_is_admin: false,
    });
    fake.done();
  });

  it("passes a new side through and checks the role against it first", async () => {
    const none = scriptedDb([{ rpc: "nora_case_memberships", data: [seat()] }]);
    expect(
      await inviteToCase(none.db, {
        userId: USER,
        caseId: CASE,
        body: { email: "w@example.test", role: "party", new_side: { kind: "agency", label: "Department" } },
      }),
    ).toMatchObject({ ok: false, kind: "validation" });
    none.done();

    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_invite_to_case", data: INVITATION },
    ]);
    await inviteToCase(fake.db, {
      userId: USER,
      caseId: CASE,
      body: { email: "w@example.test", role: "staff", new_side: { kind: "agency", label: "Department" } },
    });
    expect(fake.calls[1].args).toMatchObject({
      p_side_id: null,
      p_new_side_kind: "agency",
      p_new_side_label: "Department",
    });
    fake.done();
  });

  it("reports the database's refusal to invite onto another side as forbidden", async () => {
    const fake = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { rpc: "nora_invite_to_case", error: { code: "42501" } },
    ]);
    expect(
      await inviteToCase(fake.db, {
        userId: USER,
        caseId: CASE,
        body: { email: "spy@example.test", role: "staff", side_id: OTHER_SIDE },
      }),
    ).toMatchObject({ ok: false, kind: "forbidden" });
    fake.done();
  });

  it("lets an unconfirmed address see and accept nothing, without a query", async () => {
    const fake = scriptedDb([]);
    expect(await listMyCaseInvitations(fake.db, { userEmail: "" })).toEqual({ ok: true, data: [] });
    expect(
      await acceptCaseInvitation(fake.db, { userId: USER, userEmail: "", invitationId: INVITATION }),
    ).toMatchObject({ ok: false, kind: "not_found" });
    fake.done();
  });

  it("accepts with the caller's confirmed address and explains the one-side rule on conflict", async () => {
    const fake = scriptedDb([{ rpc: "nora_accept_case_invitation", error: { code: "23505" } }]);
    const result = await acceptCaseInvitation(fake.db, {
      userId: USER,
      userEmail: "Lawyer@Example.Test",
      invitationId: INVITATION,
    });
    expect(result).toMatchObject({ ok: false, kind: "conflict" });
    expect((result as { detail: string }).detail).toContain("one side");
    expect(fake.calls[0].args).toEqual({
      p_invitation_id: INVITATION,
      p_user_id: USER,
      p_email: "lawyer@example.test",
    });
    fake.done();
  });

  it("hides another side's invitation from cancel, and needs an admin for one's own", async () => {
    const theirs = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat()] },
      { table: "nora_case_invitations", data: { id: INVITATION, side_id: OTHER_SIDE, invited_by: "someone" } },
    ]);
    expect(
      await cancelCaseInvitation(theirs.db, { userId: USER, caseId: CASE, invitationId: INVITATION }),
    ).toMatchObject({ ok: false, kind: "not_found" });
    theirs.done();

    const notAdmin = scriptedDb([
      { rpc: "nora_case_memberships", data: [seat({ is_admin: false })] },
      { table: "nora_case_invitations", data: { id: INVITATION, side_id: SIDE, invited_by: "someone" } },
    ]);
    expect(
      await cancelCaseInvitation(notAdmin.db, { userId: USER, caseId: CASE, invitationId: INVITATION }),
    ).toMatchObject({ ok: false, kind: "forbidden" });
    notAdmin.done();
  });
});

describe("the role table matches the database rule", () => {
  // ROLES_FOR_SIDE only produces a friendlier 400; the rule that binds is
  // public.nora_case_role_fits_side. If the two drift, a valid request is
  // refused here or an invalid one reaches the constraint.
  const sql = readFileSync(
    path.resolve(__dirname, "../../../../migrations/20261209_01_nora_cases.sql"),
    "utf8",
  );
  const body = sql.slice(
    sql.indexOf("function public.nora_case_role_fits_side"),
    sql.indexOf("-- Members and invitations: the role must fit the side's kind."),
  );

  it.each(CASE_SIDE_KINDS)("for a %s side", (kind) => {
    const line = body.split("\n").find((l) => l.includes(`when '${kind}'`));
    expect(line, `no rule for ${kind} in the migration`).toBeDefined();
    const roles = [...(line as string).matchAll(/'([a-z_]+)'/g)]
      .map((m) => m[1])
      .filter((value) => value !== kind);
    expect([...roles].sort()).toEqual([...ROLES_FOR_SIDE[kind]].sort());
    for (const role of roles) expect(CASE_ROLES).toContain(role);
  });
});
