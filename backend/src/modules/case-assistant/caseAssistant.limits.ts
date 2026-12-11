// Turn and spend limits for the case assistant. Defaults are the ones Pat
// chose for the alpha (docs/nora-case-assistant.md, decision 2); each can be
// changed in the backend environment without a code change.

import type { TokenUsage } from "../../lib/llm";

export type CaseAssistantLimits = {
  /** Model turns one person may take a day, across all cases. */
  turnsPerDay: number;
  /** Tool calls the model may make in one turn. */
  toolCallsPerTurn: number;
  /** Model steps in one turn. */
  stepsPerTurn: number;
  /** Spend for the whole deployment in a UTC day. */
  dailyUsd: number;
  /** Earlier messages sent back to the model with a new turn. */
  historyMessages: number;
  /** Longest message a person may send. */
  maxInputChars: number;
  /** Characters of one tool result handed to the model. */
  maxToolResultChars: number;
  usdPerMillionInput: number;
  usdPerMillionOutput: number;
};

function positive(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function caseAssistantLimits(env: NodeJS.ProcessEnv = process.env): CaseAssistantLimits {
  return {
    turnsPerDay: Math.floor(positive(env.NORA_ASSISTANT_TURNS_PER_DAY, 40)),
    toolCallsPerTurn: Math.floor(positive(env.NORA_ASSISTANT_TOOL_CALLS_PER_TURN, 6)),
    stepsPerTurn: 4,
    dailyUsd: positive(env.NORA_ASSISTANT_DAILY_USD, 5),
    historyMessages: 10,
    maxInputChars: 2000,
    maxToolResultChars: 12_000,
    // NORA Quick's first member (Claude Haiku 4.5) list prices.
    usdPerMillionInput: positive(env.NORA_ASSISTANT_USD_PER_MTOK_IN, 1),
    usdPerMillionOutput: positive(env.NORA_ASSISTANT_USD_PER_MTOK_OUT, 5),
  };
}

export function turnCostUsd(usage: TokenUsage, limits: CaseAssistantLimits): number {
  const cost =
    (usage.inputTokens * limits.usdPerMillionInput + usage.outputTokens * limits.usdPerMillionOutput) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/** Midnight UTC of the day `now` falls in, as an ISO string. */
export function startOfUtcDay(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}
