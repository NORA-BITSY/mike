import { describe, expect, it } from "vitest";
import { requirementDetailGaps } from "../cases.requirementDetails";
import type { CaseRequirement, CaseStageClaim, RequirementTerms } from "../cases.requirements";

type Subject = Parameters<typeof requirementDetailGaps>[0];

function subject(terms: Partial<RequirementTerms>, over: Partial<Subject> = {}): Subject {
  return {
    status: "live",
    clause_id: null,
    terms: {
      entry_id: "t1",
      side_id: "s",
      author_user_id: "u",
      visibility: "shared",
      created_at: "",
      withdrawn_at: null,
      standing: "proposed",
      stances: {},
      responses: [],
      body: { action: "Attend a budgeting class", obligor_kind: "parent", ...terms },
    } as CaseRequirement["terms"],
    claims: [],
    ...over,
  };
}

function claim(over: Partial<CaseStageClaim>): CaseStageClaim {
  return {
    entry_id: "c1",
    side_id: "s",
    author_user_id: "u",
    visibility: "shared",
    created_at: "",
    withdrawn_at: null,
    standing: "proposed",
    stances: {},
    responses: [],
    id: "claim1",
    stage: "completed",
    claim: "met",
    occurrence: "",
    as_of: null,
    detail: null,
    evidence: [],
    supersedes_id: null,
    ...over,
  };
}

const codes = (s: Subject) => requirementDetailGaps(s).map((gap) => gap.code);

describe("requirementDetailGaps", () => {
  it("names every detail the bare terms leave out", () => {
    expect(codes(subject({}))).toEqual([
      "authority_not_recorded",
      "benchmark_missing",
      "control_not_recorded",
      "implementation_owner_missing",
      "completion_proof_not_defined",
    ]);
  });

  it("is empty when the terms say everything", () => {
    expect(
      codes(
        subject({
          authority_ref: "Written agreement of 2026-01-05",
          standard: "Certificate of completion",
          control: "shared",
          implementation_owner: "Community budgeting program",
          completion_proof: "Certificate filed with the court",
        }),
      ),
    ).toEqual([]);
  });

  it("takes an order clause as the authority, and 'unknown' control as not recorded", () => {
    const out = codes(subject({ control: "unknown" }, { clause_id: "clause-1" }));
    expect(out).not.toContain("authority_not_recorded");
    expect(out).toContain("control_not_recorded");
  });

  it("flags a completion claim that cites nothing, but not one that cites a document", () => {
    const bare = subject({}, { claims: [claim({})] });
    expect(codes(bare)).toContain("completion_claimed_without_evidence");
    const cited = subject({}, { claims: [claim({}), claim({ id: "claim2", evidence: [{ case_document_id: "d1" }] })] });
    expect(codes(cited)).not.toContain("completion_claimed_without_evidence");
    const draft = subject({}, { claims: [claim({ visibility: "side", standing: "draft" })] });
    expect(codes(draft)).not.toContain("completion_claimed_without_evidence");
    const withdrawn = subject({}, { claims: [claim({ standing: "withdrawn" })] });
    expect(codes(withdrawn)).not.toContain("completion_claimed_without_evidence");
  });

  it("says nothing about a withdrawn or removed requirement", () => {
    expect(codes(subject({}, { status: "withdrawn" }))).toEqual([]);
    expect(codes(subject({}, { status: "removed_by_order" }))).toEqual([]);
  });
});
