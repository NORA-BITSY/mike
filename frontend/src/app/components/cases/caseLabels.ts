import type { CaseRole, CaseSideKind, CaseType } from "@/app/lib/mikeApi";

/** Picker order and wording; the backend's cases.caseTypes.ts holds the same ids. */
export const CASE_TYPES: CaseType[] = [
    "chips",
    "family",
    "housing_eviction",
    "school_accommodations",
    "public_benefits",
    "general_civil",
];

export const CASE_TYPE_LABELS: Record<CaseType, string> = {
    chips: "Child welfare (CHIPS / dependency)",
    family: "Family court",
    housing_eviction: "Housing or eviction",
    school_accommodations: "School accommodations",
    public_benefits: "Public benefits",
    general_civil: "Other civil matter",
};

export const CASE_SIDE_KINDS: readonly CaseSideKind[] = [
    "parent",
    "agency",
    "child",
    "court",
];

export const SIDE_KIND_LABELS: Record<CaseSideKind, string> = {
    parent: "Parent",
    agency: "Agency",
    child: "Child",
    court: "Court",
};

export const ROLE_LABELS: Record<CaseRole, string> = {
    party: "Party",
    counsel: "Counsel",
    staff: "Staff",
    supervisor: "Supervisor",
    advocate: "Advocate",
    judicial_officer: "Judicial officer",
    clerk: "Clerk",
};

/**
 * Which roles may sit on which kind of side. The server holds the rule that
 * binds (public.nora_case_role_fits_side); this copy only keeps the form
 * from offering a combination the server will refuse.
 * caseLabels.test.ts keeps it in step with the backend's table.
 */
export const ROLES_FOR_SIDE: Record<CaseSideKind, readonly CaseRole[]> = {
    parent: ["party", "counsel", "advocate"],
    child: ["party", "counsel", "advocate"],
    agency: ["staff", "supervisor", "counsel"],
    court: ["judicial_officer", "clerk"],
};

/** A suggested name for a new side of each kind; the person can change it. */
export const DEFAULT_SIDE_LABEL: Record<CaseSideKind, string> = {
    parent: "Parent",
    agency: "Department",
    child: "Guardian ad litem",
    court: "Court",
};

export function roleFits(kind: CaseSideKind, role: CaseRole): boolean {
    return ROLES_FOR_SIDE[kind].includes(role);
}
