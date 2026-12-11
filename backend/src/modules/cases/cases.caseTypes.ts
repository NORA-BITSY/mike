// Case types (docs/nora-case-types.md): what kind of matter a case is, and
// which parts of the workspace it gets.
//
// Every case type gets the generic workspace: documents, orders and
// requirements, the record and its flags, and the communications track.
// Anything specific to a practice area comes from that area's practice
// module (cases.practiceModules.ts), never from the case type itself; today
// the child-welfare module adds the visitation, permanency, barriers and
// assistance tracks built in phase 4. A jurisdiction pack applies to a case
// only when it was written for that case type
// (registry.packForJurisdiction).
//
// migrations/20261211_12_nora_case_parties.sql checks the same id list (the
// first six came with 20261211_04_nora_case_types.sql);
// noraCaseParties.migration.test.ts keeps the two in step.

export const CASE_TYPES = [
  "chips",
  "family",
  "housing_eviction",
  "school_accommodations",
  "public_benefits",
  "general_civil",
  "consumer",
  "criminal_defense",
  "probate",
  "employment",
  "civil_rights",
  "small_claims",
  "administrative",
  "appeal",
  "post_judgment",
] as const;
export type CaseType = (typeof CASE_TYPES)[number];

/** Case type of a row written before case types existed, and of a request that names none. */
export const DEFAULT_CASE_TYPE: CaseType = "chips";

/** Groups of track statements. "communications" is generic; the rest belong to a practice module. */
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
}

export const CASE_TYPE_DEFINITIONS: Record<CaseType, CaseTypeDefinition> = {
  chips: {
    id: "chips",
    label: "Child welfare (CHIPS / dependency)",
    description: "A case where a child protection agency is involved with your family and the court.",
  },
  family: {
    id: "family",
    label: "Family court",
    description: "Divorce, custody, placement, support or paternity.",
  },
  housing_eviction: {
    id: "housing_eviction",
    label: "Housing or eviction",
    description: "An eviction case, or another dispute with a landlord or housing provider.",
  },
  school_accommodations: {
    id: "school_accommodations",
    label: "School accommodations",
    description: "A Section 504 plan, an IEP or another disagreement with a school.",
  },
  public_benefits: {
    id: "public_benefits",
    label: "Public benefits",
    description: "A denial, cut or overpayment notice for a benefit such as SNAP, Medicaid or SSI.",
  },
  general_civil: {
    id: "general_civil",
    label: "Civil matter (contract, injury, other)",
    description: "A contract dispute, an injury or property claim, or any other civil case you are handling yourself.",
  },
  consumer: {
    id: "consumer",
    label: "Consumer protection",
    description: "Debt collection, predatory lending, foreclosure, repossession or consumer fraud.",
  },
  criminal_defense: {
    id: "criminal_defense",
    label: "Criminal defense",
    description: "A criminal charge you are facing: discovery, evidence and motions.",
  },
  probate: {
    id: "probate",
    label: "Probate, guardianship or conservatorship",
    description: "An estate, a will, a guardianship or a conservatorship.",
  },
  employment: {
    id: "employment",
    label: "Employment",
    description: "Discrimination, wrongful termination, unpaid wages or another dispute with an employer.",
  },
  civil_rights: {
    id: "civil_rights",
    label: "Civil rights",
    description: "A constitutional or statutory civil rights claim.",
  },
  small_claims: {
    id: "small_claims",
    label: "Small claims",
    description: "A claim for a limited amount of money or property in small claims court.",
  },
  administrative: {
    id: "administrative",
    label: "Agency decision or hearing",
    description: "A licensing, regulatory or other agency determination, hearing or appeal.",
  },
  appeal: {
    id: "appeal",
    label: "Appeal, writ or petition for review",
    description: "Asking a higher court to review a decision in an earlier case.",
  },
  post_judgment: {
    id: "post_judgment",
    label: "After judgment",
    description: "Enforcing, modifying or seeking relief from a judgment or order already entered.",
  },
};

/**
 * Practice areas NORA One serves (docs/nora-product-scope.md). A case type
 * belongs to exactly one; the area decides the suggested party roles and,
 * which practice module applies (cases.practiceModules.ts).
 */
export const PRACTICE_AREAS = [
  "civil",
  "family",
  "child_welfare",
  "criminal",
  "consumer",
  "housing",
  "administrative",
  "probate",
  "employment",
  "civil_rights",
  "small_claims",
  "appellate",
  "post_judgment",
] as const;
export type PracticeArea = (typeof PRACTICE_AREAS)[number];

export const PRACTICE_AREA_OF: Readonly<Record<CaseType, PracticeArea>> = {
  chips: "child_welfare",
  family: "family",
  housing_eviction: "housing",
  school_accommodations: "administrative",
  public_benefits: "administrative",
  general_civil: "civil",
  consumer: "consumer",
  criminal_defense: "criminal",
  probate: "probate",
  employment: "employment",
  civil_rights: "civil_rights",
  small_claims: "small_claims",
  administrative: "administrative",
  appeal: "appellate",
  post_judgment: "post_judgment",
};

export function practiceAreaOf(caseType: CaseType): PracticeArea {
  return PRACTICE_AREA_OF[caseType];
}

export function isCaseType(value: unknown): value is CaseType {
  return typeof value === "string" && (CASE_TYPES as readonly string[]).includes(value);
}

/** A stored value, read safely: anything unknown is treated as the default. */
export function caseTypeOf(value: unknown): CaseType {
  return isCaseType(value) ? value : DEFAULT_CASE_TYPE;
}
