// Scoring for phase 6 (docs/phase6-reports-scoring.md).
//
// A score is arithmetic over the shared record, nothing more: for each item
// the case's jurisdiction pack defines, count the things it measures, count
// how many of them meet the measure, and list every one of them so a reader
// can check the count against the record. Disputed things are counted in
// neither, and things whose deadline has not passed are pending: the score
// never settles a dispute or anticipates a deadline.
//
// Which items exist, their weights, and the published standard each is
// pegged to are pack data (`scoring` in pack.json). The measures themselves
// are code, because each reads a different part of the record.
//
// Pure (no database, no clock, no I/O): `asOf` is passed in. Reads only
// shared statements; a side's private drafts never reach a score.

import type {
  ApplicableDocument,
  ScoreMeasure,
  ScoreSubject,
  ScoringDefinition,
  ScoringItemDefinition,
} from "../../lib/jurisdictionPacks";
import { daysFrom, AGENCY_SIDE_CAUSES, type CaseTracks } from "./cases.tracks";
import type { CaseBoard, CaseRequirement, RequirementBasis } from "./cases.requirements";
import type { StageState } from "./cases.board";

/** One thing an item counted, or set aside. */
export type ScoreBasis = {
  kind: "requirement" | "visit" | "barrier" | "assistance" | "communication" | "document";
  /** Requirement id, visit key, root entry id, or document type id[:instance]. */
  id: string;
  label: string;
  /** met and unmet count; disputed and pending are set aside. */
  outcome: "met" | "unmet" | "disputed" | "pending";
  note: string | null;
};

export type ScoreItem = {
  id: string;
  title: string;
  description: string;
  measure: ScoreMeasure;
  subject: ScoreSubject;
  weight: number;
  reference: ScoringItemDefinition["reference"];
  met: number;
  counted: number;
  disputed: number;
  pending: number;
  /** met / counted, 0..1; null when nothing could be counted. */
  score: number | null;
  basis: ScoreBasis[];
  /** Requirement measures only: the same count by the requirement's basis. */
  by_basis: Partial<Record<RequirementBasis, { met: number; counted: number }>> | null;
};

export type SubjectScore = {
  subject: ScoreSubject;
  /** Weighted mean of the subject's scorable items, 0..1; null when none. */
  score: number | null;
  items_scored: number;
  items_total: number;
};

export type CaseScoring = {
  as_of: string;
  title: string;
  disclaimer: string;
  items: ScoreItem[];
  subjects: SubjectScore[];
};

export type ScoringInput = {
  definition: ScoringDefinition;
  asOf: string;
  board: CaseBoard;
  tracks: CaseTracks;
  /** The pack's manifest for the case, or null without a pack. */
  documents: ApplicableDocument[] | null;
  /** Days a side has to act before something counts as overdue. */
  pendingAfterDays: number;
};

// ---------------------------------------------------------------------------

const SETTLED: ReadonlySet<StageState> = new Set(["confirmed", "verified", "not_applicable"]);

function cellState(requirement: CaseRequirement, stage: string): StageState {
  return requirement.stages.find((cell) => cell.stage === stage)?.state ?? "open";
}

function sharedLive(board: CaseBoard, obligor: string): CaseRequirement[] {
  return board.requirements.filter(
    (r) => r.status === "live" && r.terms.visibility === "shared" && r.terms.body.obligor_kind === obligor,
  );
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

type Tally = { basis: ScoreBasis[]; byBasis: ScoreItem["by_basis"] };

function requirementsMeasure(board: CaseBoard, obligor: string, stages: string[]): Tally {
  const basis: ScoreBasis[] = [];
  const byBasis: NonNullable<ScoreItem["by_basis"]> = {};
  for (const r of sharedLive(board, obligor)) {
    const states = stages.map((stage) => cellState(r, stage));
    let outcome: ScoreBasis["outcome"];
    if (states.includes("disputed")) outcome = "disputed";
    else if (stages.length === 1 && stages[0] === "completed") {
      // Completed counts as met when completed or verified is settled.
      outcome = SETTLED.has(states[0]) || SETTLED.has(cellState(r, "verified")) ? "met" : "unmet";
    } else outcome = states.every((s) => SETTLED.has(s)) ? "met" : "unmet";
    basis.push({
      kind: "requirement",
      id: r.id,
      label: r.terms.body.action,
      outcome,
      note: `${r.basis}; reached ${r.reached ?? "nothing"}`,
    });
    if (outcome === "met" || outcome === "unmet") {
      const slot = (byBasis[r.basis] ??= { met: 0, counted: 0 });
      slot.counted += 1;
      if (outcome === "met") slot.met += 1;
    }
  }
  return { basis, byBasis };
}

function visitsMeasure(tracks: CaseTracks, subject: ScoreSubject): Tally {
  const basis: ScoreBasis[] = [];
  for (const visit of tracks.visitation.visits) {
    const chosen = visit.chosen;
    if (!chosen) continue;
    let outcome: ScoreBasis["outcome"];
    if (visit.conflict) outcome = "disputed";
    else if (chosen.status === "held" || chosen.status === "partly_held") outcome = "met";
    else if (subject === "agency") outcome = chosen.cause && AGENCY_SIDE_CAUSES.has(chosen.cause) ? "unmet" : "met";
    else outcome = chosen.cause === "parent" ? "unmet" : "met";
    basis.push({
      kind: "visit",
      id: visit.visit_key,
      label: `Visit ${visit.on}`,
      outcome,
      note: chosen.status === "held" ? "held" : `${chosen.status}${chosen.cause ? `, cause: ${chosen.cause}` : ""}`,
    });
  }
  return { basis, byBasis: null };
}

function barriersMeasure(tracks: CaseTracks): Tally {
  const basis: ScoreBasis[] = tracks.barriers.map((b) => ({
    kind: "barrier" as const,
    id: b.root_id,
    label: b.text,
    outcome:
      b.substantiation === "disputed"
        ? ("disputed" as const)
        : b.substantiation === "asserted"
          ? ("pending" as const)
          : b.addressed
            ? ("met" as const)
            : ("unmet" as const),
    note: `${b.category}; ${b.substantiation}; ${b.status}`,
  }));
  return { basis, byBasis: null };
}

function helpMeasure(tracks: CaseTracks, asOf: string, pendingAfterDays: number): Tally {
  const basis: ScoreBasis[] = [];
  for (const a of tracks.assistance) {
    if (a.response !== "accepted" && a.delivery !== "provided") continue;
    let outcome: ScoreBasis["outcome"];
    if (a.conflict || a.offer === "disputed") outcome = "disputed";
    else if (a.delivery === "provided") outcome = "met";
    else if (a.delivery === null && a.accepted_on && daysFrom(a.accepted_on, asOf) <= pendingAfterDays) outcome = "pending";
    else outcome = "unmet";
    basis.push({
      kind: "assistance",
      id: a.root_id,
      label: a.text,
      outcome,
      note: `${a.category}; ${a.delivery ?? "not delivered"}`,
    });
  }
  return { basis, byBasis: null };
}

function repliesMeasure(
  tracks: CaseTracks,
  board: CaseBoard,
  subject: ScoreSubject,
  asOf: string,
  pendingAfterDays: number,
): Tally {
  const kinds = new Map(board.sides.map((side) => [side.id, side.kind]));
  const basis: ScoreBasis[] = [];
  for (const c of tracks.communications) {
    if (!c.reply_requested || !c.to_side_id || kinds.get(c.to_side_id) !== subject) continue;
    const due = c.reply_by ?? addDays(c.sent_on, pendingAfterDays);
    let outcome: ScoreBasis["outcome"];
    if (c.disputed) outcome = "disputed";
    else if (c.replied_on) outcome = c.replied_on <= due ? "met" : "unmet";
    else outcome = due >= asOf ? "pending" : "unmet";
    basis.push({
      kind: "communication",
      id: c.root_id,
      label: c.subject,
      outcome,
      note: c.replied_on ? `replied ${c.replied_on}, due ${due}` : `no reply, due ${due}`,
    });
  }
  return { basis, byBasis: null };
}

function documentsMeasure(documents: ApplicableDocument[] | null): Tally {
  const basis: ScoreBasis[] = (documents ?? [])
    .filter((d) => d.level === "required")
    .map((d) => ({
      kind: "document" as const,
      id: d.instanceKey ? `${d.documentTypeId}:${d.instanceKey}` : d.documentTypeId,
      label: d.title,
      outcome: d.present ? ("met" as const) : ("unmet" as const),
      note: d.present ? (d.confirmed ? "on file, type confirmed" : "on file") : "absent",
    }));
  return { basis, byBasis: null };
}

function measure(def: ScoringItemDefinition, input: ScoringInput): Tally {
  const { board, tracks, asOf, pendingAfterDays } = input;
  switch (def.measure) {
    case "requirements_settled":
      return requirementsMeasure(board, def.subject, ["completed"]);
    case "requirements_enabled":
      // The agency's part in a parent's requirement: telling them, and making it possible.
      return requirementsMeasure(board, "parent", ["communicated", "enabled"]);
    case "visits_not_missed":
      return visitsMeasure(tracks, def.subject);
    case "barriers_addressed":
      return barriersMeasure(tracks);
    case "help_delivered":
      return helpMeasure(tracks, asOf, pendingAfterDays);
    case "replies_on_time":
      return repliesMeasure(tracks, board, def.subject, asOf, pendingAfterDays);
    case "documents_present":
      return documentsMeasure(input.documents);
  }
}

const round = (value: number): number => Math.round(value * 10_000) / 10_000;

export function scoreCase(input: ScoringInput): CaseScoring {
  const items: ScoreItem[] = input.definition.items.map((def) => {
    const { basis, byBasis } = measure(def, input);
    const met = basis.filter((b) => b.outcome === "met").length;
    const counted = met + basis.filter((b) => b.outcome === "unmet").length;
    return {
      id: def.id,
      title: def.title,
      description: def.description,
      measure: def.measure,
      subject: def.subject,
      weight: def.weight,
      reference: def.reference,
      met,
      counted,
      disputed: basis.filter((b) => b.outcome === "disputed").length,
      pending: basis.filter((b) => b.outcome === "pending").length,
      score: counted > 0 ? round(met / counted) : null,
      basis,
      by_basis: byBasis,
    };
  });

  const subjects: SubjectScore[] = [];
  for (const subject of ["agency", "parent", "record"] as const) {
    const mine = items.filter((item) => item.subject === subject);
    if (mine.length === 0) continue;
    const scorable = mine.filter((item) => item.score !== null && item.weight > 0);
    const weight = scorable.reduce((sum, item) => sum + item.weight, 0);
    subjects.push({
      subject,
      score: weight > 0 ? round(scorable.reduce((sum, item) => sum + item.weight * (item.score ?? 0), 0) / weight) : null,
      items_scored: scorable.length,
      items_total: mine.length,
    });
  }
  return {
    as_of: input.asOf,
    title: input.definition.title,
    disclaimer: input.definition.disclaimer,
    items,
    subjects,
  };
}
