// The model behind the case assistant, as an interface so the turn logic can
// be built and tested without a provider key (docs/nora-case-assistant.md,
// "Models and cost"). The real implementation runs a NORA managed model
// through the shared tool loop in lib/llm; tests use a scripted fake.

import {
  streamChatWithTools,
  type LlmMessage,
  type NormalizedToolCall,
  type NormalizedToolResult,
  type OpenAIToolSchema,
  type TokenUsage,
} from "../../lib/llm";
import { managedModelAvailable } from "../../lib/llm/managed";

export type CaseAssistantModelRun = {
  system: string;
  messages: LlmMessage[];
  tools: OpenAIToolSchema[];
  runTools: (calls: NormalizedToolCall[]) => Promise<NormalizedToolResult[]>;
  /** Model steps, each of which may call tools. */
  maxSteps: number;
  conversationId: string;
  abortSignal?: AbortSignal;
};

export type CaseAssistantModelResult = { text: string; usage: TokenUsage };

export interface CaseAssistantModel {
  /** The managed model id recorded on the turn, never a vendor id. */
  readonly id: string;
  /** False while the deployment has no credentials for any of its members. */
  available(): boolean;
  run(input: CaseAssistantModelRun): Promise<CaseAssistantModelResult>;
}

/** NORA Quick unless NORA_ASSISTANT_MODEL names another managed model. */
export function defaultCaseAssistantModelId(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.NORA_ASSISTANT_MODEL?.trim();
  return configured && /^nora-[a-z0-9-]{1,40}$/.test(configured) ? configured : "nora-quick";
}

/**
 * The model sees what the asker can see of the case, private documents
 * included, so it is opt-in per deployment, like NORA_ENRICHMENT_MODEL.
 */
export function caseAssistantModelEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NORA_CASE_ASSISTANT_MODEL?.trim().toLowerCase() === "on";
}

export function managedCaseAssistantModel(id = defaultCaseAssistantModelId()): CaseAssistantModel {
  return {
    id,
    available: () => caseAssistantModelEnabled() && managedModelAvailable(id),
    async run(input) {
      const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
      const result = await streamChatWithTools({
        model: id,
        systemPrompt: input.system,
        messages: input.messages,
        tools: input.tools,
        runTools: input.runTools,
        maxIterations: input.maxSteps,
        finishWithoutToolsOnLastStep: true,
        conversationId: input.conversationId,
        abortSignal: input.abortSignal,
        callbacks: {
          onUsage: (step) => {
            usage.inputTokens += step.inputTokens;
            usage.outputTokens += step.outputTokens;
          },
        },
      });
      return { text: result.fullText, usage };
    },
  };
}
