// Records requests: what a side asked for against what came back
// (docs/nora-request-gaps.md).
//
// A request entry (phase 3) may list `expected` items, one category each. A
// `request_receipt` entry says what arrived for one request, on which day,
// item by item, and whether the responder said that was everything. The gap
// report compares the two for the reader's own side's requests and is
// computed on every read: nothing about it is stored.
//
// The report describes the record and never more. A category that is not in
// what came back means only that; every report carries INFERENCE_LIMIT, and
// it ranks nothing and suggests no next step.

import type { Db } from "../../lib/supabase";
import { failure, ok, type ServiceResult } from "../../lib/serviceResult";
import { isUuid } from "../../lib/uuid";
import { auditCaseAction } from "./cases.audit";
import { stancesOn, type DerivationContext } from "./cases.board";
import { addStatement } from "./cases.manifest";
import {
  loadCaseRecord,
  optionalText,
  visibilityOf,
  type Check,
  type EntryRow,
  type Visibility,
} from "./cases.requirements";
import { DATE_RE, isOneOf, isRecord, requireMembership } from "./cases.shared";
import {
  INFERENCE_LIMIT,
  MAX_DESCRIPTION,
  MAX_RECEIVED,
  categoryKey,
  categoryOf,
  expectedItemsOf,
  type ExpectedItem,
  type ReceivedItem,
} from "./cases.requestItems";

export { INFERENCE_LIMIT, categoryKey, expectedItemsOf, type ExpectedItem, type ReceivedItem };

export const RECEIPT_COMPLETENESS = ["said_complete", "said_partial", "not_said"] as const;
export type ReceiptCompleteness = (typeof RECEIPT_COMPLETENESS)[number];

export type ReceiptInput = {
  visibility: Visibility;
  received_on: string;
  completeness: ReceiptCompleteness;
  responder_statement: string | null;
  items: ReceivedItem[];
  supersedes_id: string | null;
};

export function receiptOf(body: unknown): Check<ReceiptInput> {
  if (!isRecord(body)) return { ok: false, message: "A receipt needs the day it came and what came." };
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return visibility;
  if (typeof body.received_on !== "string" || !DATE_RE.test(body.received_on)) {
    return { ok: false, message: "received_on must be a date (YYYY-MM-DD)." };
  }
  const completeness = body.completeness ?? "not_said";
  if (!isOneOf(RECEIPT_COMPLETENESS, completeness)) {
    return { ok: false, message: `completeness must be one of: ${RECEIPT_COMPLETENESS.join(", ")}.` };
  }
  const statement = optionalText(body.responder_statement, "responder_statement", MAX_DESCRIPTION);
  if (!statement.ok) return statement;
  if (!Array.isArray(body.items) || body.items.length > MAX_RECEIVED) {
    return { ok: false, message: `items must be a list of at most ${MAX_RECEIVED} (it may be empty).` };
  }
  const items: ReceivedItem[] = [];
  for (const [index, raw] of body.items.entries()) {
    const name = `items[${index}]`;
    if (!isRecord(raw)) return { ok: false, message: `${name} must be an object with a category.` };
    const description = optionalText(raw.description, `${name}.description`, MAX_DESCRIPTION);
    if (!description.ok) return description;
    const category = categoryOf(raw.category, null, name);
    if (!category.ok) return category;
    const item: ReceivedItem = { category: category.value };
    if (raw.case_document_id !== undefined && raw.case_document_id !== null && raw.case_document_id !== "") {
      if (typeof raw.case_document_id !== "string" || !isUuid(raw.case_document_id)) {
        return { ok: false, message: `${name}.case_document_id must be an id.` };
      }
      item.case_document_id = raw.case_document_id.toLowerCase();
    }
    if (description.value) item.description = description.value;
    items.push(item);
  }
  let supersedes: string | null = null;
  if (body.supersedes_id !== undefined && body.supersedes_id !== null && body.supersedes_id !== "") {
    if (typeof body.supersedes_id !== "string" || !isUuid(body.supersedes_id)) {
      return { ok: false, message: "supersedes_id must be an id." };
    }
    supersedes = body.supersedes_id.toLowerCase();
  }
  return {
    ok: true,
    value: {
      visibility: visibility.value,
      received_on: body.received_on,
      completeness,
      responder_statement: statement.value,
      items,
      supersedes_id: supersedes,
    },
  };
}

// ---------------------------------------------------------------------------
// The gap report (pure)
// ---------------------------------------------------------------------------

export type ReceiptView = {
  entry_id: string;
  side_id: string;
  visibility: "shared" | "side";
  received_on: string;
  completeness: ReceiptCompleteness;
  responder_statement: string | null;
  items: ReceivedItem[];
  stances: Record<string, "confirm" | "dispute">;
  /** Another side disputes it, so its items are listed but not counted. */
  disputed: boolean;
  /** The reader's own private record of it. */
  draft: boolean;
};

export type RequestGapStatus =
  /** The request lists nothing it expects, so there is nothing to compare. */
  | "no_expected_items"
  /** No receipt has been recorded for it. */
  | "nothing_recorded"
  /** Some expected categories are not in what came back. */
  | "gaps"
  /** Every expected category is in what came back. */
  | "all_expected_seen";

export type RequestGap = {
  /** The request as it stands now (after any correction). */
  entry_id: string;
  /** Every version of the request, oldest first. Receipts may name any. */
  entry_ids: string[];
  visibility: "shared" | "side";
  title: string;
  sent_on: string | null;
  to_side_id: string | null;
  expected: ExpectedItem[];
  /** Categories in undisputed receipts, sorted. */
  received_categories: string[];
  /** Expected items whose category is not in any undisputed receipt. */
  missing: ExpectedItem[];
  /** Received categories the request did not list (informational). */
  unlisted: string[];
  receipts: ReceiptView[];
  /** The latest undisputed receipt's word on completeness, if any. */
  responder_said: ReceiptCompleteness | null;
  status: RequestGapStatus;
};

export type RequestGapReport = {
  side_id: string;
  inference_limit: string;
  requests: RequestGap[];
  counts: Record<RequestGapStatus, number>;
};

function byCreated<T extends { created_at: string; id: string }>(a: T, b: T): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function expectedOf(body: Record<string, unknown>): ExpectedItem[] {
  const list = Array.isArray(body.expected) ? body.expected : [];
  return list.flatMap((raw): ExpectedItem[] => {
    if (!isRecord(raw) || typeof raw.category !== "string" || typeof raw.label !== "string") return [];
    const item: ExpectedItem = { category: raw.category, label: raw.label };
    if (typeof raw.basis === "string") item.basis = raw.basis;
    return [item];
  });
}

function receivedOf(body: Record<string, unknown>): ReceivedItem[] {
  const list = Array.isArray(body.items) ? body.items : [];
  return list.flatMap((raw): ReceivedItem[] => {
    if (!isRecord(raw) || typeof raw.category !== "string") return [];
    const item: ReceivedItem = { category: raw.category };
    if (typeof raw.case_document_id === "string") item.case_document_id = raw.case_document_id;
    if (typeof raw.description === "string") item.description = raw.description;
    return [item];
  });
}

/**
 * Gaps for the requests the reader's own side made (shared, and its private
 * drafts). Receipts count from every side the reader can see; one that a
 * side other than its author disputes is listed but not counted.
 */
export function buildRequestGaps(input: {
  ctx: DerivationContext;
  entries: EntryRow[];
  readerSideId: string;
}): RequestGapReport {
  const { ctx, readerSideId } = input;
  const entries = [...input.entries].sort(byCreated);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  // Each request chain, keyed by its first entry, so receipts that name an
  // earlier version still land on the request as it stands now.
  const rootOf = (id: string): string => {
    let current = byId.get(id);
    const seen = new Set<string>();
    while (current?.supersedes_id && byId.has(current.supersedes_id) && !seen.has(current.id)) {
      seen.add(current.id);
      const prior = byId.get(current.supersedes_id)!;
      if (prior.kind !== current.kind) break;
      current = prior;
    }
    return current?.id ?? id;
  };

  const chains = new Map<string, EntryRow[]>();
  for (const entry of entries) {
    if (entry.kind !== "request") continue;
    const root = rootOf(entry.id);
    const chain = chains.get(root);
    if (chain) chain.push(entry);
    else chains.set(root, [entry]);
  }

  const receiptsByRoot = new Map<string, ReceiptView[]>();
  for (const entry of entries) {
    if (entry.kind !== "request_receipt" || entry.withdrawn_at || ctx.superseded.has(entry.id)) continue;
    const requestId = text(entry.body.request_entry_id);
    if (!requestId || !byId.has(requestId)) continue;
    const stances = Object.fromEntries(stancesOn(ctx, entry.id));
    const completeness = isOneOf(RECEIPT_COMPLETENESS, entry.body.completeness)
      ? entry.body.completeness
      : "not_said";
    const view: ReceiptView = {
      entry_id: entry.id,
      side_id: entry.side_id,
      visibility: entry.visibility,
      received_on: text(entry.body.received_on) ?? entry.created_at.slice(0, 10),
      completeness,
      responder_statement: text(entry.body.responder_statement),
      items: receivedOf(entry.body),
      stances,
      disputed: Object.values(stances).includes("dispute"),
      draft: entry.visibility === "side",
    };
    const root = rootOf(requestId);
    const list = receiptsByRoot.get(root);
    if (list) list.push(view);
    else receiptsByRoot.set(root, [view]);
  }

  const requests: RequestGap[] = [];
  for (const [root, chain] of chains) {
    const current = chain.find((entry) => !ctx.superseded.has(entry.id)) ?? chain[chain.length - 1];
    if (current.side_id !== readerSideId || current.withdrawn_at) continue;
    const body = current.body;
    const expected = expectedOf(body);
    const receipts = (receiptsByRoot.get(root) ?? []).sort((a, b) =>
      a.received_on < b.received_on ? -1 : a.received_on > b.received_on ? 1 : 0,
    );
    const counted = receipts.filter((receipt) => !receipt.disputed);
    const received = new Set(counted.flatMap((receipt) => receipt.items.map((item) => item.category)));
    const missing = expected.filter((item) => !received.has(item.category));
    const listed = new Set(expected.map((item) => item.category));
    const status: RequestGapStatus =
      expected.length === 0
        ? "no_expected_items"
        : counted.length === 0
          ? "nothing_recorded"
          : missing.length > 0
            ? "gaps"
            : "all_expected_seen";
    requests.push({
      entry_id: current.id,
      entry_ids: chain.map((entry) => entry.id),
      visibility: current.visibility,
      title: text(body.title) ?? "Request",
      sent_on: text(body.sent_on),
      to_side_id: text(body.to_side_id),
      expected,
      received_categories: [...received].sort(),
      missing,
      unlisted: [...received].filter((category) => !listed.has(category)).sort(),
      receipts,
      responder_said: counted.length ? counted[counted.length - 1].completeness : null,
      status,
    });
  }

  requests.sort((a, b) => {
    const da = a.sent_on ?? "";
    const dbb = b.sent_on ?? "";
    return da !== dbb ? (da < dbb ? -1 : 1) : a.entry_id < b.entry_id ? -1 : 1;
  });
  const counts: Record<RequestGapStatus, number> = {
    no_expected_items: 0,
    nothing_recorded: 0,
    gaps: 0,
    all_expected_seen: 0,
  };
  for (const request of requests) counts[request.status] += 1;
  return { side_id: readerSideId, inference_limit: INFERENCE_LIMIT, requests, counts };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export async function getCaseRequestGaps(
  db: Db,
  input: { userId: string; caseId: string },
): Promise<ServiceResult<RequestGapReport>> {
  const record = await loadCaseRecord(db, input);
  if (!record.ok) return record;
  return ok(
    buildRequestGaps({
      ctx: record.data.ctx,
      entries: record.data.entries,
      readerSideId: record.data.board.case.side_id,
    }),
  );
}

/** Record what came back for one request. */
export async function recordCaseRequestReceipt(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; requestEntryId: string; body: unknown },
): Promise<ServiceResult<{ entry_id: string }>> {
  if (!isUuid(input.requestEntryId)) return failure("not_found", "No such request on this case.");
  const receipt = receiptOf(input.body);
  if (!receipt.ok) return failure("validation", receipt.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;

  const body: Record<string, unknown> = {
    text: `Received ${receipt.value.items.length} item(s) on ${receipt.value.received_on}`,
    request_entry_id: input.requestEntryId.toLowerCase(),
    received_on: receipt.value.received_on,
    completeness: receipt.value.completeness,
    items: receipt.value.items,
  };
  if (receipt.value.responder_statement) body.responder_statement = receipt.value.responder_statement;

  const entry = await addStatement(
    db,
    {
      userId: input.userId,
      caseId: input.caseId,
      visibility: receipt.value.visibility,
      kind: "request_receipt",
      body,
      supersedesId: receipt.value.supersedes_id,
    },
    {
      conflict: "That already exists.",
      invalid:
        "That receipt does not fit: it must answer a request you can see, a shared receipt can cite only shared " +
        "documents, a private request takes only its own side's private receipts, and a correction must be your " +
        "own receipt for the same request.",
    },
  );
  if (!entry.ok) return entry;
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.request.received",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      entry_id: entry.data,
      supersedes_id: receipt.value.supersedes_id,
      visibility: receipt.value.visibility,
      count: receipt.value.items.length,
    },
  });
  return ok({ entry_id: entry.data });
}

