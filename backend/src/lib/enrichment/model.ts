// Second pass of case enrichment: a model reads passages and proposes
// findings, each with a quote. Off unless NORA_ENRICHMENT_MODEL=on, and
// then it runs only on the NORA Quick managed model (PR 14's managed layer)
// with server-held provider keys. Every proposal goes through the same
// quote check as the rules (verify.ts); a quote the passage does not hold
// is dropped and counted, never stored. Turning it on sends case text,
// private documents included, to the model provider; Pat allowed that only
// once the server has a no-training provider key (docs/nora-case-enrichment.md).

import { completeText } from "../llm";
import { getManagedModel, managedModelsEnabled, runnableMembers } from "../llm/managed";
import { locateQuote } from "./verify";
import { isEnrichmentKind, type EnrichmentCandidate, type SourcePassage } from "./types";

export const ENRICHMENT_MANAGED_MODEL = "nora-quick";
/** Passages per model call, and at most this many passages per document. */
export const MODEL_BATCH = 6;
export const MODEL_MAX_PASSAGES = 60;

const PROMPT = `You extract facts from court and case-file pages for a self-represented parent.
You get numbered passages. For each passage, list findings of these kinds:
person (a named person, with their role if stated), court, date (ISO yyyy-mm-dd), case_number,
citation (case law), statute, key_fact (one short sentence: an order, finding, condition, deadline or event).
Every finding MUST carry "quote": words copied EXACTLY from that passage (no paraphrase, no ellipsis,
at most 40 words) that show the finding. If you cannot quote it, leave it out.
Answer with JSON only: {"findings":[{"passage":1,"kind":"key_fact","value":"...","quote":"..."}]}`;

export type Complete = (params: { model: string; systemPrompt: string; user: string; maxTokens: number }) => Promise<string>;

export type ModelFinding = { passage: number; kind: string; value: string; quote: string };

/** Read the model's reply. Anything not in the asked-for shape is dropped. */
export function parseFindings(text: string): ModelFinding[] {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return [];
  try {
    const d = JSON.parse(m[0]) as { findings?: unknown };
    if (!Array.isArray(d.findings)) return [];
    return d.findings.flatMap((f): ModelFinding[] => {
      const x = f as Record<string, unknown>;
      if (typeof x.passage !== "number" || typeof x.kind !== "string") return [];
      if (typeof x.value !== "string" || typeof x.quote !== "string") return [];
      return [{ passage: x.passage, kind: x.kind, value: x.value, quote: x.quote }];
    });
  } catch {
    return [];
  }
}

/** The concrete models the pass may run on, or [] when it is off. */
export function enrichmentModelChain(env: NodeJS.ProcessEnv = process.env): string[] {
  if ((env.NORA_ENRICHMENT_MODEL ?? "off").trim().toLowerCase() !== "on") return [];
  if (!managedModelsEnabled(env)) return [];
  const model = getManagedModel(ENRICHMENT_MANAGED_MODEL);
  return model ? runnableMembers(model) : [];
}

export type ModelPassResult = {
  /** Per passage, the findings whose quote was located in it. */
  found: Array<{ passage: SourcePassage; candidates: EnrichmentCandidate[] }>;
  /** Findings dropped: unknown kind, wrong passage, or a quote not in the text. */
  rejected: number;
  /** The concrete model that answered, or null when none did. */
  model: string | null;
  calls: number;
  failedCalls: number;
};

/**
 * Ask the model about the passages, a batch at a time. A failed call moves
 * to the next model in the chain for that batch; a batch no model answers
 * is skipped. Quotes are located in the passage the model named, and only
 * there.
 */
export async function modelCandidates(
  passages: SourcePassage[],
  chain: string[],
  complete: Complete = completeText,
): Promise<ModelPassResult> {
  const result: ModelPassResult = { found: [], rejected: 0, model: null, calls: 0, failedCalls: 0 };
  const todo = passages.slice(0, MODEL_MAX_PASSAGES);
  for (let i = 0; i < todo.length; i += MODEL_BATCH) {
    const batch = todo.slice(i, i + MODEL_BATCH);
    const user = batch.map((p, j) => `PASSAGE ${j + 1} (page ${p.page}):\n<<<${p.body}>>>`).join("\n\n");
    let text: string | null = null;
    for (const model of chain) {
      result.calls++;
      try {
        text = await complete({ model, systemPrompt: PROMPT, user, maxTokens: 1500 });
        result.model = model;
        break;
      } catch (error) {
        result.failedCalls++;
        // Only the kind: a provider message may quote the passage.
        console.error("[case-enrichment] model call failed", {
          kind: error instanceof Error ? error.name : "unknown",
        });
      }
    }
    if (text === null) continue;
    const perPassage = new Map<number, EnrichmentCandidate[]>();
    for (const f of parseFindings(text)) {
      const passage = batch[f.passage - 1];
      const located = passage && isEnrichmentKind(f.kind) && f.kind !== "document_type"
        ? locateQuote(f.quote, passage.body)
        : null;
      if (!passage || !located || !f.value.trim()) {
        result.rejected++;
        continue;
      }
      const list = perPassage.get(f.passage - 1) ?? [];
      list.push({
        kind: f.kind as EnrichmentCandidate["kind"],
        value: f.value.trim().slice(0, 500),
        quote: located.quote,
        quoteStart: located.quoteStart,
        method: "model:findings-v1",
      });
      perPassage.set(f.passage - 1, list);
    }
    for (const [j, candidates] of perPassage) result.found.push({ passage: batch[j], candidates });
  }
  return result;
}
