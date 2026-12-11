import { describe, expect, it } from "vitest";
import { ORDER_KINDS, REQUIREMENT_CATEGORIES } from "../../../lib/caseVocabulary";
import { CASE_TYPES, PRACTICE_AREAS, TRACK_GROUPS, GENERIC_TRACK_GROUPS, practiceAreaOf } from "../cases.caseTypes";
import { PRACTICE_MODULES, practiceModulesFor, trackGroupsFor } from "../cases.practiceModules";

describe("practice modules", () => {
  it("have unique kebab-case ids and name only known areas, groups and values", () => {
    const ids = PRACTICE_MODULES.map((module) => module.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const module of PRACTICE_MODULES) {
      expect(module.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
      for (const area of module.practiceAreas) expect(PRACTICE_AREAS, module.id).toContain(area);
      for (const group of module.trackGroups) {
        expect(TRACK_GROUPS, module.id).toContain(group);
        expect(GENERIC_TRACK_GROUPS, module.id).not.toContain(group);
      }
      for (const kind of module.vocabulary?.order_kinds ?? []) expect(ORDER_KINDS, module.id).toContain(kind);
      for (const category of module.vocabulary?.requirement_categories ?? []) {
        expect(REQUIREMENT_CATEGORIES, module.id).toContain(category);
      }
      expect(module.docs.length, module.id).toBeGreaterThan(0);
    }
  });

  it("puts every non-generic track group in some module, so nothing is orphaned", () => {
    const owned = new Set(PRACTICE_MODULES.flatMap((module) => module.trackGroups));
    for (const group of TRACK_GROUPS) {
      if (!GENERIC_TRACK_GROUPS.includes(group)) expect(owned.has(group), group).toBe(true);
    }
  });

  it("applies a module by practice area, not by case type", () => {
    for (const type of CASE_TYPES) {
      const expected = PRACTICE_MODULES.filter((module) => module.practiceAreas.includes(practiceAreaOf(type)));
      expect(practiceModulesFor(type), type).toEqual(expected);
    }
    expect(practiceModulesFor("chips").map((module) => module.id)).toEqual(["child-welfare"]);
    expect(practiceModulesFor("housing_eviction")).toEqual([]);
  });

  it("never repeats a track group", () => {
    for (const type of CASE_TYPES) {
      const groups = trackGroupsFor(type);
      expect(new Set(groups).size, type).toBe(groups.length);
    }
  });
});
