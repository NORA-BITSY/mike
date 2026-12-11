// Court record status of a filed case document (docs/nora-record-status.md).
//
// A side records what happened to a document in court as `record_event`
// entries: filed, proposed, declined, signed, entered, served, stayed,
// stay_lifted, vacated, superseded, appealed, mandate_issued. This file
// derives, from the events the reader can see, the document's status, whether
// it is operative on a given day, and what the record does not establish.
//
// The rules are generic court-record rules and hold for every case type:
//
// - A proposed order is not an order. A declined one shows what was asked
//   for and refused, never that its findings were made.
// - Filing, signing, entry, service, stay, appeal and mandate are separate
//   steps. None is inferred from another: signing is not entry, an appeal is
//   not a stay, a mandate is not a decision about this order.
// - Only an entered order can be stayed, vacated or superseded.
//
// Nothing here is stored and nothing reads the clock or the database: the
// caller passes the events, the derivation context and the day.

import { standingOf, type DerivationContext, type Standing } from "./cases.board";

export const RECORD_EVENTS = [
  "filed",
  "proposed",
  "declined",
  "signed",
  "entered",
  "served",
  "stayed",
  "stay_lifted",
  "vacated",
  "superseded",
  "appealed",
  "mandate_issued",
] as const;
export type RecordEvent = (typeof RECORD_EVENTS)[number];

export type RecordStatus =
  /** No usable event: the record says nothing about this document yet. */
  | "unrecorded"
  /** Accepted into the docket. Filing grants no relief. */
  | "filed"
  /** Submitted for signature. Not an order. */
  | "proposed"
  /** The proposed document or relief was refused. */
  | "declined"
  /** Signed by the court; entry not yet recorded. */
  | "signed"
  /** Entered as an operative order or judgment. */
  | "entered"
  /** Entered, with its effect suspended by a stay. */
  | "stayed"
  /** No longer operative: vacated. */
  | "vacated"
  /** No longer operative: replaced by a later order. */
  | "superseded";

export type Operative =
  /** In effect on the day asked about. */
  | "yes"
  /** Not in effect: never was, or no longer is. */
  | "no"
  /** Entered, but its stated effective day is still ahead. */
  | "not_yet"
  /** Signed, but entry is not recorded: confirm entry before relying on it. */
  | "unconfirmed";

/** How strongly the record supports the status. */
export type RecordBasis =
  /** Every step it rests on was recorded or confirmed by the court side. */
  | "court"
  /** Every step is court-backed or agreed by all sides (no court seated). */
  | "agreed"
  /** At least one step is one side's word, not yet confirmed. */
  | "claimed"
  /** At least one step is in the reader's own private record. */
  | "private";

export type RecordProblemCode =
  /** A step that cannot follow the status at that point; it is ignored. */
  | "out_of_order"
  /** A side disputes this step; it is left out of the status. */
  | "disputed"
  /** Two steps the record cannot both hold (entered and declined, say). */
  | "conflict"
  /** An appeal is recorded and no stay is: the order still operates. */
  | "appeal_without_stay"
  /** Signed, never entered. */
  | "entry_unconfirmed";

export type RecordProblem = {
  code: RecordProblemCode;
  /** The event entry the problem is about, when there is one. */
  entry_id: string | null;
  message: string;
};

/** The record_event rows the reader-scoped read returns. */
export type RecordEventRow = {
  id: string;
  case_id: string;
  case_document_id: string;
  entry_id: string;
  event: RecordEvent;
  occurred_on: string;
  effective_on: string | null;
  related_document_id: string | null;
  created_at: string;
};

export type RecordTimelineItem = RecordEventRow & {
  standing: Standing;
  /** Whether the step was used to derive the status. */
  counted: boolean;
};

export type DocumentRecordStatus = {
  case_document_id: string;
  status: RecordStatus;
  operative: Operative;
  basis: RecordBasis | null;
  /** The day the status was reached (the last counted step's day). */
  since: string | null;
  effective_on: string | null;
  /** True only for a proposed or declined document: it is evidence of what
   *  was asked for, not of anything the court found or ordered. */
  request_only: boolean;
  appeal: { noticed_on: string; mandate_on: string | null } | null;
  served_on: string | null;
  /** The other document a step pointed at (the vacating or replacing order,
   *  the stay, the notice of appeal), by step. */
  related: Partial<Record<RecordEvent, string>>;
  timeline: RecordTimelineItem[];
  problems: RecordProblem[];
};

/** Steps that may follow each status. 'served' and the appeal steps are
 *  handled apart: they never change the status. */
const NEXT: Record<RecordStatus, readonly RecordEvent[]> = {
  unrecorded: ["filed", "proposed", "signed", "entered"],
  filed: ["proposed", "declined", "signed", "entered"],
  proposed: ["declined", "signed", "entered"],
  declined: [],
  signed: ["entered", "vacated"],
  entered: ["stayed", "vacated", "superseded"],
  stayed: ["stay_lifted", "vacated", "superseded"],
  vacated: [],
  superseded: [],
};

const RESULT: Partial<Record<RecordEvent, RecordStatus>> = {
  filed: "filed",
  proposed: "proposed",
  declined: "declined",
  signed: "signed",
  entered: "entered",
  stayed: "stayed",
  stay_lifted: "entered",
  vacated: "vacated",
  superseded: "superseded",
};

/** Steps that cannot both be true of one document. */
const EXCLUSIVE: Array<[RecordEvent, RecordEvent]> = [
  ["declined", "entered"],
  ["declined", "signed"],
];

const BASIS_RANK: Record<RecordBasis, number> = { court: 0, agreed: 1, claimed: 2, private: 3 };

function basisOf(standing: Standing): RecordBasis | null {
  switch (standing) {
    case "entered":
      return "court";
    case "agreed":
      return "agreed";
    case "proposed":
      return "claimed";
    case "draft":
      return "private";
    default:
      return null;
  }
}

function byDay(a: RecordEventRow, b: RecordEventRow): number {
  if (a.occurred_on !== b.occurred_on) return a.occurred_on < b.occurred_on ? -1 : 1;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

const OUT_OF_ORDER: Partial<Record<RecordEvent, string>> = {
  declined: "Only a filed or proposed document can be declined.",
  stayed: "Only an entered order can be stayed.",
  stay_lifted: "Only a stayed order can have its stay lifted.",
  vacated: "Only a signed or entered order can be vacated.",
  superseded: "Only an entered order can be superseded.",
};

/**
 * The status of one document from the events about it. `events` may hold
 * events about other documents; they are ignored.
 */
export function deriveRecordStatus(input: {
  ctx: DerivationContext;
  caseDocumentId: string;
  events: RecordEventRow[];
  /** YYYY-MM-DD: the day "operative" is answered for. */
  asOf: string;
}): DocumentRecordStatus {
  const { ctx, caseDocumentId, asOf } = input;
  const mine = input.events.filter((e) => e.case_document_id === caseDocumentId).sort(byDay);

  let status: RecordStatus = "unrecorded";
  let since: string | null = null;
  let effectiveOn: string | null = null;
  let basis: RecordBasis | null = null;
  let noticedOn: string | null = null;
  let mandateOn: string | null = null;
  let servedOn: string | null = null;
  const related: Partial<Record<RecordEvent, string>> = {};
  const problems: RecordProblem[] = [];
  const timeline: RecordTimelineItem[] = [];
  const counted = new Set<RecordEvent>();

  const weaken = (b: RecordBasis) => {
    if (basis === null || BASIS_RANK[b] > BASIS_RANK[basis]) basis = b;
  };

  for (const row of mine) {
    const standing = standingOf(ctx, row.entry_id);
    const rowBasis = basisOf(standing);
    const item: RecordTimelineItem = { ...row, standing, counted: false };
    timeline.push(item);
    if (standing === "contested") {
      problems.push({
        code: "disputed",
        entry_id: row.entry_id,
        message: `A side disputes that this document was ${row.event.replace("_", " ")} on ${row.occurred_on}; it is left out of the status.`,
      });
      continue;
    }
    if (rowBasis === null) continue; // withdrawn or superseded entry

    if (row.event === "served") {
      if (servedOn === null) servedOn = row.occurred_on;
      item.counted = true;
      continue;
    }
    if (row.event === "appealed") {
      if (status !== "entered" && status !== "stayed" && status !== "signed") {
        problems.push({
          code: "out_of_order",
          entry_id: row.entry_id,
          message: "Only a signed or entered order can be appealed.",
        });
        continue;
      }
      if (noticedOn === null) noticedOn = row.occurred_on;
      if (row.related_document_id) related.appealed = row.related_document_id;
      item.counted = true;
      weaken(rowBasis);
      continue;
    }
    if (row.event === "mandate_issued") {
      if (noticedOn === null) {
        problems.push({
          code: "out_of_order",
          entry_id: row.entry_id,
          message: "A mandate follows an appeal, and no appeal is recorded.",
        });
        continue;
      }
      mandateOn = row.occurred_on;
      if (row.related_document_id) related.mandate_issued = row.related_document_id;
      item.counted = true;
      weaken(rowBasis);
      continue;
    }

    // A repeated step (two sides both recording the entry) adds support
    // without moving the status. A stay can come and go more than once.
    if (counted.has(row.event) && row.event !== "stayed" && row.event !== "stay_lifted") {
      item.counted = true;
      weaken(rowBasis);
      continue;
    }
    const clash = EXCLUSIVE.find(
      ([a, b]) => (row.event === a && counted.has(b)) || (row.event === b && counted.has(a)),
    );
    if (clash) {
      problems.push({
        code: "conflict",
        entry_id: row.entry_id,
        message: `The record says this document was both ${clash[0]} and ${clash[1]}. Check the docket; the later statement is ignored.`,
      });
      continue;
    }
    if (!NEXT[status].includes(row.event)) {
      problems.push({
        code: "out_of_order",
        entry_id: row.entry_id,
        message:
          OUT_OF_ORDER[row.event] ??
          `A document that is ${status} cannot then be ${row.event.replace("_", " ")}.`,
      });
      continue;
    }
    status = RESULT[row.event] ?? status;
    since = row.occurred_on;
    if (row.event === "entered") effectiveOn = row.effective_on;
    if (row.related_document_id) related[row.event] = row.related_document_id;
    counted.add(row.event);
    item.counted = true;
    weaken(rowBasis);
  }

  let operative: Operative = "no";
  if (status === "entered") {
    operative = effectiveOn !== null && effectiveOn > asOf ? "not_yet" : "yes";
  } else if (status === "signed") {
    operative = "unconfirmed";
    problems.push({
      code: "entry_unconfirmed",
      entry_id: null,
      message: "Signed, but no entry is recorded. Confirm the entry date before relying on it.",
    });
  }
  if (noticedOn !== null && (status === "entered" || status === "signed")) {
    problems.push({
      code: "appeal_without_stay",
      entry_id: null,
      message: "An appeal is recorded and no stay is. An appeal does not stay an order by itself.",
    });
  }

  return {
    case_document_id: caseDocumentId,
    status,
    operative,
    basis: status === "unrecorded" ? null : basis,
    since,
    effective_on: effectiveOn,
    request_only: status === "proposed" || status === "declined",
    appeal: noticedOn === null ? null : { noticed_on: noticedOn, mandate_on: mandateOn },
    served_on: servedOn,
    related,
    timeline,
    problems,
  };
}

/** Status of every document named, in the order given. */
export function deriveRecordStatuses(input: {
  ctx: DerivationContext;
  caseDocumentIds: string[];
  events: RecordEventRow[];
  asOf: string;
}): DocumentRecordStatus[] {
  return input.caseDocumentIds.map((caseDocumentId) =>
    deriveRecordStatus({ ctx: input.ctx, caseDocumentId, events: input.events, asOf: input.asOf }),
  );
}
