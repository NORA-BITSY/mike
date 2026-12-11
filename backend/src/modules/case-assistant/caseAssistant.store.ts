// Storage for case assistant conversations (migration
// 20261211_11_nora_case_assistant.sql). Every query names both the case and
// the caller, so a conversation is only ever read or changed by the person
// who had it (decision 1). The tables are service-role only.

import type { Db } from "../../lib/supabase";
import type { AnswerBlock } from "./caseAssistant.answer";
import type { CaseAssistantEffect } from "./caseAssistant.tools";

export type StoredPersonBody = { text: string };
export type StoredAssistantBody = { blocks: AnswerBlock[]; effects: CaseAssistantEffect[] };

export type StoredMessage = {
  id: string;
  role: "person" | "assistant";
  body: StoredPersonBody | StoredAssistantBody;
  model: string | null;
  created_at: string;
};

export type StoredProposal = {
  id: string;
  message_id: string;
  action_id: string;
  params: Record<string, unknown>;
  status: "proposed" | "confirmed" | "declined";
};

type Thread = { caseId: string; userId: string };

export async function insertMessage(
  db: Db,
  thread: Thread,
  message: {
    role: "person" | "assistant";
    body: StoredPersonBody | StoredAssistantBody;
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
  },
): Promise<{ ok: true; id: string; created_at: string } | { ok: false; error: unknown }> {
  const { data, error } = await db
    .from("nora_case_assistant_messages")
    .insert({
      case_id: thread.caseId,
      user_id: thread.userId,
      role: message.role,
      body: message.body,
      model: message.model ?? null,
      input_tokens: message.inputTokens ?? 0,
      output_tokens: message.outputTokens ?? 0,
      cost_usd: message.costUsd ?? 0,
    })
    .select("id, created_at")
    .single();
  if (error || !data) return { ok: false, error };
  return { ok: true, id: (data as { id: string }).id, created_at: (data as { created_at: string }).created_at };
}

export async function insertProposals(
  db: Db,
  thread: Thread,
  messageId: string,
  proposals: Array<{ action_id: string; params: Record<string, unknown> }>,
): Promise<{ ok: true; rows: StoredProposal[] } | { ok: false; error: unknown }> {
  if (proposals.length === 0) return { ok: true, rows: [] };
  const { data, error } = await db
    .from("nora_case_assistant_proposals")
    .insert(
      proposals.map((proposal) => ({
        message_id: messageId,
        case_id: thread.caseId,
        user_id: thread.userId,
        action_id: proposal.action_id,
        params: proposal.params,
      })),
    )
    .select("id, message_id, action_id, params, status");
  if (error) return { ok: false, error };
  return { ok: true, rows: (data ?? []) as StoredProposal[] };
}

/** The newest `limit` messages, oldest first, with their proposals. */
export async function listThread(
  db: Db,
  thread: Thread,
  limit: number,
): Promise<{ ok: true; messages: StoredMessage[]; proposals: StoredProposal[] } | { ok: false; error: unknown }> {
  const messages = await db
    .from("nora_case_assistant_messages")
    .select("id, role, body, model, created_at")
    .eq("case_id", thread.caseId)
    .eq("user_id", thread.userId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (messages.error) return { ok: false, error: messages.error };
  const rows = ((messages.data ?? []) as StoredMessage[]).reverse();
  if (rows.length === 0) return { ok: true, messages: [], proposals: [] };
  const proposals = await db
    .from("nora_case_assistant_proposals")
    .select("id, message_id, action_id, params, status")
    .eq("case_id", thread.caseId)
    .eq("user_id", thread.userId)
    .in(
      "message_id",
      rows.map((row) => row.id),
    );
  if (proposals.error) return { ok: false, error: proposals.error };
  return { ok: true, messages: rows, proposals: (proposals.data ?? []) as StoredProposal[] };
}

export async function clearThread(db: Db, thread: Thread): Promise<{ ok: true } | { ok: false; error: unknown }> {
  const { error } = await db
    .from("nora_case_assistant_messages")
    .delete()
    .eq("case_id", thread.caseId)
    .eq("user_id", thread.userId);
  return error ? { ok: false, error } : { ok: true };
}

/** Person messages this user sent since `since`, on any case. */
export async function countTurnsSince(
  db: Db,
  userId: string,
  since: string,
): Promise<{ ok: true; count: number } | { ok: false; error: unknown }> {
  const { count, error } = await db
    .from("nora_case_assistant_messages")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("role", "person")
    .gte("created_at", since);
  if (error) return { ok: false, error };
  return { ok: true, count: count ?? 0 };
}

/** What the whole deployment spent on the assistant since `since`. */
export async function spendSince(db: Db, since: string): Promise<{ ok: true; usd: number } | { ok: false; error: unknown }> {
  const { data, error } = await db
    .from("nora_case_assistant_messages")
    .select("cost_usd")
    .eq("role", "assistant")
    .gt("cost_usd", 0)
    .gte("created_at", since);
  if (error) return { ok: false, error };
  const usd = ((data ?? []) as Array<{ cost_usd: number | string }>).reduce(
    (sum, row) => sum + Number(row.cost_usd || 0),
    0,
  );
  return { ok: true, usd };
}

/** One of the person's own proposals still waiting for a decision. */
export async function pendingProposal(
  db: Db,
  thread: Thread,
  proposalId: string,
): Promise<{ ok: true; row: StoredProposal | null } | { ok: false; error: unknown }> {
  const { data, error } = await db
    .from("nora_case_assistant_proposals")
    .select("id, message_id, action_id, params, status")
    .eq("id", proposalId)
    .eq("case_id", thread.caseId)
    .eq("user_id", thread.userId)
    .eq("status", "proposed")
    .maybeSingle();
  if (error) return { ok: false, error };
  return { ok: true, row: (data as StoredProposal | null) ?? null };
}

/** Record the person's decision on a proposal still waiting for one. */
export async function decideProposal(
  db: Db,
  thread: Thread,
  proposalId: string,
  decision: "confirmed" | "declined",
): Promise<{ ok: true; row: StoredProposal | null } | { ok: false; error: unknown }> {
  const { data, error } = await db
    .from("nora_case_assistant_proposals")
    .update({ status: decision, decided_at: new Date().toISOString() })
    .eq("id", proposalId)
    .eq("case_id", thread.caseId)
    .eq("user_id", thread.userId)
    .eq("status", "proposed")
    .select("id, message_id, action_id, params, status");
  if (error) return { ok: false, error };
  return { ok: true, row: ((data ?? []) as StoredProposal[])[0] ?? null };
}
