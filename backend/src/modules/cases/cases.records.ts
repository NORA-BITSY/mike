// Court record status: reading and writing (docs/nora-record-status.md).
//
// Writes go through nora_add_case_record_event, which files the statement as
// a `record_event` entry under the caller's side. Reads go through the
// reader-scoped nora_case_documents_for and nora_case_record_events_for; the
// status itself is derived in cases.recordStatus.ts, never stored.

import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import {
  failure,
  internalFailure,
  ok,
  type ServiceResult,
} from "../../lib/serviceResult";
import { auditCaseAction } from "./cases.audit";
import {
  deriveRecordStatuses,
  RECORD_EVENTS,
  type DocumentRecordStatus,
  type RecordEvent,
  type RecordEventRow,
} from "./cases.recordStatus";
import {
  loadCaseRecord,
  optionalDate,
  optionalText,
  optionalUuid,
  visibilityOf,
} from "./cases.requirements";
import { isOneOf, isRecord, mapRefusal, type CaseMembership } from "./cases.shared";

const MAX_NOTE = 2_000;
const DOCUMENT_NOT_FOUND = "Document not found";

type FiledDocumentRow = {
  id: string;
  title: string | null;
  visibility: "shared" | "side";
  withdrawn_at: string | null;
};

export type CaseRecordStatus = {
  case: CaseMembership;
  as_of: string;
  documents: Array<DocumentRecordStatus & { title: string | null; withdrawn: boolean }>;
};

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * The court record status of every case document the caller may see, or of
 * one when `caseDocumentId` is given. `asOf` (YYYY-MM-DD) is the day
 * "operative" is answered for; default today (UTC).
 */
export async function getCaseRecordStatus(
  db: Db,
  input: { userId: string; caseId: string; caseDocumentId?: string; asOf?: unknown },
): Promise<ServiceResult<CaseRecordStatus>> {
  const asOf = optionalDate(input.asOf, "as_of");
  if (!asOf.ok) return failure("validation", asOf.message);
  if (input.caseDocumentId !== undefined && !isUuid(input.caseDocumentId)) {
    return failure("not_found", DOCUMENT_NOT_FOUND);
  }
  const record = await loadCaseRecord(db, { userId: input.userId, caseId: input.caseId });
  if (!record.ok) return record;

  const docs = await db.rpc("nora_case_documents_for", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
  });
  if (docs.error) return internalFailure(docs.error);
  const events = await db.rpc("nora_case_record_events_for", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
  });
  if (events.error) return internalFailure(events.error);

  let documents = (docs.data ?? []) as FiledDocumentRow[];
  if (input.caseDocumentId !== undefined) {
    const wanted = input.caseDocumentId.toLowerCase();
    documents = documents.filter((doc) => doc.id === wanted);
    if (documents.length === 0) return failure("not_found", DOCUMENT_NOT_FOUND);
  }
  const day = asOf.value ?? todayUtc();
  const statuses = deriveRecordStatuses({
    ctx: record.data.ctx,
    caseDocumentIds: documents.map((doc) => doc.id),
    events: (events.data ?? []) as RecordEventRow[],
    asOf: day,
  });
  return ok({
    case: record.data.board.case,
    as_of: day,
    documents: statuses.map((status, index) => ({
      ...status,
      title: documents[index].title ?? null,
      withdrawn: documents[index].withdrawn_at !== null,
    })),
  });
}

/** Record that a court record step happened to a filed document. */
export async function addCaseRecordEvent(
  db: Db,
  input: {
    userId: string;
    userEmail?: string;
    caseId: string;
    caseDocumentId: string;
    body: unknown;
  },
): Promise<ServiceResult<{ record_event_id: string; entry_id: string }>> {
  const body = input.body;
  if (!isRecord(body)) return failure("validation", "Say what happened and when.");
  if (!isUuid(input.caseDocumentId)) return failure("not_found", DOCUMENT_NOT_FOUND);
  const caseDocumentId = input.caseDocumentId.toLowerCase();
  const visibility = visibilityOf(body.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  if (!isOneOf(RECORD_EVENTS, body.event)) {
    return failure("validation", `event must be one of: ${RECORD_EVENTS.join(", ")}.`);
  }
  const event: RecordEvent = body.event;
  const occurred = optionalDate(body.occurred_on, "occurred_on");
  if (!occurred.ok) return failure("validation", occurred.message);
  if (!occurred.value) return failure("validation", "occurred_on is required, as YYYY-MM-DD.");
  const effective = optionalDate(body.effective_on, "effective_on");
  if (!effective.ok) return failure("validation", effective.message);
  if (effective.value && event !== "entered") {
    return failure("validation", "Only an entered order has an effective date.");
  }
  if (effective.value && effective.value < occurred.value) {
    return failure("validation", "effective_on cannot be before the day the order was entered.");
  }
  const related = optionalUuid(body.related_document_id, "related_document_id");
  if (!related.ok) return failure("validation", related.message);
  if (related.value === caseDocumentId) {
    return failure("validation", "related_document_id must be another document.");
  }
  const note = optionalText(body.note, "note", MAX_NOTE);
  if (!note.ok) return failure("validation", note.message);
  const supersedes = optionalUuid(body.supersedes_id, "supersedes_id");
  if (!supersedes.ok) return failure("validation", supersedes.message);

  const record = await loadCaseRecord(db, { userId: input.userId, caseId: input.caseId });
  if (!record.ok) return record;
  const seat = record.data.board.case;

  const { data, error } = await db.rpc("nora_add_case_record_event", {
    p_case_document_id: caseDocumentId,
    p_user_id: input.userId,
    p_visibility: visibility.value,
    p_event: event,
    p_occurred_on: occurred.value,
    p_effective_on: effective.value,
    p_related_document_id: related.value,
    p_body: {
      text: `${event.replace("_", " ")} on ${occurred.value}`,
      ...(note.value ? { note: note.value } : {}),
    },
    p_supersedes_id: supersedes.value,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", DOCUMENT_NOT_FOUND),
      conflict: "That statement has already been corrected. Correct the newest one instead.",
      state: "The document is withdrawn, or the case is closed.",
      invalid:
        "That does not fit: a shared statement needs shared documents, and a correction must be your side's statement about the same document.",
    });
  }
  const row = ((data ?? []) as Array<{ record_event_id: string; entry_id: string }>)[0];
  if (!row) return internalFailure(new Error("nora_add_case_record_event returned no row"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.record.event_recorded",
    title: seat.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.side_id,
      entry_id: row.entry_id,
      supersedes_id: supersedes.value,
      visibility: visibility.value,
      case_document_id: caseDocumentId,
      kind: event,
    },
  });
  return ok(row);
}
