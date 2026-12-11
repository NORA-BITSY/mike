import type { CaseRole, CaseSideKind, CaseType } from "@/app/lib/mikeApi";

/**
 * Picker order and wording; the backend's cases.caseTypes.ts holds the same ids.
 * NORA One is a workbench for any self-represented matter, so the general
 * choice comes first and no single practice area leads the list.
 */
export const CASE_TYPES: CaseType[] = [
    "general_civil",
    "family",
    "housing_eviction",
    "chips",
    "public_benefits",
    "school_accommodations",
];

export const CASE_TYPE_LABELS: Record<CaseType, string> = {
    chips: "Child welfare (CHIPS / dependency)",
    family: "Family court",
    housing_eviction: "Housing or eviction",
    school_accommodations: "School accommodations",
    public_benefits: "Public benefits",
    general_civil: "Civil matter (contract, injury, consumer, other)",
};

export const CASE_SIDE_KINDS: readonly CaseSideKind[] = [
    "parent",
    "agency",
    "child",
    "court",
];

/**
 * The stored side kinds keep their original ids (parent, agency, child,
 * court); these labels say what each one means in any kind of case.
 */
export const SIDE_KIND_LABELS: Record<CaseSideKind, string> = {
    parent: "Individual party",
    agency: "Agency, company or organization",
    child: "Child or protected person",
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
    parent: "Self-represented party",
    agency: "Opposing party",
    child: "Guardian ad litem",
    court: "Court",
};

export function roleFits(kind: CaseSideKind, role: CaseRole): boolean {
    return ROLES_FOR_SIDE[kind].includes(role);
}
