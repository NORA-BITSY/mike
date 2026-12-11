// The case assistant's tools: the action registry (caseActions.generated.ts)
// turned into model tools, and what happens when the model calls one.
//
//   navigate  becomes a screen effect the rail performs.
//   read      runs through the cases facade as the caller (a CaseReader).
//   change    becomes a proposal. Nothing is written: the person confirms
//             on a card and the rail calls the ordinary case route.
//   send      becomes a proposal too. The person confirms by typing the
//             action's confirm word; an invitation may only go to an
//             address the person wrote in this turn's message.

import type { NormalizedToolCall, NormalizedToolResult, OpenAIToolSchema } from "../../lib/llm";
import type { ServiceResult } from "../../lib/serviceResult";
import { CASE_ACTIONS, CASE_VIEWS, type CaseAction, type CaseActionParam } from "./caseActions.generated";

/** The highest registry phase the assistant uses. */
export const CASE_ASSISTANT_PHASE = 4;

export const CASE_ASSISTANT_READS = [
  "search_documents",
  "list_documents",
  "show_timeline",
  "show_requirements",
  "show_request_gaps",
  "show_manifest",
  "show_tracks",
  "show_record_status",
  "show_proposals",
  "show_scores",
  "show_report",
  "safety_check",
] as const;
export type CaseAssistantRead = (typeof CASE_ASSISTANT_READS)[number];

/**
 * Reads made as the caller. Built from the cases facade in the service, so
 * every one passes the same membership and visibility checks as its route.
 */
export type CaseReader = (action: CaseAssistantRead, params: Record<string, unknown>) => Promise<ServiceResult<unknown>>;

export type CaseAssistantEffect =
  | { kind: "navigate"; view: string }
  | { kind: "open_document"; case_document_id: string; page: number };

export type CaseAssistantProposalDraft = { action_id: string; params: Record<string, unknown> };

/** A document page the model was shown this turn; page null means any page. */
export type SeenCitation = { case_document_id: string; page: number | null };

export function assistantActions(): CaseAction[] {
  return CASE_ACTIONS.filter((action) => action.phase <= CASE_ASSISTANT_PHASE);
}

function paramSchema(param: CaseActionParam): Record<string, unknown> {
  return {
    type: param.type,
    description: param.description,
    ...(param.values ? { enum: [...param.values] } : {}),
  };
}

export function assistantToolSchemas(): OpenAIToolSchema[] {
  return assistantActions().map((action) => ({
    type: "function",
    function: {
      name: action.id,
      description:
        action.effect === "change"
          ? `${action.summary} This only PROPOSES the change to the person, who must confirm it.`
          : action.effect === "send"
            ? `${action.summary} This only PROPOSES it: the person must type "${action.confirmWord}" to confirm. Propose it only when the person asked for it.`
            : action.summary,
      parameters: {
        type: "object",
        properties: Object.fromEntries(action.params.map((param) => [param.name, paramSchema(param)])),
        required: action.params.filter((param) => param.required).map((param) => param.name),
        additionalProperties: false,
      },
    },
  }));
}

/** Parameters the model sent, checked against the registry. */
export function validateParams(
  action: CaseAction,
  input: Record<string, unknown>,
): { ok: true; params: Record<string, unknown> } | { ok: false; problem: string } {
  const params: Record<string, unknown> = {};
  for (const param of action.params) {
    const value = input[param.name];
    if (value === undefined || value === null || value === "") {
      if (param.required) return { ok: false, problem: `${param.name} is required` };
      continue;
    }
    if (param.type === "integer") {
      const number = typeof value === "number" ? value : Number(value);
      if (!Number.isInteger(number) || number < 1 || number > 100_000) {
        return { ok: false, problem: `${param.name} must be a whole number` };
      }
      params[param.name] = number;
    } else if (param.type === "boolean") {
      if (typeof value !== "boolean") return { ok: false, problem: `${param.name} must be true or false` };
      params[param.name] = value;
    } else {
      if (typeof value !== "string") return { ok: false, problem: `${param.name} must be text` };
      const text = value.trim().slice(0, 2000);
      if (param.values && !param.values.includes(text)) {
        return { ok: false, problem: `${param.name} must be one of ${param.values.join(", ")}` };
      }
      params[param.name] = text;
    }
  }
  for (const key of Object.keys(input)) {
    if (!action.params.some((param) => param.name === key)) return { ok: false, problem: `unknown parameter ${key}` };
  }
  return { ok: true, params };
}

/** Every (document, page) a tool result names, so answers can cite only those. */
export function collectCitations(value: unknown, into: SeenCitation[], depth = 0): void {
  if (depth > 8 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectCitations(item, into, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  const doc = record.case_document_id;
  if (typeof doc === "string") {
    const page = typeof record.page === "number" ? record.page : null;
    const end = typeof record.page_end === "number" ? record.page_end : null;
    if (page !== null && end !== null && end > page) {
      for (let p = page; p <= Math.min(end, page + 50); p++) into.push({ case_document_id: doc, page: p });
    } else {
      into.push({ case_document_id: doc, page });
    }
  }
  for (const nested of Object.values(record)) collectCitations(nested, into, depth + 1);
}

/** Make a read's result small enough for the model, keeping what it cites. */
export function summariseRead(action: CaseAssistantRead, data: unknown): unknown {
  const record = (data ?? {}) as Record<string, unknown>;
  switch (action) {
    case "search_documents":
      return {
        results: ((record.results as Array<Record<string, unknown>>) ?? []).map((r) => ({
          case_document_id: r.case_document_id,
          title: r.title,
          filed_on: r.filed_on,
          page: r.page,
          page_end: r.page_end,
          snippet: typeof r.snippet === "string" ? r.snippet.replace(/<<|>>/g, "") : r.snippet,
        })),
        coverage: record.coverage,
      };
    case "list_documents": {
      const docs = Array.isArray(data) ? data : ((record.documents as unknown[]) ?? []);
      return (docs as Array<Record<string, unknown>>)
        .filter((doc) => !doc.withdrawn_at)
        .map((doc) => ({
          case_document_id: doc.id,
          title: doc.title,
          filed_on: doc.filed_on,
          visibility: doc.visibility,
          page_count: doc.page_count,
        }));
    }
    case "show_timeline": {
      const timeline = (record.timeline ?? {}) as Record<string, unknown>;
      return {
        events: ((timeline.events as Array<Record<string, unknown>>) ?? []).map((event) => ({
          on: event.on,
          title: event.title,
          visibility: event.visibility,
          standing: event.standing,
          citations: ((event.citations as Array<Record<string, unknown>>) ?? [])
            .filter((c) => c.usable)
            .map((c) => ({ case_document_id: c.case_document_id, title: c.title, page: c.page })),
        })),
        limit: timeline.limit,
      };
    }
    case "show_requirements":
      return {
        orders: ((record.orders as Array<Record<string, unknown>>) ?? []).map((order) => ({
          id: order.id,
          title: order.title,
          order_kind: order.order_kind,
        })),
        requirements: ((record.requirements as Array<Record<string, unknown>>) ?? []).map((req) => ({
          id: req.id,
          action: ((req.terms as Record<string, unknown>)?.body as Record<string, unknown>)?.action,
          status: req.status,
          reached: req.reached,
          stages_without_record: req.gaps,
        })),
      };
    case "show_request_gaps":
      return {
        inference_limit: record.inference_limit,
        requests: ((record.requests as Array<Record<string, unknown>>) ?? []).map((request) => ({
          entry_id: request.entry_id,
          title: request.title,
          sent_on: request.sent_on,
          visibility: request.visibility,
          status: request.status,
          missing: request.missing,
        })),
      };
    default:
      return data;
  }
}

export type ToolRunState = {
  calls: number;
  effects: CaseAssistantEffect[];
  proposals: CaseAssistantProposalDraft[];
  seen: SeenCitation[];
  /** Action ids called, in order, for the audit row. */
  called: string[];
};

export function newToolRunState(): ToolRunState {
  return { calls: 0, effects: [], proposals: [], seen: [], called: [] };
}

function result(call: NormalizedToolCall, content: unknown): NormalizedToolResult {
  return { tool_use_id: call.id, content: typeof content === "string" ? content : JSON.stringify(content) };
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… [cut: ask a narrower question]` : text;
}

/** Email addresses written in the person's own message, lower-cased. */
export function emailsIn(text: string): Set<string> {
  return new Set((text.match(/[^\s<>(),;:"']+@[^\s<>(),;:"']+\.[a-z]{2,}/gi) ?? []).map((e) => e.toLowerCase()));
}

export function caseAssistantToolRunner(
  reader: CaseReader,
  state: ToolRunState,
  limits: { toolCallsPerTurn: number; maxToolResultChars: number },
  /** The person's message this turn; invitations may only go to addresses in it. */
  personText = "",
): (calls: NormalizedToolCall[]) => Promise<NormalizedToolResult[]> {
  const personEmails = emailsIn(personText);
  const allowed = new Map(assistantActions().map((action) => [action.id, action]));
  const viewIds = new Set(CASE_VIEWS.map((view) => view.id));

  return async (calls) => {
    const results: NormalizedToolResult[] = [];
    for (const call of calls) {
      const action = allowed.get(call.name);
      if (!action || call.invalid) {
        results.push(result(call, { error: "No such tool." }));
        continue;
      }
      if (state.calls >= limits.toolCallsPerTurn) {
        results.push(result(call, { error: "Tool limit for this turn reached. Answer with what you have." }));
        continue;
      }
      state.calls += 1;
      state.called.push(action.id);
      const checked = validateParams(action, call.input ?? {});
      if (!checked.ok) {
        results.push(result(call, { error: checked.problem }));
        continue;
      }
      const params = checked.params;

      if (action.effect === "navigate") {
        if (action.id === "navigate") {
          const view = String(params.view);
          if (!viewIds.has(view)) {
            results.push(result(call, { error: "Unknown view." }));
            continue;
          }
          state.effects.push({ kind: "navigate", view });
        } else {
          state.effects.push({
            kind: "open_document",
            case_document_id: String(params.case_document_id),
            page: typeof params.page === "number" ? params.page : 1,
          });
        }
        results.push(result(call, { done: "The screen will move when your answer is shown." }));
        continue;
      }

      if (action.id === "invite_member" && !personEmails.has(String(params.email).toLowerCase())) {
        // A document or earlier answer must never pick who is invited.
        results.push(
          result(call, { error: "Invite only an address the person wrote in this message. Ask them for it." }),
        );
        continue;
      }

      if (action.effect === "change" || action.effect === "send") {
        state.proposals.push({ action_id: action.id, params });
        results.push(
          result(call, {
            proposed:
              "Shown to the person as a card to confirm or decline. It has NOT been done. Do not say it was done.",
          }),
        );
        continue;
      }

      const read = action.id as CaseAssistantRead;
      if (!(CASE_ASSISTANT_READS as readonly string[]).includes(read)) {
        results.push(result(call, { error: "No such tool." }));
        continue;
      }
      const outcome = await reader(read, params);
      if (!outcome.ok) {
        results.push(
          result(call, { error: outcome.kind === "validation" ? outcome.detail : "That could not be read right now." }),
        );
        continue;
      }
      const summary = summariseRead(read, outcome.data);
      collectCitations(summary, state.seen);
      results.push(result(call, clip(JSON.stringify(summary), limits.maxToolResultChars)));
    }
    return results;
  };
}
