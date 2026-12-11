import { describe, expect, it } from "vitest";
import { getPack, packForJurisdiction } from "../../../lib/jurisdictionPacks";
import {
  CASE_TYPES,
  CASE_TYPE_DEFINITIONS,
  GENERIC_TRACK_GROUPS,
  TRACK_ROUTE_GROUP,
  caseTypeOf,
} from "../cases.caseTypes";
import { trackGroupsFor, trackRouteAllowed } from "../cases.practiceModules";
import { TRACK_ROUTES } from "../cases.tracking";

describe("case types", () => {
  it("defines every case type, and reads anything unknown as chips", () => {
    expect(Object.keys(CASE_TYPE_DEFINITIONS).sort()).toEqual([...CASE_TYPES].sort());
    expect(caseTypeOf(undefined)).toBe("chips");
    expect(caseTypeOf("nonsense")).toBe("chips");
    expect(caseTypeOf("family")).toBe("family");
  });

  it("gives every case type the generic tracks, and only CHIPS the CHIPS tracks", () => {
    for (const type of CASE_TYPES) {
      expect(trackGroupsFor(type).slice(0, GENERIC_TRACK_GROUPS.length)).toEqual([...GENERIC_TRACK_GROUPS]);
    }
    expect(trackGroupsFor("chips")).toEqual(["communications", "visitation", "permanency", "barriers", "assistance"]);
    expect(trackGroupsFor("housing_eviction")).toEqual(["communications"]);
  });

  it("assigns every track statement to a group", () => {
    expect(Object.keys(TRACK_ROUTE_GROUP).sort()).toEqual(Object.keys(TRACK_ROUTES).sort());
    for (const route of Object.keys(TRACK_ROUTES) as Array<keyof typeof TRACK_ROUTES>) {
      expect(trackRouteAllowed("chips", route), route).toBe(true);
    }
    expect(trackRouteAllowed("family", "communications")).toBe(true);
    expect(trackRouteAllowed("family", "visits")).toBe(false);
    expect(trackRouteAllowed("public_benefits", "barriers")).toBe(false);
  });

  it("keeps product copy free of advice", () => {
    for (const def of Object.values(CASE_TYPE_DEFINITIONS)) {
      expect(def.description, def.id).not.toMatch(/\b(should|must|you will win|guarantee)\b/i);
    }
  });
});

describe("pack selection by case type", () => {
  it("still gives a Wisconsin CHIPS case the CHIPS pack, however its jurisdiction is written", () => {
    for (const code of ["us-wi", "us-wi-dane", "us-wi-chips"]) {
      expect(packForJurisdiction(code, "chips")?.pack.id, code).toBe("us-wi-chips");
    }
  });

  it("never gives another case type the CHIPS pack", () => {
    expect(packForJurisdiction("us-wi", "family")).toBeNull();
    expect(packForJurisdiction("us-wi-chips", "housing_eviction")).toBeNull();
    expect(packForJurisdiction("us-wi-dane", "housing_eviction")?.pack.id).toBe("us-wi-eviction");
  });

  it("refuses to guess when a state has more than one pack and no case type is given", () => {
    expect(packForJurisdiction("us-wi")).toBeNull();
    expect(packForJurisdiction("us-wi-chips")?.pack.id).toBe("us-wi-chips");
  });
});

describe("us-wi-eviction 0.1.0 skeleton", () => {
  const loaded = getPack("us-wi-eviction", "0.1.0")!;

  it("is a draft in which every entry is unverified and says it needs checking", () => {
    expect(loaded.pack.status).toBe("draft");
    const entries = [
      ...loaded.pack.documents.flatMap((d) => [d.requirement, ...d.authorities.map((a) => a.verification)]),
      ...loaded.pack.clocks.map((c) => c.authority.verification),
    ];
    expect(entries.length).toBeGreaterThan(0);
    for (const v of entries) {
      expect(v.status).toBe("unverified");
      expect(v.note).toContain("Needs attorney or court-rule verification");
    }
  });

  it("names no form number, since none was checked", () => {
    for (const d of loaded.pack.documents) expect(d.forms, d.id).toEqual([]);
  });

  it("uses no CHIPS-only check kinds or tracks", () => {
    const text = JSON.stringify(loaded.flagsDecision);
    expect(text).not.toMatch(/suspension|permanency|barrier|feasibility|assistance/);
    expect(loaded.pack.scoring).toBeUndefined();
  });
});
