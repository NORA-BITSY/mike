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

export interface JurisdictionPack {
  id: string;
  version: string;
  status: "draft" | "reviewed" | "published";
  jurisdiction: { country: string; state: string; caseType: string; chapter: string };
  lawCheckedOn: string;
  verificationLevels: Record<VerificationStatus, string>;
  settings: { clockWarningDays: number; unconfirmedAfterDays: number; pendingAfterDays: number };
  stages: string[];
  /** Scope name -> collection name in CaseInput.collections ("case" maps to null). */
  scopes: Record<string, string | null>;
  flagTypes: FlagTypeDefinition[];
  documents: DocumentType[];
  clocks: ClockDefinition[];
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

export interface CaseInput {
  /** ISO date the evaluation is made for. */
  asOf: string;
  isIndianChild?: boolean;
  facts: Record<string, FactValue>;
  collections?: Record<string, CaseItem[] | undefined>;
  documents: CaseDocument[];
  requests?: CaseRequest[];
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
export type FlagState = "open" | "not_applicable" | "resolved";

export interface Flag {
  /** Stable across evaluations: type:target kind:target id[:instance]. */
  key: string;
  type: string;
  severity: FlagSeverity;
  /** "<pack id>@<version>/flags/<rule>" */
  ruleId: string;
  target: { kind: "document" | "clock" | "request" | "authority"; id: string; instanceKey: string | null };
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
