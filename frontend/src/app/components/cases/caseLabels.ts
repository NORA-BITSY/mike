import type { CaseRole, CaseSideKind, CaseType, PartyEntity, PartyRole, PracticeArea } from "@/app/lib/mikeApi";

/**
 * Picker order and wording; the backend's cases.caseTypes.ts holds the same ids.
 * NORA One is a workbench for any self-represented matter, so the general
 * choice comes first and no single practice area leads the list.
 */
export const CASE_TYPES: CaseType[] = [
    "general_civil",
    "consumer",
    "housing_eviction",
    "family",
    "chips",
    "employment",
    "civil_rights",
    "criminal_defense",
    "probate",
    "small_claims",
    "public_benefits",
    "school_accommodations",
    "administrative",
    "appeal",
    "post_judgment",
];

export const CASE_TYPE_LABELS: Record<CaseType, string> = {
    chips: "Child welfare (CHIPS / dependency)",
    family: "Family court",
    housing_eviction: "Housing or eviction",
    school_accommodations: "School accommodations",
    public_benefits: "Public benefits",
    general_civil: "Civil matter (contract, injury, other)",
    consumer: "Consumer protection (debt, lending, fraud)",
    criminal_defense: "Criminal defense",
    probate: "Probate, guardianship or conservatorship",
    employment: "Employment",
    civil_rights: "Civil rights",
    small_claims: "Small claims",
    administrative: "Agency decision or hearing",
    appeal: "Appeal, writ or petition for review",
    post_judgment: "After judgment (enforce, modify, relief)",
};

/** The backend's cases.caseTypes.ts PRACTICE_AREA_OF; caseLabels.test.ts keeps them in step. */
export const PRACTICE_AREA_OF: Record<CaseType, PracticeArea> = {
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

export const PARTY_ROLE_LABELS: Record<PartyRole, string> = {
    plaintiff: "Plaintiff",
    defendant: "Defendant",
    petitioner: "Petitioner",
    respondent: "Respondent",
    appellant: "Appellant",
    appellee: "Appellee",
    creditor: "Creditor",
    debtor: "Debtor",
    tenant: "Tenant",
    landlord: "Landlord",
    employee: "Employee",
    employer: "Employer",
    guardian_ad_litem: "Guardian ad litem",
    agency: "Agency",
    court: "Court",
    other: "Other",
};

export const PARTY_ROLES = Object.keys(PARTY_ROLE_LABELS) as PartyRole[];

/** The backend's SUGGESTED_PARTY_ROLES (cases.parties.ts); caseLabels.test.ts keeps them in step. */
export const SUGGESTED_PARTY_ROLES: Record<PracticeArea, readonly PartyRole[]> = {
    civil: ["plaintiff", "defendant", "court"],
    family: ["petitioner", "respondent", "guardian_ad_litem", "court"],
    child_welfare: ["respondent", "petitioner", "agency", "guardian_ad_litem", "court"],
    criminal: ["defendant", "agency", "court"],
    consumer: ["debtor", "creditor", "plaintiff", "defendant", "court"],
    housing: ["tenant", "landlord", "plaintiff", "defendant", "court"],
    administrative: ["petitioner", "respondent", "agency", "court"],
    probate: ["petitioner", "respondent", "guardian_ad_litem", "court"],
    employment: ["employee", "employer", "plaintiff", "defendant", "agency", "court"],
    civil_rights: ["plaintiff", "defendant", "agency", "court"],
    small_claims: ["plaintiff", "defendant", "court"],
    appellate: ["appellant", "appellee", "petitioner", "respondent", "court"],
    post_judgment: ["plaintiff", "defendant", "creditor", "debtor", "court"],
};

/** Suggested roles first, then every other role: any role is allowed in any case. */
export function partyRoleOptions(caseType: CaseType): PartyRole[] {
    const suggested = SUGGESTED_PARTY_ROLES[PRACTICE_AREA_OF[caseType]];
    return [...suggested, ...PARTY_ROLES.filter((role) => !suggested.includes(role))];
}

export const PARTY_ENTITY_LABELS: Record<PartyEntity, string> = {
    person: "Person",
    organization: "Company or organization",
    government: "Government body or agency",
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
