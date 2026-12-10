// Derivation for phase 4 (docs/phase4-tracks.md): the visitation, permanency,
// barrier, assistance and communication tracks of a case.
//
// Every statement on a track is an ordinary entry (visit, visitation_change,
// permanency_goal, barrier, assistance, assistance_outcome, communication),
// written by one side and confirmed or disputed by the others. This file reads
// those entries as the reader may see them and computes the state of each
// track: whether visitation is suspended and for how long, which visits were
// missed and whose doing it was, the permanency goal and its history, whether
// a barrier is substantiated and addressed, what became of each offer of
// help, and which messages await a reply. It also reduces that state to the
// checks, conflicts, requests and collection items the jurisdiction pack's
// flag rules read, so track flags sit in the same list as every other flag.
//
// Nothing here is stored. Like cases.board.ts and cases.flags.ts it is pure
// (no database, no clock, no I/O): `asOf` is passed in.

import type {
  CaseItem,
  CaseRequest,
  ConflictCheck,
  FactValue,
  Role,
  TrackCheck,
} from "../../lib/jurisdictionPacks";
import { stancesOn, type DerivationContext } from "./cases.board";
import type { CaseBoard, EntryRow } from "./cases.requirements";
import type { CaseSideKind } from "./cases.shared";

// ---------------------------------------------------------------------------
// Value lists. migrations/20261210_06_nora_case_tracks.sql checks the same
// lists; noraCaseTracks.migration.test.ts keeps the two in step.
// ---------------------------------------------------------------------------

export const VISIT_STATUSES = ["held", "partly_held", "cancelled", "no_show"] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];
export const VISIT_CAUSES = [
  "parent",
  "agency",
  "provider",
  "placement",
  "child",
  "suspension",
  "court",
  "other",
] as const;
export type VisitCause = (typeof VISIT_CAUSES)[number];
/** Causes that are not the parent's doing and that the agency answers for. */
export const AGENCY_SIDE_CAUSES: ReadonlySet<string> = new Set(["agency", "provider", "placement"]);
export const VISIT_SUPERVISION = ["supervised", "semi_supervised", "unsupervised", "therapeutic"] as const;

export const VISITATION_CHANGES = ["suspended", "restricted", "expanded", "reinstated"] as const;
export type VisitationChange = (typeof VISITATION_CHANGES)[number];
export const VISITATION_AUTHORITIES = ["court_order", "agency_decision", "agreement", "other"] as const;
export type VisitationAuthority = (typeof VISITATION_AUTHORITIES)[number];

export const PERMANENCY_GOALS = [
  "reunification",
  "adoption",
  "guardianship",
  "relative_placement",
  "sustaining_care",
  "appla",
  "other",
] as const;
export type PermanencyGoal = (typeof PERMANENCY_GOALS)[number];
export const PERMANENCY_SOURCES = ["court_order", "permanency_plan", "case_plan", "staffing", "other"] as const;
export type PermanencySource = (typeof PERMANENCY_SOURCES)[number];

export const BARRIER_CATEGORIES = [
  "transportation",
  "housing",
  "employment",
  "cost",
  "health",
  "schedule",
  "distance",
  "language",
  "provider_availability",
  "communication",
  "documentation",
  "childcare",
  "other",
] as const;
export type BarrierCategory = (typeof BARRIER_CATEGORIES)[number];
export const BARRIER_STATUSES = ["open", "resolved"] as const;
export type BarrierStatus = (typeof BARRIER_STATUSES)[number];

export const ASSISTANCE_CATEGORIES = [
  "referral",
  "transportation",
  "payment",
  "voucher",
  "housing",
  "scheduling",
  "interpreter",
  "childcare",
  "documentation",
  "other",
] as const;
export type AssistanceCategory = (typeof ASSISTANCE_CATEGORIES)[number];
export const ASSISTANCE_OUTCOMES = ["accepted", "declined", "provided", "not_provided", "unusable"] as const;
export type AssistanceOutcome = (typeof ASSISTANCE_OUTCOMES)[number];
const RESPONSE_OUTCOMES: ReadonlySet<string> = new Set(["accepted", "declined"]);

export const COMMUNICATION_CHANNELS = [
  "email",
  "phone",
  "text",
  "letter",
  "in_person",
  "portal",
  "voicemail",
  "filing",
  "other",
] as const;
export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];

export const TRACK_ENTRY_KINDS = [
  "visit",
  "visitation_change",
  "permanency_goal",
  "barrier",
  "assistance",
  "assistance_outcome",
  "communication",
] as const;
export type TrackEntryKind = (typeof TRACK_ENTRY_KINDS)[number];

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** What every statement on a track carries. */
export type TrackStatement = {
  entry_id: string;
  /** The first entry of its correction chain: the stable id of the thing. */
  root_id: string;
  side_id: string;
  visibility: "shared" | "side";
  created_at: string;
  /** Each other side's latest confirm or dispute, by side id. */
  stances: Record<string, "confirm" | "dispute">;
  evidence_count: number;
  detail: string | null;
};

export type VisitStatement = TrackStatement & {
  status: VisitStatus;
  cause: VisitCause | null;
  minutes_scheduled: number | null;
  minutes_held: number | null;
  supervision: string | null;
  requirement_id: string | null;
};

export type VisitView = {
  visit_key: string;
  on: string;
  /** Each side's latest shared statement of this visit. */
  statements: VisitStatement[];
  /** The statement the totals use: a court side's, else the latest. */
  chosen: VisitStatement | null;
  /** Sides disagree on what happened, or one disputes another's statement. */
  conflict: boolean;
};

export type VisitTotals = {
  recorded: number;
  held: number;
  partly_held: number;
  missed_parent: number;
  /** Not held for the agency's, a provider's or the placement's reasons. */
  missed_agency_side: number;
  missed_other: number;
  disputed: number;
  minutes_held: number;
};

export type VisitationChangeView = TrackStatement & {
  change: VisitationChange;
  effective_on: string;
  ends_on: string | null;
  reason: string | null;
  authority: VisitationAuthority;
  order_id: string | null;
  notice_given_on: string | null;
  disputed: boolean;
};

export type Suspension = {
  /** Root id of the change that began it. */
  id: string;
  entry_id: string;
  started_on: string;
  ended_on: string | null;
  in_effect: boolean;
  days: number;
  reason: string | null;
  authority: VisitationAuthority;
  order_id: string | null;
  notice_given_on: string | null;
};

export type GoalView = TrackStatement & {
  goal: PermanencyGoal;
  concurrent_goal: PermanencyGoal | null;
  set_on: string;
  source: PermanencySource;
  order_id: string | null;
};

export type BarrierView = TrackStatement & {
  category: BarrierCategory;
  text: string;
  raised_on: string;
  status: BarrierStatus;
  requirement_ids: string[];
  assistance_needed: string | null;
  /**
   * confirmed: another side confirmed it, or a court side raised it;
   * evidenced: it cites a document and nobody disputes it;
   * asserted: neither; disputed: another side disputes it.
   */
  substantiation: "confirmed" | "evidenced" | "asserted" | "disputed";
  /** Root ids of shared offers of help that name this barrier. */
  assistance_ids: string[];
  /** Help naming it was provided, or the help offered was declined. */
  addressed: boolean;
  days_open: number;
};

export type OutcomeStatement = TrackStatement & {
  outcome: AssistanceOutcome;
  on: string;
  reason: string | null;
};

export type AssistanceView = TrackStatement & {
  category: AssistanceCategory;
  text: string;
  offered_on: string;
  to_side_id: string | null;
  barrier_ids: string[];
  requirement_ids: string[];
  offer: "confirmed" | "disputed" | "unanswered";
  /** Each side's latest shared outcome, per kind of outcome. */
  outcomes: OutcomeStatement[];
  outcome_drafts: OutcomeStatement[];
  response: "accepted" | "declined" | null;
  delivery: "provided" | "not_provided" | "unusable" | null;
  accepted_on: string | null;
  conflict: boolean;
};

export type CommunicationView = TrackStatement & {
  channel: CommunicationChannel;
  sent_on: string;
  to_side_id: string | null;
  subject: string;
  text: string;
  reply_requested: boolean;
  reply_by: string | null;
  in_reply_to: string | null;
  requirement_ids: string[];
  barrier_ids: string[];
  /** Root ids of replies from another side. */
  replies: string[];
  replied_on: string | null;
  disputed: boolean;
};

export type CaseTracks = {
  as_of: string;
  visitation: {
    /** As of the evaluation date. */
    status: "active" | "suspended" | "restricted" | "not_recorded";
    window_days: number;
    visits: VisitView[];
    visit_drafts: VisitStatement[];
    totals: VisitTotals;
    /** The same counts, for visits in the last `window_days` days. */
    window: VisitTotals;
    changes: VisitationChangeView[];
    change_drafts: VisitationChangeView[];
    suspensions: Suspension[];
    /** Per visitation requirement, the visits recorded against it. */
    by_requirement: Array<{ requirement_id: string; action: string; totals: VisitTotals }>;
  };
  permanency: {
    current: GoalView | null;
    history: GoalView[];
    drafts: GoalView[];
    conflict: boolean;
    goal_changed_without_order: boolean;
    out_of_home: boolean | null;
    removed_on: string | null;
    /** Days and months out of home in the 22 months before as_of. */
    days_in_care_last_22_months: number | null;
    months_in_care_last_22_months: number | null;
    /**
     * The first date on which the child has been out of home for 15 of the
     * most recent 22 months (42 U.S.C. § 675(5)(E)), if the record shows it
     * has happened or will while the child stays out of home. Informational.
     */
    fifteen_of_22_on: string | null;
    conditions_for_return: Array<{ requirement_id: string; action: string; reached: string | null; done: boolean }>;
  };
  barriers: BarrierView[];
  barrier_drafts: BarrierView[];
  assistance: AssistanceView[];
  assistance_drafts: AssistanceView[];
  communications: CommunicationView[];
  communication_drafts: CommunicationView[];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SETTLED = new Set(["confirmed", "verified", "not_applicable"]);

type Body = Record<string, unknown>;

const str = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
const date = (value: unknown): string | null => (typeof value === "string" && ISO_DATE.test(value) ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : null;
}

function byCreated<T extends { created_at: string }>(a: T, b: T): number {
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
}

function toDay(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
}

function fromDay(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). */
export function daysFrom(a: string, b: string): number {
  return toDay(b) - toDay(a);
}

function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

const OWNER_OF: Record<CaseSideKind, Role> = { parent: "parent", agency: "agency", court: "court", child: "any" };

function short(text: string, max = 100): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function hasDispute(statement: { stances: Record<string, string> }): boolean {
  return Object.values(statement.stances).includes("dispute");
}

/** Group statements by value, for a conflict's evidence. */
function valueGroups(statements: Array<{ value: unknown; side_id: string }>) {
  const groups: Array<{ value: unknown; sideIds: string[] }> = [];
  for (const s of statements) {
    const group = groups.find((g) => JSON.stringify(g.value) === JSON.stringify(s.value));
    if (group) group.sideIds.push(s.side_id);
    else groups.push({ value: s.value, sideIds: [s.side_id] });
  }
  return groups;
}

/** Latest by a date field, then by creation. */
function latestBy<T extends { created_at: string }>(list: T[], key: (t: T) => string): T | undefined {
  return [...list].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : byCreated(a, b))).at(-1);
}

function latestPerSide<T extends { side_id: string; created_at: string }>(list: T[], key: (t: T) => string): T[] {
  const bySide = new Map<string, T[]>();
  for (const s of list) bySide.set(s.side_id, [...(bySide.get(s.side_id) ?? []), s]);
  return [...bySide.values()].map((l) => latestBy(l, key)!).sort(byCreated);
}

type Chains = {
  /** Root of the correction chain an entry belongs to. */
  rootOf: (entryId: string) => string;
};

function chains(ctx: DerivationContext): Chains {
  const cache = new Map<string, string>();
  const rootOf = (entryId: string): string => {
    const cached = cache.get(entryId);
    if (cached) return cached;
    let id = entryId;
    const seen = new Set<string>();
    for (;;) {
      const prior = ctx.entries.get(id)?.supersedes_id;
      if (!prior || !ctx.entries.has(prior) || seen.has(prior)) break;
      seen.add(id);
      id = prior;
    }
    cache.set(entryId, id);
    return id;
  };
  return { rootOf };
}

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

export type TrackInput = {
  ctx: DerivationContext;
  entries: EntryRow[];
  board: CaseBoard;
  readerSideId: string;
  asOf: string;
  /** Case facts the evaluation uses (stated or derived): removedOn, outOfHomePlacement. */
  facts: Record<string, FactValue>;
  /** Items of the pack's placementChanges collection, if it has one. */
  placementChanges: CaseItem[];
  visitWindowDays: number;
};

function emptyTotals(): VisitTotals {
  return {
    recorded: 0,
    held: 0,
    partly_held: 0,
    missed_parent: 0,
    missed_agency_side: 0,
    missed_other: 0,
    disputed: 0,
    minutes_held: 0,
  };
}

function tally(visits: VisitView[]): VisitTotals {
  const t = emptyTotals();
  for (const visit of visits) {
    t.recorded += 1;
    if (visit.conflict || !visit.chosen) {
      t.disputed += 1;
      continue;
    }
    const v = visit.chosen;
    if (v.status === "held") t.held += 1;
    else if (v.status === "partly_held") t.partly_held += 1;
    else if (v.cause === "parent") t.missed_parent += 1;
    else if (v.cause && AGENCY_SIDE_CAUSES.has(v.cause)) t.missed_agency_side += 1;
    else t.missed_other += 1;
    if (v.status === "held" || v.status === "partly_held") t.minutes_held += v.minutes_held ?? v.minutes_scheduled ?? 0;
  }
  return t;
}

/** Days out of home, per day number, from removal and placement changes. */
function careEpisodes(removedOn: string | null, changes: CaseItem[]): Array<[number, number | null]> {
  const events = changes
    .map((c) => ({ on: date(c.on), kind: str(c.kind) }))
    .filter((c): c is { on: string; kind: string } => Boolean(c.on && c.kind))
    .sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  const episodes: Array<[number, number | null]> = [];
  let open: number | null = removedOn ? toDay(removedOn) : null;
  for (const e of events) {
    if (e.kind === "out_to_in" && open !== null) {
      episodes.push([open, toDay(e.on)]);
      open = null;
    } else if (e.kind === "in_to_out" && open === null) {
      open = toDay(e.on);
    }
  }
  if (open !== null) episodes.push([open, null]);
  return episodes;
}

function daysInCare(episodes: Array<[number, number | null]>, from: number, to: number): number {
  let total = 0;
  for (const [start, end] of episodes) {
    const a = Math.max(start, from);
    const b = Math.min(end ?? Number.POSITIVE_INFINITY, to);
    if (b > a) total += b - a;
  }
  return total;
}

export function deriveTracks(input: TrackInput): CaseTracks {
  const { ctx, readerSideId, asOf } = input;
  const { rootOf } = chains(ctx);
  const isLive = (e: EntryRow) => !e.withdrawn_at && !ctx.superseded.has(e.id);
  const sideKind = (sideId: string) => ctx.sides.get(sideId)?.kind;

  const base = (e: EntryRow): TrackStatement => {
    const body = e.body as Body;
    return {
      entry_id: e.id,
      root_id: rootOf(e.id),
      side_id: e.side_id,
      visibility: e.visibility,
      created_at: e.created_at,
      stances: Object.fromEntries(stancesOn(ctx, e.id)),
      evidence_count: Array.isArray(body.evidence) ? body.evidence.length : 0,
      detail: str(body.detail),
    };
  };

  // Live entries of one kind, split into shared and the reader's drafts.
  const live = (kind: string, structured = false) => {
    const shared: EntryRow[] = [];
    const drafts: EntryRow[] = [];
    for (const e of input.entries) {
      if (e.kind !== kind || !isLive(e)) continue;
      if (structured && !("category" in (e.body as Body))) continue;
      if (e.visibility === "shared") shared.push(e);
      else if (e.side_id === readerSideId) drafts.push(e);
    }
    return { shared, drafts };
  };

  // ---- Visits --------------------------------------------------------------
  const visitOf = (e: EntryRow): VisitStatement | null => {
    const b = e.body as Body;
    const status = oneOf(VISIT_STATUSES, b.status);
    if (!status || !date(b.on)) return null;
    return {
      ...base(e),
      status,
      cause: oneOf(VISIT_CAUSES, b.cause),
      minutes_scheduled: num(b.minutes_scheduled),
      minutes_held: num(b.minutes_held),
      supervision: str(b.supervision),
      requirement_id: str(b.requirement_id),
    };
  };
  const visitRows = live("visit");
  const byKey = new Map<string, { on: string; list: VisitStatement[] }>();
  for (const e of visitRows.shared) {
    const v = visitOf(e);
    const key = str((e.body as Body).visit_key);
    if (!v || !key) continue;
    const slot = byKey.get(key) ?? { on: date((e.body as Body).on)!, list: [] };
    slot.list.push(v);
    byKey.set(key, slot);
  }
  const visits: VisitView[] = [...byKey.entries()]
    .map(([visit_key, { on, list }]) => {
      const statements = latestPerSide(list, () => "");
      const court = statements.filter((s) => sideKind(s.side_id) === "court").at(-1);
      const conflict =
        valueGroups(statements.map((s) => ({ side_id: s.side_id, value: [s.status, s.status === "held" ? null : s.cause] })))
          .length > 1 || statements.some(hasDispute);
      return { visit_key, on, statements, chosen: court ?? statements.at(-1) ?? null, conflict };
    })
    .sort((a, b) => (a.visit_key < b.visit_key ? -1 : a.visit_key > b.visit_key ? 1 : 0));
  const windowStart = toDay(asOf) - input.visitWindowDays;
  const inWindow = visits.filter((v) => toDay(v.on) > windowStart && toDay(v.on) <= toDay(asOf));
  const visitationRequirements = input.board.requirements.filter(
    (r) => r.category === "visitation" && r.status === "live" && r.terms.visibility === "shared",
  );
  const byRequirement = visitationRequirements.map((r) => ({
    requirement_id: r.id,
    action: r.terms.body.action,
    totals: tally(
      visits.filter((v) => v.statements.some((s) => s.requirement_id === r.id)),
    ),
  }));

  // ---- Visitation changes and suspensions ----------------------------------
  const changeOf = (e: EntryRow): VisitationChangeView | null => {
    const b = e.body as Body;
    const change = oneOf(VISITATION_CHANGES, b.change);
    const effective = date(b.effective_on);
    const authority = oneOf(VISITATION_AUTHORITIES, b.authority);
    if (!change || !effective || !authority) return null;
    const statement = base(e);
    return {
      ...statement,
      change,
      effective_on: effective,
      ends_on: date(b.ends_on),
      reason: str(b.reason),
      authority,
      order_id: str(b.order_id),
      notice_given_on: date(b.notice_given_on),
      disputed: hasDispute(statement),
    };
  };
  const changeRows = live("visitation_change");
  const changes = changeRows.shared
    .map(changeOf)
    .filter((c): c is VisitationChangeView => c !== null)
    .sort((a, b) => (a.effective_on < b.effective_on ? -1 : a.effective_on > b.effective_on ? 1 : byCreated(a, b)));
  const suspensions: Suspension[] = [];
  for (const [index, c] of changes.entries()) {
    if (c.change !== "suspended") continue;
    // Already inside an earlier suspension that has not ended: same episode.
    const open = suspensions.at(-1);
    if (open && (open.ended_on === null || open.ended_on > c.effective_on)) continue;
    const resumed = changes
      .slice(index + 1)
      .find((n) => (n.change === "reinstated" || n.change === "expanded") && n.effective_on >= c.effective_on);
    const ends = [resumed?.effective_on, c.ends_on].filter((d): d is string => Boolean(d)).sort()[0] ?? null;
    const started = c.effective_on;
    const until = ends && ends < asOf ? ends : asOf;
    suspensions.push({
      id: c.root_id,
      entry_id: c.entry_id,
      started_on: started,
      ended_on: ends,
      in_effect: started <= asOf && (ends === null || ends > asOf),
      days: Math.max(0, daysFrom(started, until)),
      reason: c.reason,
      authority: c.authority,
      order_id: c.order_id,
      notice_given_on: c.notice_given_on,
    });
  }
  const lastChange = changes.filter((c) => c.effective_on <= asOf).at(-1);
  const status: CaseTracks["visitation"]["status"] = suspensions.some((s) => s.in_effect)
    ? "suspended"
    : !lastChange
      ? visits.length > 0
        ? "active"
        : "not_recorded"
      : lastChange.change === "restricted"
        ? "restricted"
        : lastChange.change === "suspended"
          ? "active" // a suspension that has ended
          : "active";

  // ---- Permanency ----------------------------------------------------------
  const goalOf = (e: EntryRow): GoalView | null => {
    const b = e.body as Body;
    const goal = oneOf(PERMANENCY_GOALS, b.goal);
    const setOn = date(b.set_on);
    const source = oneOf(PERMANENCY_SOURCES, b.source);
    if (!goal || !setOn || !source) return null;
    return {
      ...base(e),
      goal,
      concurrent_goal: oneOf(PERMANENCY_GOALS, b.concurrent_goal),
      set_on: setOn,
      source,
      order_id: str(b.order_id),
    };
  };
  const goalRows = live("permanency_goal");
  const history = goalRows.shared
    .map(goalOf)
    .filter((g): g is GoalView => g !== null)
    .sort((a, b) => (a.set_on < b.set_on ? -1 : a.set_on > b.set_on ? 1 : byCreated(a, b)));
  const perSide = latestPerSide(history, (g) => g.set_on);
  const newest = perSide.length ? perSide.map((g) => g.set_on).sort().at(-1)! : null;
  const atNewest = perSide.filter((g) => g.set_on === newest);
  const current =
    atNewest.filter((g) => sideKind(g.side_id) === "court").at(-1) ?? atNewest.at(-1) ?? null;
  const goalConflict =
    valueGroups(perSide.map((g) => ({ side_id: g.side_id, value: [g.goal, g.concurrent_goal] }))).length > 1 ||
    perSide.some(hasDispute);
  const earlier = current ? history.filter((g) => g.set_on < current.set_on && g.goal !== current.goal) : [];
  const goalChangedWithoutOrder = Boolean(
    current && earlier.length > 0 && current.source !== "court_order" && !current.order_id,
  );

  const removedOn = date(input.facts.removedOn);
  const episodes = careEpisodes(removedOn, input.placementChanges);
  const lastEpisode = episodes.at(-1);
  const outOfHome =
    typeof input.facts.outOfHomePlacement === "boolean"
      ? input.facts.outOfHomePlacement
      : removedOn
        ? Boolean(lastEpisode && (lastEpisode[1] === null || lastEpisode[1] > toDay(asOf)))
        : null;
  let daysIn22: number | null = null;
  let fifteenOn: string | null = null;
  if (removedOn) {
    const window = (day: number) => daysInCare(episodes, toDay(addMonths(fromDay(day), -22)), day);
    daysIn22 = window(toDay(asOf));
    // 15 months counted as the days from a date to the same date 15 months on.
    const start = episodes[0]?.[0] ?? toDay(removedOn);
    const horizon = toDay(asOf) + (outOfHome ? 700 : 0);
    for (let day = start; day <= horizon; day += 1) {
      const fromD = fromDay(day);
      const need = toDay(fromD) - toDay(addMonths(fromD, -15));
      if (window(day) >= need) {
        fifteenOn = fromD;
        break;
      }
    }
  }

  const conditions = input.board.requirements
    .filter((r) => r.category === "condition_for_return" && r.status === "live" && r.terms.visibility === "shared")
    .map((r) => {
      const state = (stage: string) => r.stages.find((c) => c.stage === stage)?.state ?? "open";
      return {
        requirement_id: r.id,
        action: r.terms.body.action,
        reached: r.reached,
        done: SETTLED.has(state("completed")) || SETTLED.has(state("verified")),
      };
    });

  // ---- Assistance (before barriers: a barrier is addressed by its help) -----
  const outcomeOf = (e: EntryRow): (OutcomeStatement & { assistance_root: string }) | null => {
    const b = e.body as Body;
    const outcome = oneOf(ASSISTANCE_OUTCOMES, b.outcome);
    const on = date(b.on);
    const target = str(b.assistance_id);
    if (!outcome || !on || !target) return null;
    return { ...base(e), outcome, on, reason: str(b.reason), assistance_root: rootOf(target) };
  };
  const outcomeRows = live("assistance_outcome");
  const outcomes = outcomeRows.shared.map(outcomeOf).filter((o): o is NonNullable<typeof o> => o !== null);
  const outcomeDrafts = outcomeRows.drafts.map(outcomeOf).filter((o): o is NonNullable<typeof o> => o !== null);

  const assistanceOf = (e: EntryRow): AssistanceView | null => {
    const b = e.body as Body;
    const category = oneOf(ASSISTANCE_CATEGORIES, b.category);
    const offered = date(b.offered_on);
    if (!category || !offered) return null;
    const statement = base(e);
    const mine = outcomes.filter((o) => o.assistance_root === statement.root_id);
    const pick = (group: "response" | "delivery") => {
      const list = mine.filter((o) => RESPONSE_OUTCOMES.has(o.outcome) === (group === "response"));
      const latest = latestPerSide(list, (o) => o.on);
      const court = latest.filter((o) => sideKind(o.side_id) === "court").at(-1);
      const chosen = court ?? latestBy(latest, (o) => o.on);
      const conflict =
        valueGroups(latest.map((o) => ({ side_id: o.side_id, value: o.outcome }))).length > 1 || latest.some(hasDispute);
      return { latest, chosen, conflict };
    };
    const response = pick("response");
    const delivery = pick("delivery");
    const stances = Object.values(statement.stances);
    const strip = ({ assistance_root: _r, ...o }: OutcomeStatement & { assistance_root: string }) => o;
    const provided = delivery.chosen?.outcome === "provided" && !delivery.conflict;
    const accepted = response.chosen?.outcome === "accepted" || provided;
    return {
      ...statement,
      category,
      text: str(b.text) ?? "",
      offered_on: offered,
      to_side_id: str(b.to_side_id),
      barrier_ids: [...new Set(strings(b.barrier_ids).map(rootOf))],
      requirement_ids: strings(b.requirement_ids),
      offer: stances.includes("dispute") ? "disputed" : stances.includes("confirm") ? "confirmed" : "unanswered",
      outcomes: [...response.latest, ...delivery.latest].sort(byCreated).map(strip),
      outcome_drafts: outcomeDrafts.filter((o) => o.assistance_root === statement.root_id).map(strip),
      response: (response.chosen?.outcome as AssistanceView["response"]) ?? null,
      delivery: (delivery.chosen?.outcome as AssistanceView["delivery"]) ?? null,
      accepted_on: accepted
        ? ((response.chosen?.outcome === "accepted" ? response.chosen.on : null) ?? delivery.chosen?.on ?? null)
        : null,
      conflict: response.conflict || delivery.conflict,
    };
  };
  const assistanceRows = live("assistance", true);
  const assistance = assistanceRows.shared
    .map(assistanceOf)
    .filter((a): a is AssistanceView => a !== null)
    .sort((a, b) => (a.offered_on < b.offered_on ? -1 : a.offered_on > b.offered_on ? 1 : byCreated(a, b)));
  const assistanceDrafts = assistanceRows.drafts.map(assistanceOf).filter((a): a is AssistanceView => a !== null);

  // ---- Barriers --------------------------------------------------------------
  const barrierOf = (e: EntryRow, offers: AssistanceView[]): BarrierView | null => {
    const b = e.body as Body;
    const category = oneOf(BARRIER_CATEGORIES, b.category);
    const raised = date(b.raised_on);
    const barrierStatus = oneOf(BARRIER_STATUSES, b.status);
    if (!category || !raised || !barrierStatus) return null;
    const statement = base(e);
    const stances = Object.values(statement.stances);
    const help = offers.filter((a) => a.barrier_ids.includes(statement.root_id));
    return {
      ...statement,
      category,
      text: str(b.text) ?? "",
      raised_on: raised,
      status: barrierStatus,
      requirement_ids: strings(b.requirement_ids),
      assistance_needed: str(b.assistance_needed),
      substantiation: stances.includes("dispute")
        ? "disputed"
        : stances.includes("confirm") || sideKind(e.side_id) === "court"
          ? "confirmed"
          : statement.evidence_count > 0
            ? "evidenced"
            : "asserted",
      assistance_ids: help.map((a) => a.root_id),
      addressed: help.some((a) => (a.delivery === "provided" && !a.conflict) || a.response === "declined"),
      days_open: Math.max(0, daysFrom(raised, asOf)),
    };
  };
  const barrierRows = live("barrier", true);
  const barriers = barrierRows.shared
    .map((e) => barrierOf(e, assistance))
    .filter((b): b is BarrierView => b !== null)
    .sort((a, b) => (a.raised_on < b.raised_on ? -1 : a.raised_on > b.raised_on ? 1 : byCreated(a, b)));
  const barrierDrafts = barrierRows.drafts
    .map((e) => barrierOf(e, [...assistance, ...assistanceDrafts]))
    .filter((b): b is BarrierView => b !== null);

  // ---- Communications --------------------------------------------------------
  const communicationOf = (e: EntryRow): CommunicationView | null => {
    const b = e.body as Body;
    const channel = oneOf(COMMUNICATION_CHANNELS, b.channel);
    const sent = date(b.sent_on);
    const subject = str(b.subject);
    if (!channel || !sent || !subject) return null;
    const statement = base(e);
    return {
      ...statement,
      channel,
      sent_on: sent,
      to_side_id: str(b.to_side_id),
      subject,
      text: str(b.text) ?? "",
      // A date to reply by asks for a reply.
      reply_requested: b.reply_requested === true || date(b.reply_by) !== null,
      reply_by: date(b.reply_by),
      in_reply_to: str(b.in_reply_to) ? rootOf(b.in_reply_to as string) : null,
      requirement_ids: strings(b.requirement_ids),
      barrier_ids: [...new Set(strings(b.barrier_ids).map(rootOf))],
      replies: [],
      replied_on: null,
      disputed: hasDispute(statement),
    };
  };
  const communicationRows = live("communication");
  const communications = communicationRows.shared
    .map(communicationOf)
    .filter((c): c is CommunicationView => c !== null)
    .sort((a, b) => (a.sent_on < b.sent_on ? -1 : a.sent_on > b.sent_on ? 1 : byCreated(a, b)));
  for (const c of communications) {
    const replies = communications.filter((r) => r.in_reply_to === c.root_id && r.side_id !== c.side_id);
    c.replies = replies.map((r) => r.root_id);
    c.replied_on = replies.map((r) => r.sent_on).sort()[0] ?? null;
  }
  const communicationDrafts = communicationRows.drafts
    .map(communicationOf)
    .filter((c): c is CommunicationView => c !== null);

  return {
    as_of: asOf,
    visitation: {
      status,
      window_days: input.visitWindowDays,
      visits,
      visit_drafts: visitRows.drafts.map(visitOf).filter((v): v is VisitStatement => v !== null),
      totals: tally(visits),
      window: tally(inWindow),
      changes,
      change_drafts: changeRows.drafts.map(changeOf).filter((c): c is VisitationChangeView => c !== null),
      suspensions,
      by_requirement: byRequirement,
    },
    permanency: {
      current,
      history,
      drafts: goalRows.drafts.map(goalOf).filter((g): g is GoalView => g !== null),
      conflict: goalConflict,
      goal_changed_without_order: goalChangedWithoutOrder,
      out_of_home: outOfHome,
      removed_on: removedOn,
      days_in_care_last_22_months: daysIn22,
      months_in_care_last_22_months: daysIn22 === null ? null : Math.round((daysIn22 / (365.25 / 12)) * 10) / 10,
      fifteen_of_22_on: fifteenOn,
      conditions_for_return: conditions,
    },
    barriers,
    barrier_drafts: barrierDrafts,
    assistance,
    assistance_drafts: assistanceDrafts,
    communications,
    communication_drafts: communicationDrafts,
  };
}

// ---------------------------------------------------------------------------
// What the flag rules read
// ---------------------------------------------------------------------------

export type TrackFlagInput = {
  checks: TrackCheck[];
  conflicts: ConflictCheck[];
  requests: CaseRequest[];
  /** Collection items drawn from tracks, by collection name. */
  items: Record<string, CaseItem[]>;
};

/**
 * Reduce the tracks to what the pack's flag rules read. Only shared statements
 * count: the views above already leave drafts out of everything but the
 * reader's own lists.
 */
export function trackFlagInput(input: {
  tracks: CaseTracks;
  board: CaseBoard;
  /** Pack collections that draw their items from a track, by name. */
  trackCollections: Array<{ name: string; track: "visitation" }>;
}): TrackFlagInput {
  const { tracks, board } = input;
  const kindOf = new Map(board.sides.map((s) => [s.id, s.kind]));
  const roleOf = (sideId: string | null | undefined): Role =>
    sideId ? (OWNER_OF[kindOf.get(sideId) ?? "child"] ?? "any") : "any";
  const otherSide = (sideId: string): Role => {
    const kind = kindOf.get(sideId);
    return kind === "parent" ? "agency" : kind === "agency" ? "parent" : "any";
  };
  const asOf = tracks.as_of;
  const checks: TrackCheck[] = [];
  const conflicts: ConflictCheck[] = [];
  const requests: CaseRequest[] = [];

  // Visitation.
  for (const s of tracks.visitation.suspensions) {
    if (!s.in_effect) continue;
    checks.push({
      subject: "suspension",
      id: s.id,
      title: `visitation suspended since ${s.started_on}`,
      owner: "agency",
      values: {
        inEffect: s.in_effect,
        hasOrder: s.order_id !== null,
        noticeRecorded: s.notice_given_on !== null,
        days: s.days,
      },
      evidence: { entryId: s.entry_id, authority: s.authority },
    });
  }
  const w = tracks.visitation.window;
  if (w.recorded > 0) {
    checks.push({
      subject: "visitation",
      id: "visits",
      title: `${w.missed_agency_side} of ${w.recorded} in the last ${tracks.visitation.window_days} days`,
      owner: "agency",
      values: { missedByOthers: w.missed_agency_side, missedByParent: w.missed_parent, held: w.held + w.partly_held },
    });
  }
  for (const v of tracks.visitation.visits) {
    if (!v.conflict) continue;
    conflicts.push({
      subject: "visit",
      id: v.visit_key,
      title: `what happened at the visit on ${v.on}`,
      values: valueGroups(v.statements.map((s) => ({ side_id: s.side_id, value: s.status === "held" ? s.status : `${s.status} (${s.cause ?? "no cause"})` }))),
      entryIds: v.statements.map((s) => s.entry_id),
    });
  }
  for (const c of tracks.visitation.changes) {
    if (!c.disputed) continue;
    conflicts.push({
      subject: "visitation_change",
      id: c.root_id,
      title: `visitation ${c.change} from ${c.effective_on}`,
      values: [{ value: c.change, sideIds: [c.side_id] }],
      entryIds: [c.entry_id],
    });
  }

  // Permanency.
  const p = tracks.permanency;
  checks.push({
    subject: "permanency",
    id: "goal",
    title: p.current ? `current goal ${p.current.goal.replace(/_/g, " ")}` : "child placed outside the home",
    owner: "agency",
    values: {
      outOfHome: p.out_of_home === true,
      hasGoal: p.current !== null,
      goalChangedWithoutOrder: p.goal_changed_without_order,
    },
  });
  if (p.conflict) {
    const perSide = new Map<string, GoalView>();
    for (const g of p.history) perSide.set(g.side_id, g);
    conflicts.push({
      subject: "permanency_goal",
      id: "current",
      title: "the permanency goal",
      values: valueGroups([...perSide.values()].map((g) => ({ side_id: g.side_id, value: g.goal }))),
      entryIds: [...perSide.values()].map((g) => g.entry_id),
    });
  }

  // Barriers and feasibility.
  const blocking = (b: BarrierView) =>
    b.status === "open" && (b.substantiation === "confirmed" || b.substantiation === "evidenced") && !b.addressed;
  for (const b of tracks.barriers) {
    if (b.status === "open") {
      checks.push({
        subject: "barrier",
        id: b.root_id,
        title: `${b.category.replace(/_/g, " ")}: ${short(b.text)}`,
        owner: otherSide(b.side_id),
        values: {
          open: true,
          assistanceOffered: b.assistance_ids.length > 0,
          daysOpen: b.days_open,
          substantiated: b.substantiation === "confirmed" || b.substantiation === "evidenced",
        },
        evidence: { entryId: b.entry_id, raisedOn: b.raised_on, substantiation: b.substantiation },
      });
    }
    if (b.substantiation === "disputed") {
      conflicts.push({
        subject: "barrier",
        id: b.root_id,
        title: `whether the barrier stands: ${short(b.text, 80)}`,
        values: [{ value: "barrier", sideIds: [b.side_id] }],
        entryIds: [b.entry_id],
      });
    }
  }
  for (const r of board.requirements) {
    if (r.status !== "live" || r.terms.visibility !== "shared") continue;
    const open = tracks.barriers.filter((b) => b.status === "open" && b.requirement_ids.includes(r.id));
    if (open.length === 0) continue;
    const state = (stage: string) => r.stages.find((c) => c.stage === stage)?.state ?? "open";
    const blockers = open.filter(blocking);
    checks.push({
      subject: "feasibility",
      id: r.id,
      title: short(r.terms.body.action, 120),
      owner: "any",
      values: {
        done: SETTLED.has(state("completed")) || SETTLED.has(state("verified")),
        blockingCount: blockers.length,
        openBarrierCount: open.length,
      },
      evidence: { barrierIds: blockers.map((b) => b.root_id) },
    });
  }

  // Assistance.
  for (const a of tracks.assistance) {
    checks.push({
      subject: "assistance",
      id: a.root_id,
      title: `${a.category.replace(/_/g, " ")}: ${short(a.text)}`,
      owner: roleOf(a.side_id),
      values: {
        accepted: a.accepted_on !== null,
        provided: a.delivery === "provided" && !a.conflict,
        daysSinceAccepted: a.accepted_on ? Math.max(0, daysFrom(a.accepted_on, asOf)) : 0,
      },
      evidence: { entryId: a.entry_id, offeredOn: a.offered_on, response: a.response, delivery: a.delivery },
    });
    if (a.conflict || a.offer === "disputed") {
      conflicts.push({
        subject: "assistance",
        id: a.root_id,
        title: `what became of the offer: ${short(a.text, 80)}`,
        values: a.outcomes.length
          ? valueGroups(a.outcomes.map((o) => ({ side_id: o.side_id, value: o.outcome })))
          : [{ value: "offered", sideIds: [a.side_id] }],
        entryIds: [a.entry_id, ...a.outcomes.map((o) => o.entry_id)],
      });
    }
  }

  // Communications.
  for (const c of tracks.communications) {
    if (c.reply_requested) {
      requests.push({
        id: c.root_id,
        title: `Reply to "${short(c.subject, 120)}"`,
        sentOn: c.sent_on,
        respondedOn: c.replied_on,
        owner: roleOf(c.to_side_id),
      });
    }
    if (c.reply_by) {
      checks.push({
        subject: "communication",
        id: c.root_id,
        title: short(c.subject, 120),
        owner: roleOf(c.to_side_id),
        values: {
          replied: c.replied_on !== null,
          hasReplyBy: true,
          daysPastReplyBy: daysFrom(c.reply_by, asOf),
        },
        evidence: { replyBy: c.reply_by, sentOn: c.sent_on },
      });
    }
    if (c.disputed) {
      conflicts.push({
        subject: "communication",
        id: c.root_id,
        title: `the message "${short(c.subject, 80)}"`,
        values: [{ value: c.subject, sideIds: [c.side_id] }],
        entryIds: [c.entry_id],
      });
    }
  }

  const items: Record<string, CaseItem[]> = {};
  for (const { name, track } of input.trackCollections) {
    if (track !== "visitation") continue;
    items[name] = tracks.visitation.suspensions.map((s) => ({
      key: s.id,
      title: `Suspension from ${s.started_on}`,
      startedOn: s.started_on,
      days: s.days,
    }));
  }
  return { checks, conflicts, requests, items };
}
