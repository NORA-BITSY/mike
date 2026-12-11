// Practice modules (docs/nora-practice-modules.md, phase U1 of the universal
// litigation core). The case core (documents, orders, requirements, record,
// flags, parties, communications) is the same for every case. Whatever only
// one practice area needs lives in that area's module: extra tracks, the
// order kinds and duty categories it offers first, and the docs that
// describe it. A module applies to every case type in its practice areas.
//
// Today there is one module, child welfare, holding what phase 4 built for
// CHIPS cases. A new area (housing is next) adds a module here instead of
// touching the core or the case type list.

import type { OrderKind, RequirementCategory } from "../../lib/caseVocabulary";
import {
  GENERIC_TRACK_GROUPS,
  TRACK_ROUTE_GROUP,
  practiceAreaOf,
  type CaseType,
  type PracticeArea,
  type TrackGroup,
} from "./cases.caseTypes";

export interface PracticeModule {
  /** Static identifier, kebab-case. */
  id: string;
  label: string;
  /** Practice areas whose cases get this module. */
  practiceAreas: readonly PracticeArea[];
  /** Track groups added to the generic ones. */
  trackGroups: readonly TrackGroup[];
  /** What the module offers first, unless the case's pack says otherwise. */
  vocabulary?: {
    order_kinds: readonly OrderKind[];
    requirement_categories: readonly RequirementCategory[];
  };
  /** Design docs for what the module adds, relative to the repo root. */
  docs: readonly string[];
}

export const CHILD_WELFARE_MODULE: PracticeModule = {
  id: "child-welfare",
  label: "Child welfare",
  practiceAreas: ["child_welfare"],
  trackGroups: ["visitation", "permanency", "barriers", "assistance"],
  vocabulary: {
    // Dispositional first: it was the picker's default before practice areas.
    order_kinds: [
      "dispositional",
      "temporary_custody",
      "permanency",
      "revision",
      "change_of_placement",
      "visitation",
      "other",
    ],
    requirement_categories: [
      "condition_for_return",
      "service",
      "visitation",
      "testing",
      "assessment",
      "communication",
      "court_action",
      "other",
    ],
  },
  docs: ["docs/phase4-tracks.md", "docs/phase2-requirements.md"],
};

export const PRACTICE_MODULES: readonly PracticeModule[] = [CHILD_WELFARE_MODULE];

/** The modules a case of this type gets, in registry order. */
export function practiceModulesFor(caseType: CaseType): PracticeModule[] {
  const area = practiceAreaOf(caseType);
  return PRACTICE_MODULES.filter((module) => module.practiceAreas.includes(area));
}

/** The track groups a case of this type may record, generic ones first. */
export function trackGroupsFor(caseType: CaseType): TrackGroup[] {
  const groups: TrackGroup[] = [...GENERIC_TRACK_GROUPS];
  for (const module of practiceModulesFor(caseType)) {
    for (const group of module.trackGroups) if (!groups.includes(group)) groups.push(group);
  }
  return groups;
}

export function trackRouteAllowed(caseType: CaseType, route: string): boolean {
  const group = Object.hasOwn(TRACK_ROUTE_GROUP, route) ? TRACK_ROUTE_GROUP[route] : undefined;
  return group !== undefined && trackGroupsFor(caseType).includes(group);
}
