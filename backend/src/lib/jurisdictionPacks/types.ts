// Types for jurisdiction packs: versioned data that says which documents a
// case must contain, which clocks run, and which conditions raise a flag.
// The pack files live in ./packs/<pack-id>/<version>/ and are read through
// ./registry.ts. See docs/jurisdiction-packs.md.

export type VerificationStatus = "verified" | "partial" | "unverified";

export interface Verification {
  status: VerificationStatus;
  /** How the entry was checked, for example "official-listing-via-search". */
  method: string;
  /** ISO date (YYYY-MM-DD) of the check. */
  checkedOn: string;
  sources: string[];
  note: string;
}

export type Role = "parent" | "agency" | "attorney" | "court" | "any";
export type DocumentLevel = "required" | "conditional" | "optional";

export interface FormReference {
  number: string;
  title: string | null;
  revision: string | null;
  /** "ch48", "ch48+ch938", "tpr" or "unknown". */
  scope: string;
  /** Form to use instead when the child is an Indian child (ICWA). */
  icwaVariant?: string;
  verification: Verification;
}

export interface Authority {
  cite: string;
  verification: Verification;
}

export interface DocumentType {
  id: string;
  stage: string;
  title: string;
  level: DocumentLevel;
  condition: string | null;
  responsibleRole: Role;
  /** Where the requirement comes from when it is not law: "order" or "nora-standard". */
  basis?: string;
  forms: FormReference[];
  authorities: Authority[];
  /** Verification of the claim that this document is required at all. */
  requirement: Verification;
  /**
   * Hints for recognising a filed copy (phase 5 classifier): form numbers
   * seen on real filings beyond `forms`, and case-insensitive regular
   * expressions for its heading. Not law; carries no verification.
   */
  recognize?: DocumentRecognition;
}

export interface DocumentRecognition {
  forms?: string[];
  titles: string[];
}

export type DateOffset = {
  days?: number;
  businessDays?: number;
  months?: number;
  years?: number;
};

export interface ClockCandidate {
  /** Fact name holding an ISO date, or "item.<field>" for a scoped clock. */
  anchor: string;
  add: DateOffset;
  /** Fact that must be true for this candidate to count. */
  onlyWhen?: string;
}

export interface ClockDefinition {
  id: string;
  title: string;
  responsibleRole: Role;
  /** Collection scope for per-item clocks (for example "suspension"). */
  scope?: string;
  /** Every entry must hold: "fact", "!fact", "item.field" or "!item.field". */
  appliesWhen: string[];
  satisfiedBy?: { documentId?: string; fact?: string };
  due: { combine: "earliest" | "latest"; candidates: ClockCandidate[] };
  /** Next due date is the last completed date (or the anchor) plus everyMonths. */
  recurring?: { everyMonths: number; anchor: string; completedListFact: string };
  note?: string;
  authority: Authority;
}

export interface FlagTypeDefinition {
  id: string;
  title: string;
  implemented: boolean;
  description: string;
}

export type FactType = "boolean" | "date" | "dates" | "number" | "enum" | "text";

export interface FactDefinition {
  id: string;
  type: FactType;
  title: string;
  stage: string;
  /** Allowed values for an enum fact. */
  values?: string[];
  /** Set when the case workspace can derive the fact from the record. */
  derivedFrom?: string;
}

export type CollectionField = Omit<FactDefinition, "stage" | "derivedFrom">;

export interface CollectionDefinition {
  title: string;
  fields: CollectionField[];
  /**
   * Items the case workspace draws from its requirements: one item per live
   * requirement of this category, with each field true once the named stage
   * is settled (confirmed, verified or not applicable).
   */
  fromRequirements?: { category: string; fields: Record<string, string> };
  /**
   * Items the case workspace draws from one of its tracks (phase 4): for
   * "visitation", one item per suspension of visitation, keyed by the entry
   * that suspended it, with startedOn and days filled in.
   */
  fromTrack?: "visitation";
}

export interface JurisdictionPack {
  id: string;
  version: string;
  status: "draft" | "reviewed" | "published";
  jurisdiction: { country: string; state: string; caseType: string; chapter: string };
  lawCheckedOn: string;
  verificationLevels: Record<VerificationStatus, string>;
  settings: {
    clockWarningDays: number;
    unconfirmedAfterDays: number;
    pendingAfterDays: number;
    /** Phase 4: how far back missed visits are counted for a flag. */
    visitWindowDays?: number;
  };
  stages: string[];
  /** Scope name -> collection name in CaseInput.collections ("case" maps to null). */
  scopes: Record<string, string | null>;
  /** Every fact the manifest and clocks read, with its type. */
  facts: FactDefinition[];
  /** Collection name -> its item fields, for every collection a scope names. */
  collections: Record<string, CollectionDefinition>;
  flagTypes: FlagTypeDefinition[];
  documents: DocumentType[];
  /** What the documents' `recognize` hints are and where they came from. */
  recognizeNote?: string;
  clocks: ClockDefinition[];
  /** Phase 6: what the scoring page measures, and against which standard. */
  scoring?: ScoringDefinition;
  /**
   * Which order kinds and requirement categories a case under this pack
   * offers, in picker order (docs/nora-case-vocabulary.md). Ids come from
   * lib/caseVocabulary.ts. Absent: the practice area's defaults.
   */
  vocabulary?: PackVocabulary;
}

export interface PackVocabulary {
  orderKinds?: string[];
  requirementCategories?: string[];
}

// ---- Scoring (phase 6, docs/phase6-reports-scoring.md) ----

/** Measures the case workspace knows how to compute from the record. */
export const SCORE_MEASURES = [
  "requirements_settled",
  "requirements_enabled",
  "visits_not_missed",
  "barriers_addressed",
  "help_delivered",
  "replies_on_time",
  "documents_present",
] as const;
export type ScoreMeasure = (typeof SCORE_MEASURES)[number];

/** Whose conduct an item rates. "record" rates the file itself. */
export const SCORE_SUBJECTS = ["agency", "parent", "record"] as const;
export type ScoreSubject = (typeof SCORE_SUBJECTS)[number];

export interface ScoringItemDefinition {
  id: string;
  title: string;
  description: string;
  measure: ScoreMeasure;
  subject: ScoreSubject;
  /** Relative weight inside its subject; 0 shows the item without counting it. */
  weight: number;
  /** The published standard the item is pegged to (for example a CFSR OSRI item). */
  reference: { source: string; item: string; verification: Verification } | null;
}

export interface ScoringDefinition {
  title: string;
  /** Shown with every score: what the score is and is not. */
  disclaimer: string;
  items: ScoringItemDefinition[];
}

export interface LoadedPack {
  pack: JurisdictionPack;
  /** GoRules JDM decision graphs. */
  manifestDecision: object;
  flagsDecision: object;
}

// ---- Case input ----

export type FactValue = boolean | string | number | string[] | null | undefined;

export interface CaseItem {
  /** Stable key for the item (service id, hearing id, ...). */
  key: string;
  [field: string]: unknown;
}

export interface CaseDocument {
  documentTypeId: string;
  /** Item key for per-item documents; omitted for case-level documents. */
  instanceKey?: string;
  uploadedOn: string;
  confirmed: boolean;
}

export interface CaseRequest {
  id: string;
  title: string;
  sentOn: string;
  respondedOn?: string | null;
  owner?: Role;
}

export interface FlagResolution {
  flagKey: string;
  state: "not_applicable" | "resolved";
  /** Required: a resolution without a reason is ignored. */
  reason: string;
}

/** A requirement from the case's record, reduced to what the flag rules read. */
export interface RequirementCheck {
  id: string;
  title: string;
  /** Who must do it; "any" when the order names a child or no one. */
  owner: Role;
  /** Terms the requirement lacks: "standard", "due", "verifier". */
  missingTerms: string[];
  /** The clause it rests on changed in a later operative order version. */
  clauseChanged: boolean;
  /** ISO date it is due, when the terms give one that can be computed. */
  dueOn: string | null;
  /** The completed (or verified) stage is settled. */
  done: boolean;
  /** Stages left open before a settled later stage. */
  gaps: string[];
  /** Stages with a live dispute or disagreeing claims. */
  disputedStages: string[];
}

/**
 * One thing a phase 4 track (visitation, permanency, barriers, assistance,
 * communications) puts before the flag rules. The rules read `subject` and
 * `values`; the rest describes the flag.
 */
export interface TrackCheck {
  subject:
    | "suspension"
    | "visitation"
    | "permanency"
    | "barrier"
    | "feasibility"
    | "assistance"
    | "communication";
  /** Stable id: the entry that began the thing, a requirement id, or the track name. */
  id: string;
  title: string;
  owner: Role;
  values: Record<string, number | boolean | string | null>;
  evidence?: Record<string, unknown>;
}

/** Two sides say different things about the same fact, document or track entry. */
export interface ConflictCheck {
  /** "fact", "document", or a track subject: "visit", "visitation_change",
   *  "permanency_goal", "barrier", "assistance", "communication". */
  subject: string;
  /** Stable id: fact name (with item) or case document id. */
  id: string;
  title: string;
  values: Array<{ value: unknown; sideIds: string[] }>;
  /** Entry ids of the statements in conflict. */
  entryIds: string[];
}

export interface CaseInput {
  /** ISO date the evaluation is made for. */
  asOf: string;
  isIndianChild?: boolean;
  facts: Record<string, FactValue>;
  collections?: Record<string, CaseItem[] | undefined>;
  documents: CaseDocument[];
  requests?: CaseRequest[];
  requirements?: RequirementCheck[];
  conflicts?: ConflictCheck[];
  tracks?: TrackCheck[];
  resolutions?: FlagResolution[];
}

// ---- Evaluation output ----

export interface ApplicableDocument {
  documentTypeId: string;
  instanceKey: string | null;
  level: DocumentLevel;
  title: string;
  stage: string;
  expectedForms: string[];
  present: boolean;
  confirmed: boolean;
  ruleId: string;
}

export interface ClockStatus {
  clockId: string;
  instanceKey: string | null;
  title: string;
  dueOn: string;
  daysRemaining: number;
  satisfied: boolean;
}

export type FlagSeverity = "high" | "medium" | "low";

export const FLAG_TARGET_KINDS = [
  "document",
  "clock",
  "request",
  "authority",
  "requirement",
  "fact",
  // Phase 4 tracks.
  "suspension",
  "visitation",
  "permanency",
  "barrier",
  "feasibility",
  "assistance",
  "communication",
  "visit",
  "visitation_change",
  "permanency_goal",
] as const;
export type FlagTargetKind = (typeof FLAG_TARGET_KINDS)[number];
export type FlagState = "open" | "not_applicable" | "resolved";

export interface Flag {
  /** Stable across evaluations: type:target kind:target id[:instance]. */
  key: string;
  type: string;
  severity: FlagSeverity;
  /** "<pack id>@<version>/flags/<rule>" */
  ruleId: string;
  target: {
    kind: FlagTargetKind;
    id: string;
    instanceKey: string | null;
  };
  owner: Role;
  title: string;
  clearedBy: string;
  evidence: Record<string, unknown>;
  state: FlagState;
  resolutionReason?: string;
}

export interface EvaluationResult {
  pack: { id: string; version: string; status: string };
  asOf: string;
  documents: ApplicableDocument[];
  clocks: ClockStatus[];
  flags: Flag[];
}
