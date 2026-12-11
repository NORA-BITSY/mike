import { describe, expect, it, vi } from "vitest";
import { CASE_ACTIONS } from "../caseActions.generated";
import { readAnswer, NO_ADVICE_TEXT } from "../caseAssistant.answer";
import { caseAssistantLimits, turnCostUsd, startOfUtcDay } from "../caseAssistant.limits";
import {
  assistantActions,
  assistantToolSchemas,
  caseAssistantToolRunner,
  collectCitations,
  emailsIn,
  newToolRunState,
  validateParams,
  type CaseReader,
  type SeenCitation,
} from "../caseAssistant.tools";

const LIMITS = { toolCallsPerTurn: 3, maxToolResultChars: 12_000 };

describe("assistant tools", () => {
  it("offers navigation, reading, changes and sends", () => {
    const effects = new Set(assistantActions().map((a) => a.effect));
    expect([...effects].sort()).toEqual(["change", "navigate", "read", "send"]);
    const names = assistantToolSchemas().map((t) => t.function.name);
    expect(names).toContain("search_documents");
    expect(names).toContain("record_fact");
    expect(names).toContain("sign_report");
  });

  it("tells the model a send needs the person's typed word", () => {
    const sign = assistantToolSchemas().find((t) => t.function.name === "sign_report");
    expect(sign?.function.description).toMatch(/only PROPOSES it: the person must type "sign"/);
  });

  it("turns a send into a proposal, never an action", async () => {
    const reader = vi.fn();
    const state = newToolRunState();
    const run = caseAssistantToolRunner(reader, state, LIMITS);
    const results = await run([{ id: "1", name: "sign_report", input: { as_of: "2026-01-01" } }]);
    expect(JSON.parse(results[0].content).proposed).toMatch(/NOT been done/);
    expect(state.proposals).toEqual([{ action_id: "sign_report", params: { as_of: "2026-01-01" } }]);
    expect(reader).not.toHaveBeenCalled();
  });

  it("invites only an address the person wrote this turn", async () => {
    const state = newToolRunState();
    const run = caseAssistantToolRunner(vi.fn(), state, LIMITS, "Please invite Sam.Lee@Example.org as counsel");
    const results = await run([
      { id: "1", name: "invite_member", input: { email: "someone@elsewhere.test", role: "counsel" } },
      { id: "2", name: "invite_member", input: { email: "sam.lee@example.org", role: "counsel" } },
    ]);
    expect(JSON.parse(results[0].content).error).toMatch(/person wrote/);
    expect(state.proposals).toEqual([
      { action_id: "invite_member", params: { email: "sam.lee@example.org", role: "counsel" } },
    ]);
    expect([...emailsIn("a@b.co, <c.d@e.org>; nope@x")]).toEqual(["a@b.co", "c.d@e.org"]);
  });

  it("tells the model a change is only proposed", () => {
    const fact = assistantToolSchemas().find((t) => t.function.name === "record_fact");
    expect(fact?.function.description).toMatch(/only PROPOSES/);
    expect((fact?.function.parameters as { required: string[] }).required).toContain("visibility");
  });

  it("checks parameters against the registry", () => {
    const flag = CASE_ACTIONS.find((a) => a.id === "resolve_flag")!;
    expect(validateParams(flag, { visibility: "shared", flag_key: "f1", state: "resolved", reason: "x" }).ok).toBe(true);
    expect(validateParams(flag, { visibility: "everyone", flag_key: "f1", state: "resolved", reason: "x" })).toMatchObject({ ok: false });
    expect(validateParams(flag, { visibility: "side", flag_key: "f1", state: "resolved" })).toMatchObject({ ok: false });
    expect(validateParams(flag, { visibility: "side", flag_key: "f1", state: "resolved", reason: "x", extra: 1 })).toMatchObject({ ok: false });
  });

  it("reads as the caller, records what it can cite, and never writes", async () => {
    const reader: CaseReader = vi.fn(async () => ({
      ok: true as const,
      data: {
        results: [{ case_document_id: "d1", title: "Sample Order", filed_on: null, page: 2, page_end: 3, snippet: "a <<visit>>", matched: ["words"], score: 1 }],
        coverage: {},
      },
    }));
    const state = newToolRunState();
    const run = caseAssistantToolRunner(reader, state, LIMITS);
    const results = await run([
      { id: "1", name: "search_documents", input: { query: "visit" } },
      { id: "2", name: "record_fact", input: { visibility: "side", fact: "hearing_date", value: "2026-01-02" } },
      { id: "3", name: "navigate", input: { view: "case.requests" } },
      { id: "4", name: "show_timeline", input: {} },
    ]);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledWith("search_documents", { query: "visit" });
    expect(JSON.parse(results[0].content).results[0].snippet).toBe("a visit");
    expect(state.seen).toEqual([
      { case_document_id: "d1", page: 2 },
      { case_document_id: "d1", page: 3 },
    ]);
    expect(state.proposals).toEqual([{ action_id: "record_fact", params: { visibility: "side", fact: "hearing_date", value: "2026-01-02" } }]);
    expect(JSON.parse(results[1].content).proposed).toMatch(/NOT been done/);
    expect(state.effects).toEqual([{ kind: "navigate", view: "case.requests" }]);
    // The fourth call is over the limit of three.
    expect(JSON.parse(results[3].content).error).toMatch(/limit/);
  });

  it("refuses tools that are not in the registry and unknown views", async () => {
    const state = newToolRunState();
    const run = caseAssistantToolRunner(vi.fn(), state, LIMITS);
    const results = await run([
      { id: "1", name: "delete_case", input: {} },
      { id: "2", name: "navigate", input: { view: "admin" } },
    ]);
    expect(JSON.parse(results[0].content).error).toBe("No such tool.");
    expect(JSON.parse(results[1].content).error).toMatch(/one of/);
    expect(state.effects).toEqual([]);
  });

  it("does not pass a read failure's detail to the model unless it is a validation message", async () => {
    const state = newToolRunState();
    const run = caseAssistantToolRunner(async () => ({ ok: false as const, kind: "error" as const, error: new Error("db secret") }), state, LIMITS);
    const [res] = await run([{ id: "1", name: "list_documents", input: {} }]);
    expect(res.content).not.toContain("secret");
  });

  it("collects document pages from nested results", () => {
    const seen: SeenCitation[] = [];
    collectCitations({ events: [{ citations: [{ case_document_id: "a", page: 4 }] }], docs: [{ case_document_id: "b" }] }, seen);
    expect(seen).toEqual([
      { case_document_id: "a", page: 4 },
      { case_document_id: "b", page: null },
    ]);
  });
});

describe("readAnswer", () => {
  const seen: SeenCitation[] = [
    { case_document_id: "d1", page: 2 },
    { case_document_id: "d2", page: null },
  ];

  it("keeps only citations the turn's tools returned", () => {
    const { blocks } = readAnswer(
      JSON.stringify({
        blocks: [
          { kind: "fact", text: "A visit was scheduled.", cites: [{ case_document_id: "d1", page: 2 }, { case_document_id: "d1", page: 9 }] },
          { kind: "fact", text: "The notice lists a date.", cites: [{ case_document_id: "d2", page: 7 }] },
          { kind: "fact", text: "Something from memory.", cites: [{ case_document_id: "zz", page: 1 }] },
          { kind: "note", text: "I opened the documents view.", cites: [] },
        ],
      }),
      seen,
    );
    expect(blocks[0].cites).toEqual([{ case_document_id: "d1", page: 2 }]);
    expect(blocks[1].cites).toEqual([{ case_document_id: "d2", page: 7 }]);
    expect(blocks[2]).toMatchObject({ unsupported: true, cites: [] });
    expect(blocks[3]).toMatchObject({ kind: "note" });
    expect(blocks[3].unsupported).toBeUndefined();
  });

  it("treats a reply that is not the asked-for JSON as unsupported text", () => {
    const { blocks } = readAnswer("Plain words", seen);
    expect(blocks).toEqual([{ text: "Plain words", kind: "fact", cites: [], unsupported: true }]);
  });

  it("reads a fenced JSON reply", () => {
    const { blocks } = readAnswer('```json\n{"blocks":[{"kind":"note","text":"Done."}]}\n```', seen);
    expect(blocks).toEqual([{ text: "Done.", kind: "note", cites: [] }]);
  });

  it("replaces advice with the fixed reply", () => {
    const { blocks, advice } = readAnswer(
      JSON.stringify({ blocks: [{ kind: "fact", text: "You should file an appeal by Friday.", cites: [{ case_document_id: "d1", page: 2 }] }] }),
      seen,
    );
    expect(advice).toBe(true);
    expect(blocks).toEqual([{ text: NO_ADVICE_TEXT, kind: "note", cites: [] }]);
  });

  it("flags legal conclusions without hiding the cited text", () => {
    const { blocks } = readAnswer(
      JSON.stringify({ blocks: [{ kind: "fact", text: "The report was withheld.", cites: [{ case_document_id: "d1", page: 2 }] }] }),
      seen,
    );
    expect(blocks[0].text).toBe("The report was withheld.");
    expect(blocks[0].caution).toMatch(/not been found/);
  });
});

describe("limits", () => {
  it("uses the alpha defaults and prices a turn", () => {
    const limits = caseAssistantLimits({});
    expect(limits).toMatchObject({ turnsPerDay: 40, dailyUsd: 5, toolCallsPerTurn: 6 });
    expect(turnCostUsd({ inputTokens: 10_000, outputTokens: 1_000 }, limits)).toBe(0.015);
    expect(caseAssistantLimits({ NORA_ASSISTANT_DAILY_USD: "-1", NORA_ASSISTANT_TURNS_PER_DAY: "10" })).toMatchObject({
      dailyUsd: 5,
      turnsPerDay: 10,
    });
    expect(startOfUtcDay(new Date("2026-12-11T23:59:00-06:00"))).toBe("2026-12-12T00:00:00.000Z");
  });
});

describe("model switch", () => {
  it("keeps the model off unless the deployment opts in", async () => {
    const { caseAssistantModelEnabled, defaultCaseAssistantModelId } = await import("../caseAssistant.model");
    expect(caseAssistantModelEnabled({})).toBe(false);
    expect(caseAssistantModelEnabled({ NORA_CASE_ASSISTANT_MODEL: "on" })).toBe(true);
    expect(defaultCaseAssistantModelId({})).toBe("nora-quick");
    expect(defaultCaseAssistantModelId({ NORA_ASSISTANT_MODEL: "gpt-4" })).toBe("nora-quick");
    expect(defaultCaseAssistantModelId({ NORA_ASSISTANT_MODEL: "nora-drafting" })).toBe("nora-drafting");
  });
});
