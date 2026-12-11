// Case types (docs/nora-case-types.md): what kind of matter a case is, and
// which parts of the workspace it gets.
//
// Every case type gets the generic workspace: documents, orders and
// requirements, the record and its flags, and the communications track.
// Type-specific tracks come with the type; today only CHIPS has any
// (visitation, permanency, barriers, assistance, built in phase 4). A
// jurisdiction pack applies to a case only when it was written for that case
// type (registry.packForJurisdiction).
//
// migrations/20261211_04_nora_case_types.sql checks the same id list;
// noraCaseTypes.migration.test.ts keeps the two in step.

export const CASE_TYPES = [
  "chips",
  "family",
  "housing_eviction",
  "school_accommodations",
  "public_benefits",
  "general_civil",
] as const;
export type CaseType = (typeof CASE_TYPES)[number];

/** Case type of a row written before case types existed, and of a request that names none. */
export const DEFAULT_CASE_TYPE: CaseType = "chips";

/** Groups of track statements. "communications" is generic; the rest belong to a case type. */
export const TRACK_GROUPS = ["communications", "visitation", "permanency", "barriers", "assistance"] as const;
export type TrackGroup = (typeof TRACK_GROUPS)[number];

/** Track groups every case type gets. */
export const GENERIC_TRACK_GROUPS: readonly TrackGroup[] = ["communications"];

/**
 * Which group each track statement (URL segment of cases.tracking.ts
 * TRACK_ROUTES) belongs to. Keyed by string so this file imports nothing
 * from the tracks; cases.caseTypes.test.ts checks the keys match.
 */
export const TRACK_ROUTE_GROUP: Readonly<Record<string, TrackGroup>> = {
  visits: "visitation",
  "visitation-changes": "visitation",
  "permanency-goals": "permanency",
  barriers: "barriers",
  assistance: "assistance",
  "assistance-outcomes": "assistance",
  communications: "communications",
};

export interface CaseTypeDefinition {
  id: CaseType;
  /** Plain-language name shown in the picker. */
  label: string;
  /** One line shown under the name. Describes the matter, never advises. */
  description: string;
  /** Track groups this type adds to the generic ones. */
  extraTrackGroups: readonly TrackGroup[];
}

export const CASE_TYPE_DEFINITIONS: Record<CaseType, CaseTypeDefinition> = {
  chips: {
    id: "chips",
    label: "Child welfare (CHIPS / dependency)",
    description: "A case where a child protection agency is involved with your family and the court.",
    extraTrackGroups: ["visitation", "permanency", "barriers", "assistance"],
  },
  family: {
    id: "family",
    label: "Family court",
    description: "Divorce, custody, placement, support or paternity.",
    extraTrackGroups: [],
  },
  housing_eviction: {
    id: "housing_eviction",
    label: "Housing or eviction",
    description: "An eviction case, or another dispute with a landlord or housing provider.",
    extraTrackGroups: [],
  },
  school_accommodations: {
    id: "school_accommodations",
    label: "School accommodations",
    description: "A Section 504 plan, an IEP or another disagreement with a school.",
    extraTrackGroups: [],
  },
  public_benefits: {
    id: "public_benefits",
    label: "Public benefits",
    description: "A denial, cut or overpayment notice for a benefit such as SNAP, Medicaid or SSI.",
    extraTrackGroups: [],
  },
  general_civil: {
    id: "general_civil",
    label: "Civil matter (contract, injury, consumer, other)",
    description: "Any other case you are handling yourself: a contract or consumer dispute, an injury, debt collection, employment, civil rights, small claims, an appeal, or a matter after judgment.",
    extraTrackGroups: [],
  },
};

export function isCaseType(value: unknown): value is CaseType {
  return typeof value === "string" && (CASE_TYPES as readonly string[]).includes(value);
}

/** A stored value, read safely: anything unknown is treated as the default. */
export function caseTypeOf(value: unknown): CaseType {
  return isCaseType(value) ? value : DEFAULT_CASE_TYPE;
}

/** The track groups a case of this type may record, generic ones first. */
export function trackGroupsFor(caseType: CaseType): TrackGroup[] {
  return [...GENERIC_TRACK_GROUPS, ...CASE_TYPE_DEFINITIONS[caseType].extraTrackGroups];
}

export function trackRouteAllowed(caseType: CaseType, route: string): boolean {
  const group = Object.hasOwn(TRACK_ROUTE_GROUP, route) ? TRACK_ROUTE_GROUP[route] : undefined;
  return group !== undefined && trackGroupsFor(caseType).includes(group);
}
