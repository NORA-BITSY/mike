import { describe, expect, it } from "vitest";
import { evaluateCase, getPack } from "../index";
import type { CaseInput, EvaluationResult, Flag, RequirementCheck } from "../types";

const pack = getPack("us-wi-chips")!;

function caseInput(overrides: Partial<CaseInput> = {}): CaseInput {
  return { asOf: "2026-12-09", facts: {}, documents: [], ...overrides };
}

const ofType = (result: EvaluationResult, type: string) => result.flags.filter((f) => f.type === type);
const missingIds = (result: EvaluationResult) => ofType(result, "missing").map((f) => f.target.id).sort();
const flag = (result: EvaluationResult, key: string): Flag | undefined => result.flags.find((f) => f.key === key);

describe("evaluateCase: Wisconsin CHIPS manifest", () => {
  it("resolves the latest bundled pack", () => {
    expect(pack.pack.id).toBe("us-wi-chips");
    expect(pack.pack.version).toBe("0.1.0");
  });

  it("asks a removal case with a filed petition for its removal and petition documents", async () => {
    const result = await evaluateCase(pack, caseInput({ facts: { removedBeforeDisposition: true, petitionFiled: true } }));
    expect(missingIds(result)).toEqual(
      ["chips_petition", "gal_appointment_order", "notice_of_rights", "tpc_order", "tpc_request"].sort(),
    );
    const tpc = flag(result, "missing:document:tpc_request")!;
    expect(tpc.severity).toBe("medium"); // conditional
    expect(tpc.title).toBe("Missing: Temporary physical custody request (JC-1608)");
    expect(tpc.owner).toBe("agency");
    expect(tpc.ruleId).toMatch(/^us-wi-chips@0\.1\.0\/flags\/f\d{3}$/);
    expect(tpc.evidence.manifestRule).toMatch(/^us-wi-chips@0\.1\.0\/manifest\/m\d{3}$/);
    expect(flag(result, "missing:document:chips_petition")!.severity).toBe("high"); // required
  });

  it("raises no missing flag once the document is filed", async () => {
    const result = await evaluateCase(pack, caseInput({
      facts: { petitionFiled: true },
      documents: [
        { documentTypeId: "chips_petition", uploadedOn: "2026-12-01", confirmed: true },
        { documentTypeId: "gal_appointment_order", uploadedOn: "2026-12-01", confirmed: true },
        { documentTypeId: "notice_of_rights", uploadedOn: "2026-12-01", confirmed: true },
      ],
    }));
    expect(missingIds(result)).toEqual([]);
  });

  it("expects JC-1611T for an out-of-home disposition and JC-1611 for an in-home one", async () => {
    const out = await evaluateCase(pack, caseInput({ facts: { dispositionEntered: true, outOfHomePlacement: true } }));
    const outDoc = out.documents.find((d) => d.documentTypeId === "dispositional_order_tpr_notice")!;
    expect(outDoc.expectedForms).toEqual(["JC-1611T"]);
    expect(out.documents.some((d) => d.documentTypeId === "dispositional_order")).toBe(false);
    expect(missingIds(out)).toEqual(expect.arrayContaining(["conditions_for_return", "family_interaction_plan", "tpr_grounds_notice"]));

    const home = await evaluateCase(pack, caseInput({ facts: { dispositionEntered: true } }));
    expect(home.documents.find((d) => d.documentTypeId === "dispositional_order")!.expectedForms).toEqual(["JC-1611"]);
    expect(home.documents.some((d) => d.documentTypeId === "dispositional_order_tpr_notice")).toBe(false);
  });

  it("names the ICWA form when the child is an Indian child", async () => {
    const result = await evaluateCase(pack, caseInput({ isIndianChild: true, facts: { removedBeforeDisposition: true } }));
    expect(result.documents.find((d) => d.documentTypeId === "tpc_request")!.expectedForms).toEqual(["IW-1608"]);
    expect(result.documents.find((d) => d.documentTypeId === "tpc_order")!.expectedForms).toEqual(["IW-1711"]);
  });

  it("requires one referral per ordered service and matches filed ones by item", async () => {
    const result = await evaluateCase(pack, caseInput({
      collections: { orderedServices: [{ key: "svc-aoda" }, { key: "svc-parenting", started: true }] },
      documents: [{ documentTypeId: "service_referral", instanceKey: "svc-aoda", uploadedOn: "2026-11-01", confirmed: true }],
    }));
    const missing = ofType(result, "missing").map((f) => `${f.target.id}:${f.target.instanceKey}`).sort();
    expect(missing).toEqual(["provider_attendance_records:svc-parenting", "service_referral:svc-parenting"]);
    expect(flag(result, "missing:document:service_referral:svc-parenting")).toBeDefined();
  });

  it.each([
    ["out_to_out", false, ["placement_change_notice", "placement_change_order_out_to_out"]],
    ["in_to_out", false, ["placement_change_order_in_to_out", "revision_request"]],
    ["in_to_out", true, ["emergency_placement_change_notice", "emergency_placement_change_order"]],
    ["out_to_in", false, ["placement_change_order_out_to_in"]],
    ["in_to_in", false, ["placement_change_order_in_to_in"]],
  ] as const)("maps a %s placement change (emergency %s) to its forms", async (kind, emergency, expected) => {
    const result = await evaluateCase(pack, caseInput({ collections: { placementChanges: [{ key: "pc1", kind, emergency }] } }));
    const ids = result.documents.filter((d) => d.instanceKey === "pc1").map((d) => d.documentTypeId).sort();
    expect(ids).toEqual([...expected].sort());
  });

  it("adds the interstate compact for an out-of-state placement", async () => {
    const result = await evaluateCase(pack, caseInput({ collections: { placementChanges: [{ key: "pc1", kind: "out_to_out", outOfState: true }] } }));
    expect(result.documents.map((d) => d.documentTypeId)).toContain("icpc_request_and_approval");
  });

  it("requires a written explanation only for a suspension over 30 days that the order covers", async () => {
    const result = await evaluateCase(pack, caseInput({
      collections: {
        suspensions: [
          { key: "s-long", days: 31, orderRequiresExplanation: true, startedOn: "2026-10-01" },
          { key: "s-short", days: 30, orderRequiresExplanation: true, startedOn: "2026-11-20" },
          { key: "s-uncovered", days: 90, orderRequiresExplanation: false, startedOn: "2026-09-01" },
        ],
      },
    }));
    const docs = result.documents.filter((d) => d.documentTypeId === "suspension_explanation").map((d) => d.instanceKey);
    expect(docs).toEqual(["s-long"]);
    // The order-based clock runs for every covered suspension.
    const clocks = result.clocks.filter((c) => c.clockId === "suspension_review").map((c) => [c.instanceKey, c.dueOn]);
    expect(clocks).toEqual([["s-long", "2026-10-31"], ["s-short", "2026-12-20"]]);
    expect(flag(result, "clock:clock:suspension_review:s-long")!.severity).toBe("high");
    expect(flag(result, "clock:clock:suspension_review:s-short")!.severity).toBe("medium");
  });
});

describe("evaluateCase: clocks", () => {
  it("computes the custody hearing in business days and marks it overdue", async () => {
    const result = await evaluateCase(pack, caseInput({
      asOf: "2026-12-16",
      facts: { removedBeforeDisposition: true, custodyDecisionAt: "2026-12-11T17:30:00Z" },
    }));
    const clock = result.clocks.find((c) => c.clockId === "tpc_hearing")!;
    expect(clock.dueOn).toBe("2026-12-15");
    expect(clock.daysRemaining).toBe(-1);
    const f = flag(result, "clock:clock:tpc_hearing")!;
    expect(f.title).toBe("Overdue: Temporary physical custody hearing");
    expect(f.owner).toBe("court");
  });

  it("treats a clock as satisfied by its document", async () => {
    const result = await evaluateCase(pack, caseInput({
      asOf: "2026-12-16",
      facts: { removedBeforeDisposition: true, custodyDecisionAt: "2026-12-11" },
      documents: [{ documentTypeId: "tpc_order", uploadedOn: "2026-12-12", confirmed: true }],
    }));
    expect(result.clocks.find((c) => c.clockId === "tpc_hearing")!.satisfied).toBe(true);
    expect(flag(result, "clock:clock:tpc_hearing")).toBeUndefined();
  });

  it("picks the plea-hearing period by custody status", async () => {
    const free = await evaluateCase(pack, caseInput({ facts: { petitionFiled: true, petitionFiledOn: "2026-12-01" } }));
    expect(free.clocks.map((c) => [c.clockId, c.dueOn])).toContainEqual(["plea_hearing", "2026-12-31"]);
    expect(free.clocks.some((c) => c.clockId === "plea_hearing_secure_custody")).toBe(false);

    const held = await evaluateCase(pack, caseInput({ facts: { petitionFiled: true, petitionFiledOn: "2026-12-01", heldInSecureCustody: true } }));
    expect(held.clocks.map((c) => [c.clockId, c.dueOn])).toContainEqual(["plea_hearing_secure_custody", "2026-12-11"]);
    expect(held.clocks.some((c) => c.clockId === "plea_hearing")).toBe(false);
  });

  it("runs permanency clocks from the last completed hearing or review", async () => {
    const result = await evaluateCase(pack, caseInput({
      asOf: "2026-12-09",
      facts: {
        removedFromHome: true,
        removedOn: "2025-06-15",
        permanencyHearingDates: ["2026-06-10"],
        permanencyReviewDates: ["2025-12-12", "2026-06-10"],
      },
    }));
    const due = Object.fromEntries(result.clocks.map((c) => [c.clockId, c.dueOn]));
    expect(due.permanency_hearing).toBe("2027-06-10");
    expect(due.permanency_plan_review).toBe("2026-12-10");
    expect(flag(result, "clock:clock:permanency_plan_review")!.severity).toBe("medium");
    // 60-day plan clock has long passed with no plan on file.
    expect(due.permanency_plan_due).toBe("2025-08-14");
    expect(flag(result, "clock:clock:permanency_plan_due")!.severity).toBe("high");
  });

  it("stops permanency clocks once the child is home", async () => {
    const result = await evaluateCase(pack, caseInput({ facts: { removedFromHome: true, removedOn: "2025-06-15", returnedHome: true } }));
    expect(result.clocks.map((c) => c.clockId)).not.toContain("permanency_hearing");
  });

  it("lets an out-of-home dispositional order run to the 18th birthday when that is later", async () => {
    const base = { dispositionEntered: true, dispositionalOrderOn: "2026-03-01", childBirthDate: "2015-05-20" };
    const home = await evaluateCase(pack, caseInput({ facts: base }));
    expect(home.clocks.find((c) => c.clockId === "dispositional_order_expires")!.dueOn).toBe("2027-03-01");
    const away = await evaluateCase(pack, caseInput({ facts: { ...base, outOfHomePlacement: true } }));
    expect(away.clocks.find((c) => c.clockId === "dispositional_order_expires")!.dueOn).toBe("2033-05-20");
  });

  it("skips a clock whose anchor date is unknown", async () => {
    const result = await evaluateCase(pack, caseInput({ facts: { removedBeforeDisposition: true } }));
    expect(result.clocks.map((c) => c.clockId)).not.toContain("tpc_hearing");
  });
});

describe("evaluateCase: unfinished, pending, authority and resolutions", () => {
  it("flags a parsed document left unconfirmed past the window, not before", async () => {
    const at = (uploadedOn: string) => evaluateCase(pack, caseInput({
      facts: { petitionFiled: true },
      documents: [{ documentTypeId: "chips_petition", uploadedOn, confirmed: false }],
    }));
    expect(flag(await at("2026-11-25"), "unfinished:document:chips_petition")!.severity).toBe("low"); // 14 days
    expect(flag(await at("2026-11-26"), "unfinished:document:chips_petition")).toBeUndefined(); // 13 days
  });

  it("flags a request with no response after the pending window", async () => {
    const result = await evaluateCase(pack, caseInput({
      requests: [
        { id: "r1", title: "Request for visit schedule", sentOn: "2026-11-01", owner: "agency" },
        { id: "r2", title: "Records request", sentOn: "2026-11-01", respondedOn: "2026-11-03" },
        { id: "r3", title: "Recent request", sentOn: "2026-12-01" },
      ],
    }));
    const pending = ofType(result, "pending");
    expect(pending.map((f) => f.target.id)).toEqual(["r1"]);
    expect(pending[0]).toMatchObject({ owner: "agency", title: "No response: Request for visit schedule", evidence: { daysOpen: 38 } });
  });

  it("flags each applied pack entry once by its weakest verification, and nothing it did not apply", async () => {
    const result = await evaluateCase(pack, caseInput({
      facts: { petitionFiled: true },
      collections: { hearings: [{ key: "h1" }, { key: "h2" }] },
    }));
    const authority = ofType(result, "unverified_authority");
    const ids = authority.map((f) => f.target.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("document:notice_of_hearing");
    expect(ids).not.toContain("document:tpr_petition");
    // Petition: form is partly verified but the statute cites are unverified.
    expect(flag(result, "unverified_authority:authority:document:chips_petition")!.severity).toBe("medium");
    expect(flag(result, "unverified_authority:authority:document:chips_petition")!.evidence.unchecked).toContain("form JC-1610: partial");
  });

  it("records a not-applicable resolution only when it gives a reason", async () => {
    const input = (reason: string) => caseInput({
      facts: { petitionFiled: true },
      resolutions: [{ flagKey: "missing:document:notice_of_rights", state: "not_applicable", reason }],
    });
    const withReason = flag(await evaluateCase(pack, input("Notice was given orally on the record at the TPC hearing.")), "missing:document:notice_of_rights")!;
    expect(withReason.state).toBe("not_applicable");
    expect(withReason.resolutionReason).toMatch(/orally/);
    expect(flag(await evaluateCase(pack, input("  ")), "missing:document:notice_of_rights")!.state).toBe("open");
  });

  it("returns the same flags for the same input", async () => {
    const input = caseInput({ facts: { removedBeforeDisposition: true, petitionFiled: true, custodyDecisionAt: "2026-12-01" } });
    const a = await evaluateCase(pack, input);
    const b = await evaluateCase(pack, input);
    expect(a.flags).toEqual(b.flags);
    expect(new Set(a.flags.map((f) => f.key)).size).toBe(a.flags.length);
  });
});

describe("evaluateCase: requirements and conflicts from the case record", () => {
  const requirement = (over: Partial<RequirementCheck> = {}): RequirementCheck => ({
    id: "req-1",
    title: "Complete an AODA assessment",
    owner: "parent",
    missingTerms: [],
    clauseChanged: false,
    dueOn: null,
    done: false,
    gaps: [],
    disputedStages: [],
    ...over,
  });

  it("raises nothing for a clear requirement with no due date", async () => {
    const result = await evaluateCase(pack, caseInput({ requirements: [requirement()] }));
    expect(result.flags.filter((f) => f.target.kind === "requirement")).toEqual([]);
  });

  it("calls a requirement unclear when it lacks a standard, due date or verifier, and owns it to the court", async () => {
    const result = await evaluateCase(pack, caseInput({ requirements: [requirement({ missingTerms: ["standard", "verifier"] })] }));
    expect(flag(result, "unclear:requirement:req-1")).toMatchObject({
      severity: "medium",
      owner: "court",
      title: "Unclear: Complete an AODA assessment",
      evidence: { missingTerms: ["standard", "verifier"] },
      ruleId: "us-wi-chips@0.1.0/flags/f009",
    });
    const changed = await evaluateCase(pack, caseInput({ requirements: [requirement({ clauseChanged: true })] }));
    expect(flag(changed, "unclear:requirement:req-1")).toBeDefined();
  });

  it("puts a requirement's own due date on the clock until it is done", async () => {
    const overdue = await evaluateCase(pack, caseInput({ requirements: [requirement({ dueOn: "2026-12-01" })] }));
    expect(flag(overdue, "clock:requirement:req-1")).toMatchObject({ severity: "high", owner: "parent", title: "Overdue: Complete an AODA assessment" });
    const soon = await evaluateCase(pack, caseInput({ requirements: [requirement({ dueOn: "2026-12-20" })] }));
    expect(flag(soon, "clock:requirement:req-1")).toMatchObject({ severity: "medium", title: "Due soon: Complete an AODA assessment" });
    const far = await evaluateCase(pack, caseInput({ requirements: [requirement({ dueOn: "2027-06-01" })] }));
    expect(flag(far, "clock:requirement:req-1")).toBeUndefined();
    const done = await evaluateCase(pack, caseInput({ requirements: [requirement({ dueOn: "2026-12-01", done: true })] }));
    expect(flag(done, "clock:requirement:req-1")).toBeUndefined();
  });

  it("flags out-of-order stages as unfinished and disputed stages as contradictory", async () => {
    const result = await evaluateCase(pack, caseInput({
      requirements: [requirement({ gaps: ["enabled"], disputedStages: ["communicated"] })],
    }));
    expect(flag(result, "unfinished:requirement:req-1")).toMatchObject({ severity: "low", owner: "any", title: "Out of order: Complete an AODA assessment" });
    expect(flag(result, "contradictory:requirement:req-1")).toMatchObject({ severity: "medium", evidence: { disputedStages: ["communicated"] } });
  });

  it("flags every conflict between sides as contradictory and high", async () => {
    const result = await evaluateCase(pack, caseInput({
      conflicts: [
        { subject: "fact", id: "removedOn", title: "Date the child was first removed from the home", values: [{ value: "2024-03-01", sideIds: ["a"] }, { value: "2024-03-04", sideIds: ["b"] }], entryIds: ["e1", "e2"] },
        { subject: "document", id: "doc-9", title: 'what "Order" is', values: [{ value: "tpc_order", sideIds: ["a"] }], entryIds: ["e3"] },
      ],
    }));
    expect(flag(result, "contradictory:fact:removedOn")).toMatchObject({
      severity: "high",
      title: "Sides disagree: Date the child was first removed from the home",
      evidence: { entryIds: ["e1", "e2"] },
    });
    expect(flag(result, "contradictory:document:doc-9")).toBeDefined();
  });
});
