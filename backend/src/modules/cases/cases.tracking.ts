// Phase 4 (docs/phase4-tracks.md): the visitation, permanency, barrier,
// assistance and communication tracks of a case, and the statements that
// feed them.
//
// Reading: the same evaluation as the manifest (cases.manifest.ts,
// evaluateCaseRecord), cut down to the tracks and the flags they raise.
// Nothing is stored.
//
// Writing: every statement is an entry written through
// nora_add_case_track_entry, which checks the caller's seat and the documents
// a statement cites; the entries' kind guard checks the body and every
// reference it makes (a shared statement may refer only to shared records).
// Each body is validated here in full before any query.

import type { Flag } from "../../lib/jurisdictionPacks";
import type { Db } from "../../lib/supabase";
import { failure, internalFailure, ok, type ServiceResult } from "../../lib/serviceResult";
import { auditCaseAction } from "./cases.audit";
import { caseTypeOf, type TrackGroup } from "./cases.caseTypes";
import { trackGroupsFor, trackRouteAllowed } from "./cases.practiceModules";
import { evaluateCaseRecord, flagsWithResolutions } from "./cases.manifest";
import {
  evidenceOf,
  optionalDate,
  optionalText,
  optionalUuid,
  requiredText,
  visibilityOf,
  type Check,
  type Visibility,
} from "./cases.requirements";
import { isOneOf, isRecord, mapRefusal, requireMembership, type CaseMembership, type CaseSideKind } from "./cases.shared";
import {
  ASSISTANCE_CATEGORIES,
  ASSISTANCE_OUTCOMES,
  BARRIER_CATEGORIES,
  BARRIER_STATUSES,
  COMMUNICATION_CHANNELS,
  PERMANENCY_GOALS,
  PERMANENCY_SOURCES,
  VISITATION_AUTHORITIES,
  VISITATION_CHANGES,
  VISIT_CAUSES,
  VISIT_STATUSES,
  VISIT_SUPERVISION,
  type CaseTracks,
  type TrackEntryKind,
} from "./cases.tracks";

/** The URL segment of each track statement, and the entry kind it writes. */
export const TRACK_ROUTES = {
  visits: "visit",
  "visitation-changes": "visitation_change",
  "permanency-goals": "permanency_goal",
  barriers: "barrier",
  assistance: "assistance",
  "assistance-outcomes": "assistance_outcome",
  communications: "communication",
} as const satisfies Record<string, TrackEntryKind>;
export type TrackRoute = keyof typeof TRACK_ROUTES;

/** Flag targets that belong to the tracks. */
const TRACK_TARGETS: ReadonlySet<string> = new Set([
  "suspension",
  "visitation",
  "permanency",
  "barrier",
  "feasibility",
  "assistance",
  "communication",
  "visit",
  "visitation_change",
  "permanency_goal",
]);

const MAX_TEXT = 10_000;
const MAX_REFS = 50;

export type CaseTracksView = {
  case: CaseMembership;
  sides: Array<{ id: string; kind: CaseSideKind; label: string; has_members: boolean }>;
  /** Track groups this case's type may record (docs/nora-case-types.md); generic ones first. */
  track_groups: TrackGroup[];
  /** Null when no pack covers the jurisdiction: the tracks still show, without flags. */
  pack: { id: string; version: string; status: string } | null;
  as_of: string;
  tracks: CaseTracks;
  /** Flags the tracks raise, from the same evaluation as the manifest. */
  flags: Array<Flag & { resolution_entry_ids: string[] }>;
  /** What a statement can point at. */
  requirements: Array<{ id: string; action: string; category: string; visibility: Visibility }>;
  orders: Array<{ id: string; title: string; order_kind: string }>;
};

/** The five tracks of a case, as the caller's side sees them. */
export async function getCaseTracks(
  db: Db,
  input: { userId: string; caseId: string; asOf?: unknown },
): Promise<ServiceResult<CaseTracksView>> {
  const evaluation = await evaluateCaseRecord(db, input);
  if (!evaluation.ok) return evaluation;
  const { board, day, loaded, tracks } = evaluation.data;
  const communicationIds = new Set(tracks.communications.map((c) => c.root_id));
  const flags = flagsWithResolutions(evaluation.data).filter(
    (flag) =>
      TRACK_TARGETS.has(flag.target.kind) ||
      (flag.target.kind === "request" && communicationIds.has(flag.target.id)),
  );
  return ok({
    case: board.case,
    sides: board.sides,
    track_groups: trackGroupsFor(caseTypeOf(board.case.case_type)),
    pack: loaded ? { id: loaded.pack.id, version: loaded.pack.version, status: loaded.pack.status } : null,
    as_of: day,
    tracks,
    flags,
    requirements: board.requirements
      .filter((r) => r.status !== "withdrawn")
      .map((r) => ({ id: r.id, action: r.terms.body.action, category: r.category, visibility: r.terms.visibility })),
    orders: board.orders.map((o) => ({ id: o.id, title: o.title, order_kind: o.order_kind })),
  });
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

type Built = {
  body: Record<string, unknown>;
  /** Text for the plain record view. */
  text: string;
  /** A side the statement is addressed to, checked against the case. */
  toSideId: string | null;
};

const good = <T>(value: T): Check<T> => ({ ok: true, value });
const bad = <T>(message: string): Check<T> => ({ ok: false, message });

function enumOf<T extends string>(list: readonly T[], value: unknown, name: string, required = true): Check<T | null> {
  if ((value === undefined || value === null || value === "") && !required) return good(null);
  return isOneOf(list, value) ? good(value) : bad(`${name} must be one of: ${list.join(", ")}.`);
}

/** A calendar date: 2025-02-30 is refused, not read as March 2. */
function date(value: unknown, name: string): Check<string | null> {
  const d = optionalDate(value, name);
  if (!d.ok || !d.value) return d;
  return new Date(`${d.value}T00:00:00Z`).toISOString().slice(0, 10) === d.value
    ? d
    : bad(`${name} is not a calendar date.`);
}

function requiredDate(value: unknown, name: string): Check<string> {
  const d = date(value, name);
  if (!d.ok) return d;
  if (!d.value) return bad(`${name} is required, as YYYY-MM-DD.`);
  return good(d.value);
}

function minutes(value: unknown, name: string): Check<number | null> {
  if (value === undefined || value === null || value === "") return good(null);
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1440
    ? good(value)
    : bad(`${name} must be a whole number of minutes from 0 to 1440.`);
}

function uuidList(value: unknown, name: string): Check<string[]> {
  if (value === undefined || value === null) return good([]);
  if (!Array.isArray(value) || value.length > MAX_REFS) return bad(`${name} must be a list of at most ${MAX_REFS} ids.`);
  const out: string[] = [];
  for (const [index, item] of value.entries()) {
    const id = optionalUuid(item, `${name}[${index}]`);
    if (!id.ok) return id;
    if (!id.value) return bad(`${name}[${index}] must be an id.`);
    if (!out.includes(id.value)) out.push(id.value);
  }
  return good(out);
}

/** Collect checks; the first failure wins. */
function all(checks: Array<Check<unknown>>): string | null {
  for (const c of checks) if (!c.ok) return c.message;
  return null;
}

const label = (value: string) => value.replace(/_/g, " ");

/** Validate the body of one kind of track statement. */
export function buildTrackBody(route: TrackRoute, raw: Record<string, unknown>): Check<Built> {
  const detail = optionalText(raw.detail, "detail", MAX_TEXT);
  const evidence = evidenceOf(raw.evidence);
  const common = all([detail, evidence]);
  if (common) return bad(common);
  const extra: Record<string, unknown> = { evidence: evidence.ok ? evidence.value : [] };
  if (detail.ok && detail.value) extra.detail = detail.value;

  switch (route) {
    case "visits": {
      const on = requiredDate(raw.on, "on");
      const status = enumOf(VISIT_STATUSES, raw.status, "status");
      const cause = enumOf(VISIT_CAUSES, raw.cause, "cause", false);
      const scheduled = minutes(raw.minutes_scheduled, "minutes_scheduled");
      const held = minutes(raw.minutes_held, "minutes_held");
      const supervision = enumOf(VISIT_SUPERVISION, raw.supervision, "supervision", false);
      const requirement = optionalUuid(raw.requirement_id, "requirement_id");
      const location = optionalText(raw.location, "location", 200);
      const failed = all([on, status, cause, scheduled, held, supervision, requirement, location]);
      if (failed) return bad(failed);
      const slot = raw.slot;
      if (slot !== undefined && slot !== null && (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > 99)) {
        return bad("slot must be a whole number from 1 to 99, for a second visit on the same day.");
      }
      const s = status as Check<string>;
      if (s.ok && s.value !== "held" && !(cause.ok && cause.value)) {
        return bad("Say whose doing it was that the visit was not fully held: cause.");
      }
      const onDay = (on as { value: string }).value;
      const body: Record<string, unknown> = {
        visit_key: typeof slot === "number" && slot > 1 ? `${onDay}.${slot}` : onDay,
        on: onDay,
        status: s.ok ? s.value : null,
        ...extra,
      };
      if (s.ok && s.value !== "held" && cause.ok) body.cause = cause.value;
      if (scheduled.ok && scheduled.value !== null) body.minutes_scheduled = scheduled.value;
      if (held.ok && held.value !== null) body.minutes_held = held.value;
      if (supervision.ok && supervision.value) body.supervision = supervision.value;
      if (requirement.ok && requirement.value) body.requirement_id = requirement.value;
      if (location.ok && location.value) body.location = location.value;
      const text =
        s.ok && s.value === "held"
          ? `Visit on ${onDay}: held`
          : `Visit on ${onDay}: ${label(String(body.status))} (${label(String(body.cause))})`;
      return good({ body, text, toSideId: null });
    }
    case "visitation-changes": {
      const change = enumOf(VISITATION_CHANGES, raw.change, "change");
      const effective = requiredDate(raw.effective_on, "effective_on");
      const ends = date(raw.ends_on, "ends_on");
      const authority = enumOf(VISITATION_AUTHORITIES, raw.authority, "authority");
      const reason = optionalText(raw.reason, "reason", MAX_TEXT);
      const order = optionalUuid(raw.order_id, "order_id");
      const notice = date(raw.notice_given_on, "notice_given_on");
      const failed = all([change, effective, ends, authority, reason, order, notice]);
      if (failed) return bad(failed);
      const c = (change as { value: string }).value;
      if ((c === "suspended" || c === "restricted") && !(reason.ok && reason.value)) {
        return bad("Give the reason visitation was suspended or restricted.");
      }
      const e = (effective as { value: string }).value;
      if (ends.ok && ends.value && ends.value < e) return bad("ends_on cannot be before effective_on.");
      const body: Record<string, unknown> = {
        change: c,
        effective_on: e,
        authority: (authority as { value: string }).value,
        ...extra,
      };
      if (ends.ok && ends.value) body.ends_on = ends.value;
      if (reason.ok && reason.value) body.reason = reason.value;
      if (order.ok && order.value) body.order_id = order.value;
      if (notice.ok && notice.value) body.notice_given_on = notice.value;
      return good({ body, text: `Visitation ${c} from ${e}`, toSideId: null });
    }
    case "permanency-goals": {
      const goal = enumOf(PERMANENCY_GOALS, raw.goal, "goal");
      const concurrent = enumOf(PERMANENCY_GOALS, raw.concurrent_goal, "concurrent_goal", false);
      const setOn = requiredDate(raw.set_on, "set_on");
      const source = enumOf(PERMANENCY_SOURCES, raw.source, "source");
      const order = optionalUuid(raw.order_id, "order_id");
      const failed = all([goal, concurrent, setOn, source, order]);
      if (failed) return bad(failed);
      const g = (goal as { value: string }).value;
      const body: Record<string, unknown> = {
        goal: g,
        set_on: (setOn as { value: string }).value,
        source: (source as { value: string }).value,
        ...extra,
      };
      if (concurrent.ok && concurrent.value) {
        if (concurrent.value === g) return bad("The concurrent goal must differ from the goal.");
        body.concurrent_goal = concurrent.value;
      }
      if (order.ok && order.value) body.order_id = order.value;
      const text = `Permanency goal: ${label(g)}${body.concurrent_goal ? `, concurrent ${label(String(body.concurrent_goal))}` : ""}`;
      return good({ body, text, toSideId: null });
    }
    case "barriers": {
      const category = enumOf(BARRIER_CATEGORIES, raw.category, "category");
      const text = requiredText(raw.text, "text", MAX_TEXT);
      const raised = requiredDate(raw.raised_on, "raised_on");
      const status = enumOf(BARRIER_STATUSES, raw.status ?? "open", "status");
      const requirements = uuidList(raw.requirement_ids, "requirement_ids");
      const needed = optionalText(raw.assistance_needed, "assistance_needed", MAX_TEXT);
      const failed = all([category, text, raised, status, requirements, needed]);
      if (failed) return bad(failed);
      const body: Record<string, unknown> = {
        category: (category as { value: string }).value,
        text: (text as { value: string }).value,
        raised_on: (raised as { value: string }).value,
        status: (status as { value: string }).value,
        requirement_ids: (requirements as { value: string[] }).value,
        ...extra,
      };
      if (needed.ok && needed.value) body.assistance_needed = needed.value;
      return good({ body, text: String(body.text), toSideId: null });
    }
    case "assistance": {
      const category = enumOf(ASSISTANCE_CATEGORIES, raw.category, "category");
      const text = requiredText(raw.text, "text", MAX_TEXT);
      const offered = requiredDate(raw.offered_on, "offered_on");
      const toSide = optionalUuid(raw.to_side_id, "to_side_id");
      const barriers = uuidList(raw.barrier_ids, "barrier_ids");
      const requirements = uuidList(raw.requirement_ids, "requirement_ids");
      const failed = all([category, text, offered, toSide, barriers, requirements]);
      if (failed) return bad(failed);
      const body: Record<string, unknown> = {
        category: (category as { value: string }).value,
        text: (text as { value: string }).value,
        offered_on: (offered as { value: string }).value,
        barrier_ids: (barriers as { value: string[] }).value,
        requirement_ids: (requirements as { value: string[] }).value,
        ...extra,
      };
      const to = toSide.ok ? toSide.value : null;
      if (to) body.to_side_id = to;
      return good({ body, text: String(body.text), toSideId: to });
    }
    case "assistance-outcomes": {
      const target = optionalUuid(raw.assistance_id, "assistance_id");
      const outcome = enumOf(ASSISTANCE_OUTCOMES, raw.outcome, "outcome");
      const on = requiredDate(raw.on, "on");
      const reason = optionalText(raw.reason, "reason", MAX_TEXT);
      const failed = all([target, outcome, on, reason]);
      if (failed) return bad(failed);
      if (!(target.ok && target.value)) return bad("assistance_id names the offer.");
      const o = (outcome as { value: string }).value;
      const body: Record<string, unknown> = {
        assistance_id: target.value,
        outcome: o,
        on: (on as { value: string }).value,
        ...extra,
      };
      if (reason.ok && reason.value) body.reason = reason.value;
      return good({ body, text: `Assistance ${label(o)} on ${String(body.on)}`, toSideId: null });
    }
    case "communications": {
      const channel = enumOf(COMMUNICATION_CHANNELS, raw.channel, "channel");
      const sent = requiredDate(raw.sent_on, "sent_on");
      const subject = requiredText(raw.subject, "subject", 300);
      const text = optionalText(raw.text, "text", MAX_TEXT);
      const toSide = optionalUuid(raw.to_side_id, "to_side_id");
      const replyBy = date(raw.reply_by, "reply_by");
      const inReplyTo = optionalUuid(raw.in_reply_to, "in_reply_to");
      const requirements = uuidList(raw.requirement_ids, "requirement_ids");
      const barriers = uuidList(raw.barrier_ids, "barrier_ids");
      const failed = all([channel, sent, subject, text, toSide, replyBy, inReplyTo, requirements, barriers]);
      if (failed) return bad(failed);
      if (raw.reply_requested !== undefined && typeof raw.reply_requested !== "boolean") {
        return bad("reply_requested must be true or false.");
      }
      const s = (sent as { value: string }).value;
      if (replyBy.ok && replyBy.value && replyBy.value < s) return bad("reply_by cannot be before sent_on.");
      const replyRequested = raw.reply_requested === true || Boolean(replyBy.ok && replyBy.value);
      const body: Record<string, unknown> = {
        channel: (channel as { value: string }).value,
        sent_on: s,
        subject: (subject as { value: string }).value,
        text: text.ok && text.value ? text.value : (subject as { value: string }).value,
        reply_requested: replyRequested,
        requirement_ids: (requirements as { value: string[] }).value,
        barrier_ids: (barriers as { value: string[] }).value,
        ...extra,
      };
      const to = toSide.ok ? toSide.value : null;
      if (to) body.to_side_id = to;
      if (replyBy.ok && replyBy.value) body.reply_by = replyBy.value;
      if (inReplyTo.ok && inReplyTo.value) body.in_reply_to = inReplyTo.value;
      return good({ body, text: String(body.text), toSideId: to });
    }
  }
}

/**
 * Record one statement on a track. A correction (`supersedes_id`) replaces
 * the side's own earlier statement of the same thing: the same visit, the
 * outcome of the same offer, or the same barrier, offer, change, goal or
 * message.
 */
export async function recordCaseTrackEntry(
  db: Db,
  input: { userId: string; userEmail?: string; caseId: string; track: string; body: unknown },
): Promise<ServiceResult<{ entry_id: string }>> {
  if (!Object.hasOwn(TRACK_ROUTES, input.track)) return failure("not_found", "No such track statement.");
  const route = input.track as TrackRoute;
  const kind = TRACK_ROUTES[route];
  const raw = input.body;
  if (!isRecord(raw)) return failure("validation", "The statement needs a body.");
  const visibility = visibilityOf(raw.visibility);
  if (!visibility.ok) return failure("validation", visibility.message);
  const supersedes = optionalUuid(raw.supersedes_id, "supersedes_id");
  if (!supersedes.ok) return failure("validation", supersedes.message);
  const built = buildTrackBody(route, raw);
  if (!built.ok) return failure("validation", built.message);

  const seat = await requireMembership(db, input.userId, input.caseId);
  if (!seat.ok) return seat;
  if (!trackRouteAllowed(caseTypeOf(seat.data.case_type), route)) {
    return failure("validation", "This kind of case does not keep that track.");
  }
  if (built.value.toSideId) {
    const side = await db
      .from("nora_case_sides")
      .select("id")
      .eq("case_id", input.caseId)
      .eq("id", built.value.toSideId)
      .maybeSingle();
    if (side.error) return internalFailure(side.error);
    if (!side.data) return failure("validation", "to_side_id must be a side of this case.");
    if (built.value.toSideId === seat.data.side_id) return failure("validation", "It is addressed to another side.");
  }

  const { data, error } = await db.rpc("nora_add_case_track_entry", {
    p_case_id: input.caseId,
    p_user_id: input.userId,
    p_visibility: visibility.value,
    p_kind: kind,
    p_body: { text: built.value.text, ...built.value.body },
    p_supersedes_id: supersedes.value,
  });
  if (error) {
    return mapRefusal(error, {
      denied: failure("not_found", "A cited document is not on this case."),
      conflict: "That statement has already been corrected. Correct the newest one instead.",
      state: "The case is closed and takes no new entries.",
      invalid:
        "That statement does not fit: it may refer only to live records of this case your side can see (a shared statement only to shared ones), and a correction must be your side's statement of the same thing, with the same visibility.",
    });
  }
  if (typeof data !== "string") return internalFailure(new Error("nora_add_case_track_entry returned no id"));
  await auditCaseAction(db, {
    userId: input.userId,
    userEmail: input.userEmail,
    action: "case.track.recorded",
    title: seat.data.title,
    detail: {
      case_id: input.caseId,
      side_id: seat.data.side_id,
      entry_id: data,
      supersedes_id: supersedes.value,
      visibility: visibility.value,
      kind,
      count: Array.isArray(built.value.body.evidence) ? built.value.body.evidence.length : 0,
    },
  });
  return ok({ entry_id: data });
}
