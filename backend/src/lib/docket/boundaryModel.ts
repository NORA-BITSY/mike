// The splitter's model step: a Claude model, through the Anthropic API or
// Amazon Bedrock, decides page pairs the rules leave open.
//
// Off unless DOCKET_SPLIT_MODEL names a model. It sends the end of one page
// and the start of the next to that provider, so turning it on is a decision
// about where case pages may go (Pat chose Bedrock on 2026-12-10).
//
//   DOCKET_SPLIT_MODEL=claude-haiku-5-5                       Anthropic API (ANTHROPIC_API_KEY)
//   DOCKET_SPLIT_MODEL=bedrock/us.anthropic.claude-haiku-...  Bedrock (AWS_BEARER_TOKEN_BEDROCK,
//                                                             BEDROCK_AWS_REGION or AWS_REGION)
//
// Provider creation stays in src/lib/llm (completeText); this file only
// frames the question and reads the answer.

import { completeText } from "../llm";
import type { BoundaryAnswer, BoundaryModel, BoundaryQuestion } from "./splitter";

const PROMPT = `You are splitting a stack of court and case-file pages into separate documents.
Below are the end of one page (A) and the start of the next page (B).
Does page B start a NEW document, or does it continue the document on page A?
Exhibits, attachments and cover letters that were filed or sent as a separate item count as new documents.
Answer with JSON only: {"new_document": true|false, "confidence": 0.0-1.0}`;

/** Only Claude models, direct or on Bedrock: the providers this was approved for. */
export function isAllowedBoundaryModel(model: string): boolean {
  return /^claude-[a-z0-9.-]+$/.test(model) || /^bedrock\/[A-Za-z0-9.:_-]*anthropic\.claude[A-Za-z0-9.:_-]*$/.test(model);
}

/** Read the model's reply. Anything that is not the JSON asked for is no answer. */
export function parseBoundaryAnswer(text: string): BoundaryAnswer | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  try {
    const d = JSON.parse(m[0]) as { new_document?: unknown; confidence?: unknown };
    if (typeof d.new_document !== "boolean") return null;
    const c = typeof d.confidence === "number" && Number.isFinite(d.confidence) ? d.confidence : 0;
    return { newDocument: d.new_document, confidence: Math.min(1, Math.max(0, c)) };
  } catch {
    return null;
  }
}

export type Complete = (params: { model: string; systemPrompt: string; user: string; maxTokens: number }) => Promise<string>;

export function claudeBoundaryModel(model: string, complete: Complete = completeText): BoundaryModel {
  if (!isAllowedBoundaryModel(model)) {
    throw new Error("DOCKET_SPLIT_MODEL must be a Claude model id, direct (claude-...) or on Bedrock (bedrock/...anthropic.claude...)");
  }
  return {
    id: model,
    async decide(question: BoundaryQuestion): Promise<BoundaryAnswer | null> {
      try {
        const text = await complete({
          model,
          systemPrompt: PROMPT,
          user: `PAGE A (end):\n<<<${question.before}>>>\n\nPAGE B (start):\n<<<${question.after}>>>`,
          maxTokens: 60,
        });
        return parseBoundaryAnswer(text);
      } catch (error) {
        // One failed call leaves that pair to the default (continue). Only
        // the kind is logged: the message may quote page text.
        console.error("[docket-split] boundary model call failed", {
          kind: error instanceof Error ? error.name : "unknown",
        });
        return null;
      }
    },
  };
}

/** The configured model, or null when the model step is off. */
export function boundaryModelFromEnv(env: NodeJS.ProcessEnv = process.env): BoundaryModel | null {
  const model = env.DOCKET_SPLIT_MODEL?.trim();
  if (!model || model === "off") return null;
  return claudeBoundaryModel(model);
}
