import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../../lib/supabase";
import { caseAssistantLimits } from "../caseAssistant.limits";
import type { CaseAssistantModel, CaseAssistantModelRun } from "../caseAssistant.model";
import type { CaseReader } from "../caseAssistant.tools";

const mocks = vi.hoisted(() => ({
  requireMembership: vi.fn(),
  auditCaseAction: vi.fn(),
  countTurnsSince: vi.fn(),
  spendSince: vi.fn(),
  listThread: vi.fn(),
  insertMessage: vi.fn(),
  insertProposals: vi.fn(),
  decideProposal: vi.fn(),
  pendingProposal: vi.fn(),
  clearThread: vi.fn(),
}));

vi.mock("../../cases/cases.service", () => ({
  requireMembership: mocks.requireMembership,
  auditCaseAction: mocks.auditCaseAction,
}));
vi.mock("../caseAssistant.store", () => ({
  countTurnsSince: mocks.countTurnsSince,
  spendSince: mocks.spendSince,
  listThread: mocks.listThread,
  insertMessage: mocks.insertMessage,
  insertProposals: mocks.insertProposals,
  decideProposal: mocks.decideProposal,
  pendingProposal: mocks.pendingProposal,
  clearThread: mocks.clearThread,
}));

const { runAssistantTurn, getAssistantState, decideAssistantProposal } = await import("../caseAssistant.turn");

const db = {} as Db;
const CASE = "11111111-1111-4111-8111-111111111111";
const SEAT = { case_id: CASE, title: "Sample v. Example", side_id: "side-1", side_label: "Parent", role: "party" };

/** A scripted model: calls the given tools once, then answers with `answer`. */
function fakeModel(script: { calls?: Array<{ name: string; input: Record<string, unknown> }>; answer: unknown; available?: boolean; throws?: boolean }) {
  const runs: CaseAssistantModelRun[] = [];
  const model: CaseAssistantModel = {
    id: "nora-quick",
    available: () => script.available ?? true,
    async run(input) {
      runs.push(input);
      if (script.throws) throw new Error("provider refused");
      if (script.calls?.length) {
        await input.runTools(script.calls.map((call, index) => ({ id: `c${index}`, ...call })));
      }
      return { text: JSON.stringify(script.answer), usage: { inputTokens: 2000, outputTokens: 300 } };
    },
  };
  return { model, runs };
}

const reader: CaseReader = vi.fn(async () => ({
  ok: true as const,
  data: {
    results: [{ case_document_id: "d1", title: "Sample Order", filed_on: null, page: 4, page_end: 4, snippet: "<<visit>>", matched: ["words"], score: 1 }],
    coverage: {},
  },
}));

function deps(model: CaseAssistantModel) {
  return { model, reader: () => reader, limits: caseAssistantLimits({}), now: () => new Date("2026-12-11T15:00:00Z") };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireMembership.mockResolvedValue({ ok: true, data: SEAT });
  mocks.countTurnsSince.mockResolvedValue({ ok: true, count: 3 });
  mocks.spendSince.mockResolvedValue({ ok: true, usd: 0.5 });
  mocks.listThread.mockResolvedValue({ ok: true, messages: [], proposals: [] });
  let n = 0;
  mocks.insertMessage.mockImplementation(async () => ({ ok: true, id: `m${++n}`, created_at: "2026-12-11T15:00:00Z" }));
  mocks.insertProposals.mockImplementation(async (_db, _thread, messageId, proposals) => ({
    ok: true,
    rows: proposals.map((p: { action_id: string; params: object }, i: number) => ({ id: `p${i}`, message_id: messageId, status: "proposed", ...p })),
  }));
});

describe("runAssistantTurn", () => {
  it("answers with checked citations, screen effects and proposals, and audits ids only", async () => {
    const { model, runs } = fakeModel({
      calls: [
        { name: "search_documents", input: { query: "visit" } },
        { name: "navigate", input: { view: "case.documents" } },
        { name: "record_fact", input: { visibility: "side", fact: "visit_day", value: "Tuesday" } },
      ],
      answer: { blocks: [{ kind: "fact", text: "A visit is mentioned.", cites: [{ case_document_id: "d1", page: 4 }] }] },
    });
    const result = await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "find visits" }, deps(model));
    expect(result.ok).toBe(true);
    if (!result.ok || result.data.mode !== "model") throw new Error("expected a model turn");
    expect(result.data.assistant.blocks).toEqual([
      { kind: "fact", text: "A visit is mentioned.", cites: [{ case_document_id: "d1", page: 4 }] },
    ]);
    expect(result.data.assistant.effects).toEqual([{ kind: "navigate", view: "case.documents" }]);
    expect(result.data.assistant.proposals).toEqual([
      { id: "p0", action_id: "record_fact", params: { visibility: "side", fact: "visit_day", value: "Tuesday" }, status: "proposed" },
    ]);
    expect(result.data.turns_left).toBe(36);
    expect(runs[0].system).toContain("No legal advice");
    expect(runs[0].tools.map((t) => t.function.name)).toContain("sign_report");

    // Cost: 2000 in at $1/M + 300 out at $5/M.
    expect(mocks.insertMessage.mock.calls[1][2]).toMatchObject({ role: "assistant", model: "nora-quick", costUsd: 0.0035 });
    const actions = mocks.auditCaseAction.mock.calls.map((call) => call[1].action);
    expect(actions).toEqual(["case.assistant.turn", "case.assistant.action_proposed"]);
    const proposedDetail = mocks.auditCaseAction.mock.calls[1][1].detail;
    expect(JSON.stringify(proposedDetail)).not.toContain("Tuesday");
  });

  it("drops to command mode without a model, storing nothing", async () => {
    const { model, runs } = fakeModel({ answer: {}, available: false });
    const result = await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "hello" }, deps(model));
    expect(result).toEqual({ ok: true, data: { mode: "commands", reason: "no_model" } });
    expect(runs).toHaveLength(0);
    expect(mocks.insertMessage).not.toHaveBeenCalled();
  });

  it("stops at the daily turn limit and the deployment spend cap", async () => {
    mocks.countTurnsSince.mockResolvedValue({ ok: true, count: 40 });
    const { model } = fakeModel({ answer: {} });
    expect(await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "hi" }, deps(model))).toEqual({
      ok: true,
      data: { mode: "commands", reason: "daily_limit" },
    });
    mocks.countTurnsSince.mockResolvedValue({ ok: true, count: 1 });
    mocks.spendSince.mockResolvedValue({ ok: true, usd: 5 });
    expect(await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "hi" }, deps(model))).toEqual({
      ok: true,
      data: { mode: "commands", reason: "spend_cap" },
    });
  });

  it("answers a provider failure in command mode without storing the message", async () => {
    const { model } = fakeModel({ answer: {}, throws: true });
    const result = await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "hi" }, deps(model));
    expect(result).toEqual({ ok: true, data: { mode: "commands", reason: "model_failed" } });
    expect(mocks.insertMessage).not.toHaveBeenCalled();
  });

  it("answers a case the caller is not on as not found, before any model call", async () => {
    mocks.requireMembership.mockResolvedValue({ ok: false, kind: "not_found", detail: "Case not found" });
    const { model, runs } = fakeModel({ answer: {} });
    const result = await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "hi" }, deps(model));
    expect(result).toMatchObject({ ok: false, kind: "not_found" });
    expect(runs).toHaveLength(0);
  });

  it("refuses an empty or over-long message", async () => {
    const { model } = fakeModel({ answer: {} });
    expect(await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "  " }, deps(model))).toMatchObject({ ok: false, kind: "validation" });
    expect(await runAssistantTurn(db, { userId: "u1", caseId: CASE, text: "x".repeat(2001) }, deps(model))).toMatchObject({
      ok: false,
      kind: "validation",
    });
  });
});

describe("getAssistantState", () => {
  it("shows only the caller's own thread, with proposals on their message", async () => {
    mocks.listThread.mockResolvedValue({
      ok: true,
      messages: [
        { id: "m1", role: "person", body: { text: "hi" }, model: null, created_at: "t1" },
        { id: "m2", role: "assistant", body: { blocks: [], effects: [] }, model: "nora-quick", created_at: "t2" },
      ],
      proposals: [{ id: "p1", message_id: "m2", action_id: "adopt_proposal", params: { entry_id: "e" }, status: "confirmed" }],
    });
    const { model } = fakeModel({ answer: {} });
    const result = await getAssistantState(db, { userId: "u1", caseId: CASE }, deps(model));
    expect(mocks.listThread).toHaveBeenCalledWith(db, { userId: "u1", caseId: CASE }, 50);
    expect(result).toMatchObject({
      ok: true,
      data: {
        mode: "model",
        model: "nora-quick",
        turns_left: 37,
        messages: [{ id: "m1", text: "hi" }, { id: "m2", proposals: [{ id: "p1", status: "confirmed" }] }],
      },
    });
  });
});

describe("decideAssistantProposal", () => {
  it("records a decision once and audits it", async () => {
    mocks.pendingProposal.mockResolvedValueOnce({ ok: true, row: { id: "22222222-2222-4222-8222-222222222222", action_id: "adopt_proposal" } });
    mocks.decideProposal.mockResolvedValueOnce({ ok: true, row: { id: "22222222-2222-4222-8222-222222222222", action_id: "adopt_proposal" } });
    const id = "22222222-2222-4222-8222-222222222222";
    const first = await decideAssistantProposal(db, { userId: "u1", caseId: CASE, proposalId: id, decision: "confirmed" });
    expect(first).toEqual({ ok: true, data: { id, status: "confirmed" } });
    expect(mocks.auditCaseAction.mock.calls[0][1].action).toBe("case.assistant.action_confirmed");

    mocks.decideProposal.mockResolvedValueOnce({ ok: true, row: null });
    expect(await decideAssistantProposal(db, { userId: "u1", caseId: CASE, proposalId: id, decision: "declined" })).toMatchObject({
      ok: false,
      kind: "conflict",
    });
    expect(await decideAssistantProposal(db, { userId: "u1", caseId: CASE, proposalId: id, decision: "maybe" })).toMatchObject({
      ok: false,
      kind: "validation",
    });
  });

  it("confirms a send only with its typed word", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    const row = { id, action_id: "sign_report" };
    mocks.pendingProposal.mockResolvedValue({ ok: true, row });
    mocks.decideProposal.mockResolvedValue({ ok: true, row });
    const base = { userId: "u1", caseId: CASE, proposalId: id, decision: "confirmed" };
    expect(await decideAssistantProposal(db, base)).toMatchObject({ ok: false, kind: "validation" });
    expect(await decideAssistantProposal(db, { ...base, typed: "yes" })).toMatchObject({ ok: false, kind: "validation" });
    expect(mocks.decideProposal).not.toHaveBeenCalled();
    expect(await decideAssistantProposal(db, { ...base, typed: " Sign " })).toEqual({ ok: true, data: { id, status: "confirmed" } });
    // Declining a send needs no word.
    expect(await decideAssistantProposal(db, { ...base, decision: "declined" })).toMatchObject({ ok: true });
  });
});
