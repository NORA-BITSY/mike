// Derivation for phase 2 (docs/phase2-requirements.md): the standing of an
// order version or a requirement's terms, which version of an order is
// operative, whether a requirement is live under it, and the state of each
// of the six stages.
//
// Nothing here is stored. Every answer is computed from entries and responses
// the reader is already allowed to see (the nora_*_for functions decide
// that), so two readers on different sides can get different boards only
// because they can see different private drafts. The functions are pure: no
// database, no clock, no I/O.

import type { CaseSideKind } from "./cases.shared";

export const STAGES = [
  "required",
  "communicated",
  "enabled",
  "attempted",
  "completed",
  "verified",
] as const;
export type Stage = (typeof STAGES)[number];

/** Stages a side claims. 'required' is the requirement's own terms. */
export const CLAIM_STAGES = [
  "communicated",
  "enabled",
  "attempted",
  "completed",
  "verified",
] as const satisfies readonly Stage[];
export type ClaimStage = (typeof CLAIM_STAGES)[number];

export const CLAIM_VALUES = ["met", "partly_met", "not_met", "not_applicable"] as const;
export type ClaimValue = (typeof CLAIM_VALUES)[number];

export type Standing =
  /** Private to the side that wrote it. */
  | "draft"
  /** Shared, and not yet agreed or entered. */
  | "proposed"
  /** No court side has members, and every other side has confirmed. */
  | "agreed"
  /** Written or confirmed by a court side. */
  | "entered"
  /** At least one side's latest word on it is a dispute. */
  | "contested"
  | "withdrawn"
  | "superseded";

export type StageState =
  | "open"
  | "claimed"
  | "confirmed"
  | "verified"
  | "partly_met"
  | "not_met"
  | "not_applicable"
  | "disputed";

export type RequirementStatus =
  /** In force: its source is the operative version, or it rests on no order. */
  | "live"
  /** Its order has no operative version yet, or it rests on a version
   *  that the operative one does not descend from. */
  | "pending_order"
  /** A later operative version removed its clause. */
  | "removed_by_order"
  | "withdrawn";

// ---------------------------------------------------------------------------
// Inputs: the shapes the reader-scoped functions return, narrowed to what
// derivation needs.
// ---------------------------------------------------------------------------

export type BoardSide = { id: string; kind: CaseSideKind; has_members: boolean };

export type BoardEntry = {
  id: string;
  side_id: string;
  visibility: "shared" | "side";
  supersedes_id: string | null;
  withdrawn_at: string | null;
  created_at: string;
};

export type BoardResponse = {
  entry_id: string;
  side_id: string;
  response: "confirm" | "dispute" | "comment";
  created_at: string;
};

export type BoardVersion = {
  id: string;
  order_id: string;
  version_no: number;
  entry_id: string;
  prior_version_id: string | null;
};

export type BoardClause = {
  id: string;
  version_id: string;
  prior_clause_id: string | null;
  change: "added" | "changed" | "unchanged" | "removed";
};

export type BoardClaim = {
  id: string;
  requirement_id: string;
  stage: ClaimStage;
  claim: ClaimValue;
  occurrence: string;
  entry_id: string;
};

export type DerivationContext = {
  sides: Map<string, BoardSide>;
  entries: Map<string, BoardEntry>;
  /** Entry ids that some visible entry supersedes. */
  superseded: Set<string>;
  responses: Map<string, BoardResponse[]>;
};

export function buildContext(input: {
  sides: BoardSide[];
  entries: BoardEntry[];
  responses: BoardResponse[];
}): DerivationContext {
  const superseded = new Set<string>();
  for (const entry of input.entries) {
    if (entry.supersedes_id) superseded.add(entry.supersedes_id);
  }
  const responses = new Map<string, BoardResponse[]>();
  for (const response of input.responses) {
    const list = responses.get(response.entry_id);
    if (list) list.push(response);
    else responses.set(response.entry_id, [response]);
  }
  return {
    sides: new Map(input.sides.map((side) => [side.id, side])),
    entries: new Map(input.entries.map((entry) => [entry.id, entry])),
    superseded,
    responses,
  };
}

/**
 * Each other side's latest confirm or dispute on an entry. A comment changes
 * nothing; a later confirm replaces an earlier dispute by the same side, and
 * the reverse. The author's side never has a stance on its own entry.
 */
export function stancesOn(
  ctx: DerivationContext,
  entryId: string,
): Map<string, "confirm" | "dispute"> {
  const entry = ctx.entries.get(entryId);
  const stances = new Map<string, "confirm" | "dispute">();
  const ordered = [...(ctx.responses.get(entryId) ?? [])].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
  );
  for (const response of ordered) {
    if (response.response === "comment") continue;
    if (entry && response.side_id === entry.side_id) continue;
    stances.set(response.side_id, response.response);
  }
  return stances;
}

/** Standing of an order version or a set of requirement terms. */
export function standingOf(ctx: DerivationContext, entryId: string): Standing {
  const entry = ctx.entries.get(entryId);
  if (!entry) return "proposed";
  if (entry.withdrawn_at) return "withdrawn";
  if (ctx.superseded.has(entry.id)) return "superseded";
  if (entry.visibility === "side") return "draft";

  const author = ctx.sides.get(entry.side_id);
  const stances = stancesOn(ctx, entry.id);
  const courtConfirmed = [...stances].some(
    ([sideId, stance]) => stance === "confirm" && ctx.sides.get(sideId)?.kind === "court",
  );
  if (author?.kind === "court" || courtConfirmed) return "entered";
  if ([...stances.values()].includes("dispute")) return "contested";

  const courtPresent = [...ctx.sides.values()].some(
    (side) => side.kind === "court" && side.has_members,
  );
  const others = [...ctx.sides.values()].filter(
    (side) => side.has_members && side.id !== entry.side_id,
  );
  if (
    !courtPresent &&
    others.length > 0 &&
    others.every((side) => stances.get(side.id) === "confirm")
  ) {
    return "agreed";
  }
  return "proposed";
}

/**
 * The operative version of one order: the newest entered version, or, when
 * none is entered, the newest agreed one. Null while neither exists.
 */
export function operativeVersion(
  ctx: DerivationContext,
  versions: BoardVersion[],
): BoardVersion | null {
  const byNewest = [...versions].sort((a, b) => b.version_no - a.version_no);
  return (
    byNewest.find((version) => standingOf(ctx, version.entry_id) === "entered") ??
    byNewest.find((version) => standingOf(ctx, version.entry_id) === "agreed") ??
    null
  );
}

/**
 * Whether a requirement drawn from `clauseId` is in force under its order's
 * operative version. Follows the clause forward through each version on the
 * operative version's line of descent; `changed` reports that its text
 * changed on the way, so the terms may need a second look.
 */
export function clauseStatus(input: {
  clauseId: string;
  clauses: BoardClause[];
  versions: BoardVersion[];
  operative: BoardVersion | null;
}): { status: Exclude<RequirementStatus, "withdrawn">; changed: boolean } {
  const clause = input.clauses.find((c) => c.id === input.clauseId);
  if (!clause || !input.operative) return { status: "pending_order", changed: false };

  const byId = new Map(input.versions.map((version) => [version.id, version]));
  // The operative version's line, oldest first.
  const line: BoardVersion[] = [];
  for (
    let cursor: BoardVersion | undefined = input.operative;
    cursor && !line.includes(cursor);
    cursor = cursor.prior_version_id ? byId.get(cursor.prior_version_id) : undefined
  ) {
    line.unshift(cursor);
  }
  const start = line.findIndex((version) => version.id === clause.version_id);
  if (start < 0) return { status: "pending_order", changed: false };

  let current = clause;
  let changed = false;
  for (const version of line.slice(start + 1)) {
    const next = input.clauses.find(
      (c) => c.version_id === version.id && c.prior_clause_id === current.id,
    );
    if (!next || next.change === "removed") {
      return { status: "removed_by_order", changed };
    }
    if (next.change === "changed") changed = true;
    current = next;
  }
  return { status: "live", changed };
}

export type StageCell = {
  stage: Stage;
  state: StageState;
  /** Live shared claims (or, for 'required', the current terms entry). */
  entry_ids: string[];
  /** The reader's own side's private drafts on this stage. */
  draft_entry_ids: string[];
};

/**
 * State of one claimed stage, from the live shared claims on it.
 * `verifierKind` is the kind of side the requirement names as verifier.
 */
export function claimStageState(
  ctx: DerivationContext,
  stage: ClaimStage,
  claims: BoardClaim[],
  verifierKind: CaseSideKind | null,
): StageCell {
  const live: BoardClaim[] = [];
  const drafts: string[] = [];
  for (const claim of claims) {
    const entry = ctx.entries.get(claim.entry_id);
    if (!entry || entry.withdrawn_at || ctx.superseded.has(entry.id)) continue;
    if (entry.visibility === "side") drafts.push(entry.id);
    else live.push(claim);
  }
  const cell = (state: StageState): StageCell => ({
    stage,
    state,
    entry_ids: live.map((claim) => claim.entry_id),
    draft_entry_ids: drafts,
  });
  if (live.length === 0) return cell("open");

  const disputed = live.some((claim) =>
    [...stancesOn(ctx, claim.entry_id).values()].includes("dispute"),
  );
  const values = new Set(live.map((claim) => claim.claim));
  if (disputed || values.size > 1) return cell("disputed");

  const value = live[0].claim;
  if (
    stage === "verified" &&
    value === "met" &&
    verifierKind &&
    live.some(
      (claim) =>
        ctx.sides.get(ctx.entries.get(claim.entry_id)?.side_id ?? "")?.kind === verifierKind,
    )
  ) {
    return cell("verified");
  }
  const confirmed = live.some((claim) =>
    [...stancesOn(ctx, claim.entry_id).values()].includes("confirm"),
  );
  if (!confirmed) return cell("claimed");
  switch (value) {
    case "met":
      return cell("confirmed");
    case "partly_met":
      return cell("partly_met");
    case "not_met":
      return cell("not_met");
    case "not_applicable":
      return cell("not_applicable");
  }
}

/** The 'required' stage is the standing of the current terms. */
export function requiredStageState(
  ctx: DerivationContext,
  termsEntryId: string,
): StageCell {
  const standing = standingOf(ctx, termsEntryId);
  const state: StageState =
    standing === "entered" || standing === "agreed"
      ? "confirmed"
      : standing === "contested"
        ? "disputed"
        : standing === "proposed"
          ? "claimed"
          : "open";
  const draft = standing === "draft";
  return {
    stage: "required",
    state,
    entry_ids: draft ? [] : [termsEntryId],
    draft_entry_ids: draft ? [termsEntryId] : [],
  };
}

const DONE: readonly StageState[] = ["confirmed", "verified", "not_applicable"];

/**
 * Progress through the stages. `reached` is the last stage of the unbroken
 * run of settled stages from 'required' (null if 'required' is not settled).
 * `gaps` are unsettled stages that sit before a settled one: the record
 * shows a later step as done while an earlier one is not, which is worth a
 * look but is not refused, because it happens.
 */
export function progressOf(cells: StageCell[]): { reached: Stage | null; gaps: Stage[] } {
  const ordered = STAGES.map(
    (stage) => cells.find((cell) => cell.stage === stage)?.state ?? "open",
  );
  let reached: Stage | null = null;
  for (let i = 0; i < STAGES.length && DONE.includes(ordered[i]); i++) {
    reached = STAGES[i];
  }
  const lastDone = ordered.reduce((last, state, i) => (DONE.includes(state) ? i : last), -1);
  const gaps: Stage[] = [];
  for (let i = 0; i < lastDone; i++) {
    if (!DONE.includes(ordered[i])) gaps.push(STAGES[i]);
  }
  return { reached, gaps };
}
