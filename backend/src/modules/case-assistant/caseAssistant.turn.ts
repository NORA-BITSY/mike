// One case assistant turn: check the seat and the limits, run the model over
// the registry tools as the caller, check the answer's citations and
// wording, store it and audit it. With no model available, or a limit
// reached, the rail keeps working in command mode (phase 1) and nothing is
// stored. docs/nora-case-assistant.md.

import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import type { LlmMessage } from "../../lib/llm";
import { auditCaseAction, requireMembership, type CaseMembership } from "../cases/cases.service";
import { CASE_ACTIONS } from "./caseActions.generated";
import { caseAssistantSystemPrompt, readAnswer, type AnswerBlock } from "./caseAssistant.answer";
import { startOfUtcDay, turnCostUsd, type CaseAssistantLimits } from "./caseAssistant.limits";
import type { CaseAssistantModel } from "./caseAssistant.model";
import {
  clearThread,
  countTurnsSince,
  decideProposal,
  insertMessage,
  pendingProposal,
  insertProposals,
  listThread,
  spendSince,
  type StoredAssistantBody,
  type StoredMessage,
  type StoredPersonBody,
  type StoredProposal,
} from "./caseAssistant.store";
import {
  assistantToolSchemas,
  caseAssistantToolRunner,
  newToolRunState,
  type CaseAssistantEffect,
  type CaseReader,
} from "./caseAssistant.tools";

/** Why the rail is in command mode. */
export type CommandModeReason = "no_model" | "daily_limit" | "spend_cap" | "model_failed";

export type AssistantMessageView = {
  id: string;
  role: "person" | "assistant";
  created_at: string;
  text?: string;
  blocks?: AnswerBlock[];
  effects?: CaseAssistantEffect[];
  proposals?: Array<Pick<StoredProposal, "id" | "action_id" | "params" | "status">>;
};

export type AssistantStateView = {
  mode: "model" | "commands";
  reason?: CommandModeReason;
  model: string | null;
  turns_left: number;
  messages: AssistantMessageView[];
};

export type TurnView =
  | { mode: "commands"; reason: CommandModeReason }
  | { mode: "model"; model: string; person: AssistantMessageView; assistant: AssistantMessageView; turns_left: number };

export type CaseAssistantDeps = {
  model: CaseAssistantModel;
  reader: (seat: CaseMembership) => CaseReader;
  limits: CaseAssistantLimits;
  now?: () => Date;
};

const THREAD_SHOWN = 50;

function view(message: StoredMessage, proposals: StoredProposal[]): AssistantMessageView {
  if (message.role === "person") {
    return { id: message.id, role: "person", created_at: message.created_at, text: (message.body as StoredPersonBody).text };
  }
  const body = message.body as StoredAssistantBody;
  return {
    id: message.id,
    role: "assistant",
    created_at: message.created_at,
    blocks: body.blocks ?? [],
    effects: body.effects ?? [],
    proposals: proposals
      .filter((proposal) => proposal.message_id === message.id)
      .map(({ id, action_id, params, status }) => ({ id, action_id, params, status })),
  };
}

/** Earlier turns, as plain text, for the model's context. */
function history(messages: StoredMessage[], keep: number): LlmMessage[] {
  return messages.slice(-keep).map((message) =>
    message.role === "person"
      ? { role: "user" as const, content: (message.body as StoredPersonBody).text }
      : {
          role: "assistant" as const,
          content: JSON.stringify({ blocks: (message.body as StoredAssistantBody).blocks ?? [] }),
        },
  );
}

async function modeFor(
  db: Db,
  userId: string,
  deps: CaseAssistantDeps,
): Promise<ServiceResult<{ reason?: CommandModeReason; turnsLeft: number }>> {
  const since = startOfUtcDay((deps.now ?? (() => new Date()))());
  const turns = await countTurnsSince(db, userId, since);
  if (!turns.ok) return internalFailure(turns.error);
  const turnsLeft = Math.max(0, deps.limits.turnsPerDay - turns.count);
  if (!deps.model.available()) return ok({ reason: "no_model", turnsLeft });
  if (turnsLeft === 0) return ok({ reason: "daily_limit", turnsLeft });
  const spend = await spendSince(db, since);
  if (!spend.ok) return internalFailure(spend.error);
  if (spend.usd >= deps.limits.dailyUsd) return ok({ reason: "spend_cap", turnsLeft });
  return ok({ turnsLeft });
}

export async function getAssistantState(
  db: Db,
  input: { userId: string; caseId: string },
  deps: CaseAssistantDeps,
): Promise<ServiceResult<AssistantStateView>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const mode = await modeFor(db, input.userId, deps);
  if (!mode.ok) return mode;
  const thread = await listThread(db, input, THREAD_SHOWN);
  if (!thread.ok) return internalFailure(thread.error);
  return ok({
    mode: mode.data.reason ? "commands" : "model",
    ...(mode.data.reason ? { reason: mode.data.reason } : {}),
    model: mode.data.reason ? null : deps.model.id,
    turns_left: mode.data.turnsLeft,
    messages: thread.messages.map((message) => view(message, thread.proposals)),
  });
}

export async function runAssistantTurn(
  db: Db,
  input: { userId: string; userEmail?: string | null; caseId: string; text: unknown },
  deps: CaseAssistantDeps,
): Promise<ServiceResult<TurnView>> {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) return failure("validation", "Write a message first.");
  if (text.length > deps.limits.maxInputChars) {
    return failure("validation", `Keep a message under ${deps.limits.maxInputChars} characters.`);
  }
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const mode = await modeFor(db, input.userId, deps);
  if (!mode.ok) return mode;
  if (mode.data.reason) return ok({ mode: "commands", reason: mode.data.reason });

  const thread = { caseId: input.caseId, userId: input.userId };
  const earlier = await listThread(db, thread, deps.limits.historyMessages);
  if (!earlier.ok) return internalFailure(earlier.error);

  const state = newToolRunState();
  let answer: { text: string; usage: { inputTokens: number; outputTokens: number } };
  try {
    answer = await deps.model.run({
      system: caseAssistantSystemPrompt({
        caseTitle: seat.data.title,
        sideLabel: seat.data.side_label,
        role: seat.data.role,
      }),
      messages: [...history(earlier.messages, deps.limits.historyMessages), { role: "user", content: text }],
      tools: assistantToolSchemas(),
      runTools: caseAssistantToolRunner(deps.reader(seat.data), state, deps.limits, text),
      maxSteps: deps.limits.stepsPerTurn,
      conversationId: `${input.caseId}:${input.userId}`,
    });
  } catch {
    // The provider refused or every member of the chain failed. The rail
    // answers this message in command mode; nothing is stored or charged.
    return ok({ mode: "commands", reason: "model_failed" });
  }

  // An uncited note is only a remark about a screen move or a proposal.
  const { blocks } = readAnswer(answer.text, state.seen, {
    notesAllowed: state.effects.length > 0 || state.proposals.length > 0,
  });
  const cost = turnCostUsd(answer.usage, deps.limits);

  const person = await insertMessage(db, thread, { role: "person", body: { text } });
  if (!person.ok) return internalFailure(person.error);
  const assistantBody: StoredAssistantBody = { blocks, effects: state.effects };
  const assistant = await insertMessage(db, thread, {
    role: "assistant",
    body: assistantBody,
    model: deps.model.id,
    inputTokens: answer.usage.inputTokens,
    outputTokens: answer.usage.outputTokens,
    costUsd: cost,
  });
  if (!assistant.ok) return internalFailure(assistant.error);
  const proposals = await insertProposals(db, thread, assistant.id, state.proposals);
  if (!proposals.ok) return internalFailure(proposals.error);

  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.assistant.turn",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      kind: deps.model.id,
      counts: {
        input_tokens: answer.usage.inputTokens,
        output_tokens: answer.usage.outputTokens,
        tool_calls: state.calls,
        proposals: proposals.rows.length,
        unsupported_blocks: blocks.filter((block) => block.unsupported).length,
      },
    },
  });
  for (const proposal of proposals.rows) {
    await auditCaseAction(db, {
      userId: input.userId,
      userEmail: input.userEmail,
      action: "case.assistant.action_proposed",
      title: seat.data.title,
      // The action id only: parameters can hold the person's own words.
      detail: { case_id: input.caseId, side_id: seat.data.side_id, kind: proposal.action_id },
    });
  }

  return ok({
    mode: "model",
    model: deps.model.id,
    turns_left: Math.max(0, mode.data.turnsLeft - 1),
    person: { id: person.id, role: "person", created_at: person.created_at, text },
    assistant: {
      id: assistant.id,
      role: "assistant",
      created_at: assistant.created_at,
      blocks,
      effects: state.effects,
      proposals: proposals.rows.map(({ id, action_id, params, status }) => ({ id, action_id, params, status })),
    },
  });
}

/**
 * The person confirmed or declined a proposal. Confirming only records the
 * decision: the rail then makes the change through the ordinary case route,
 * which checks and audits it as if the person had used the form. A send
 * (sharing, signing, exporting, inviting) is confirmed only with the
 * action's confirm word, typed by the person.
 */
export async function decideAssistantProposal(
  db: Db,
  input: {
    userId: string;
    userEmail?: string | null;
    caseId: string;
    proposalId: string;
    decision: unknown;
    typed?: unknown;
  },
): Promise<ServiceResult<{ id: string; status: "confirmed" | "declined" }>> {
  if (input.decision !== "confirmed" && input.decision !== "declined") {
    return failure("validation", "decision must be confirmed or declined");
  }
  if (!isUuid(input.proposalId)) return failure("not_found", "Proposal not found");
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (input.decision === "confirmed") {
    const pending = await pendingProposal(db, input, input.proposalId);
    if (!pending.ok) return internalFailure(pending.error);
    if (!pending.row) return failure("conflict", "That proposal was already answered or no longer exists.");
    const action = CASE_ACTIONS.find((candidate) => candidate.id === pending.row!.action_id);
    if (action?.effect === "send") {
      const typed = typeof input.typed === "string" ? input.typed.trim().toLowerCase() : "";
      if (!action.confirmWord || typed !== action.confirmWord) {
        return failure("validation", `Type "${action.confirmWord ?? "confirm"}" to confirm this.`);
      }
    }
  }
  const decided = await decideProposal(db, input, input.proposalId, input.decision);
  if (!decided.ok) return internalFailure(decided.error);
  if (!decided.row) return failure("conflict", "That proposal was already answered or no longer exists.");
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: input.decision === "confirmed" ? "case.assistant.action_confirmed" : "case.assistant.action_declined",
    title: seat.data.title,
    detail: { case_id: input.caseId, side_id: seat.data.side_id, kind: decided.row.action_id },
  });
  return ok({ id: decided.row.id, status: input.decision });
}

export async function clearAssistantThread(
  db: Db,
  input: { userId: string; userEmail?: string | null; caseId: string },
): Promise<ServiceResult<{ cleared: true }>> {
  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  const cleared = await clearThread(db, input);
  if (!cleared.ok) return internalFailure(cleared.error);
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.assistant.cleared",
    title: seat.data.title,
    detail: { case_id: input.caseId, side_id: seat.data.side_id },
  });
  return ok({ cleared: true });
}
