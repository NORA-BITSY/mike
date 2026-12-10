import type { CaseRole, CaseSideKind } from "@/app/lib/mikeApi";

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
