// Requirement details (docs/nora-request-gaps.md, "Requirement fields").
//
// Phase 2 terms say what is required, of whom, by when and measured how. A
// requirement can also say where its authority comes from, whose control
// finishing it depends on, who carries it out, how it is paid for, and what
// counts as proof that it was done. These ride in the same terms body, so a
// side changes them by revising the terms, as before.
//
// `requirementDetailGaps` lists which of those the record does not yet say.
// It describes the record only: it does not judge whether a requirement is
// lawful, fair or met, and it ranks nothing.

/**
 * What the check reads from a requirement as the board assembles it
 * (CaseRequirement in cases.requirements.ts). Declared here, not imported,
 * so this module stays a leaf.
 */
export type RequirementDetailSubject = {
  status: string;
  clause_id: string | null;
  terms: {
    body: {
      standard?: string;
      authority_ref?: string;
      control?: RequirementControl;
      implementation_owner?: string;
      completion_proof?: string;
    };
  };
  claims: Array<{ stage: string; claim: string; visibility: string; standing: string; evidence: unknown[] }>;
};

export const REQUIREMENT_CONTROLS = ["obligor", "other_side", "shared", "third_party", "unknown"] as const;
export type RequirementControl = (typeof REQUIREMENT_CONTROLS)[number];

export type RequirementDetailGapCode =
  | "authority_not_recorded"
  | "benchmark_missing"
  | "control_not_recorded"
  | "implementation_owner_missing"
  | "completion_proof_not_defined"
  | "completion_claimed_without_evidence";

export type RequirementDetailGap = {
  code: RequirementDetailGapCode;
  /** The terms field (or stage) the gap is about. */
  field: string;
  message: string;
};

const MESSAGES: Record<RequirementDetailGapCode, { field: string; message: string }> = {
  authority_not_recorded: {
    field: "authority_ref",
    message: "The record does not say which order, rule or agreement this requirement comes from.",
  },
  benchmark_missing: {
    field: "standard",
    message: "No measurable standard for finishing it is recorded.",
  },
  control_not_recorded: {
    field: "control",
    message: "The record does not say whose control finishing it depends on.",
  },
  implementation_owner_missing: {
    field: "implementation_owner",
    message: "The record does not say who arranges or carries it out.",
  },
  completion_proof_not_defined: {
    field: "completion_proof",
    message: "The record does not say what counts as proof that it was done.",
  },
  completion_claimed_without_evidence: {
    field: "completed",
    message: "A side says it was done, but no claim of completion cites a document.",
  },
};

const LIVE_STANDINGS = new Set(["proposed", "agreed", "entered", "contested"]);

function has(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function requirementDetailGaps(requirement: RequirementDetailSubject): RequirementDetailGap[] {
  if (requirement.status === "withdrawn" || requirement.status === "removed_by_order") return [];
  const terms = requirement.terms.body;
  const codes: RequirementDetailGapCode[] = [];

  if (!requirement.clause_id && !has(terms.authority_ref)) codes.push("authority_not_recorded");
  if (!has(terms.standard)) codes.push("benchmark_missing");
  if (!terms.control || terms.control === "unknown") codes.push("control_not_recorded");
  if (!has(terms.implementation_owner)) codes.push("implementation_owner_missing");
  if (!has(terms.completion_proof)) codes.push("completion_proof_not_defined");

  const completion = requirement.claims.filter(
    (claim) =>
      (claim.stage === "completed" || claim.stage === "verified") &&
      claim.claim === "met" &&
      claim.visibility === "shared" &&
      LIVE_STANDINGS.has(claim.standing),
  );
  if (completion.length > 0 && completion.every((claim) => claim.evidence.length === 0)) {
    codes.push("completion_claimed_without_evidence");
  }

  return codes.map((code) => ({ code, ...MESSAGES[code] }));
}
