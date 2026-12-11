import type { CaseType } from "@/app/lib/mikeApi";

/**
 * The case workspace's tabs, in the order a case is lived: Overview, then
 * four stages (gather the papers, understand what they say, check what is
 * missing or provable, act on it), then People. Each tab is its own route
 * under /cases/[caseId], so a link from Overview, Search or the case
 * assistant lands on exactly one place. The stages are the same for every
 * kind of case; a case type adds tabs of its own through `onlyFor`, so a
 * practice area is an extension of the core, not a separate layout. See
 * docs/nora-case-tabs.md.
 */
export type CaseStage = "gather" | "understand" | "check" | "act";

export type CaseTabId =
    | "overview"
    | "add"
    | "documents"
    | "requests"
    | "timeline"
    | "orders"
    | "todos"
    | "visits"
    | "plan"
    | "missing"
    | "proof"
    | "search"
    | "write"
    | "export"
    | "people";

export interface CaseTab {
    id: CaseTabId;
    /** Path segment under /cases/[caseId]; empty for Overview. */
    slug: string;
    label: string;
    /** Shorter label for the phone's row of tabs. */
    short: string;
    stage: CaseStage | null;
    /** What the tab is for, in one line (tooltips and the stage pages). */
    job: string;
    /**
     * A case-type extension: the tab shows only on these kinds of case. Core
     * tabs leave it out and show on every case.
     */
    onlyFor?: readonly CaseType[];
}

export const CASE_STAGES: { stage: CaseStage; label: string; question: string }[] = [
    { stage: "gather", label: "Gather", question: "What do I have?" },
    { stage: "understand", label: "Understand", question: "What happened and what is required?" },
    { stage: "check", label: "Check", question: "What is missing or wrong?" },
    { stage: "act", label: "Act", question: "What do I file or share?" },
];

/** Case types whose tracks include visits, permanency, barriers and help (backend cases.caseTypes.ts). */
const CHILD_WELFARE: readonly CaseType[] = ["chips"];

export const CASE_TABS: readonly CaseTab[] = [
    { id: "overview", slug: "", label: "Overview", short: "Overview", stage: null, job: "What needs you next" },
    { id: "add", slug: "add", label: "Add documents", short: "Add", stage: "gather", job: "Upload, Dropbox, load a court docket" },
    { id: "documents", slug: "documents", label: "Documents", short: "Documents", stage: "gather", job: "Every paper on the case" },
    { id: "requests", slug: "requests", label: "Records requests", short: "Requests", stage: "gather", job: "What you asked for and what came back" },
    { id: "timeline", slug: "timeline", label: "Timeline", short: "Timeline", stage: "understand", job: "Every dated event, with its source" },
    { id: "orders", slug: "orders", label: "Court orders", short: "Orders", stage: "understand", job: "Which order is in force, and its terms" },
    { id: "todos", slug: "todos", label: "To-dos and deadlines", short: "To-dos", stage: "understand", job: "Who must do what, by when, and proof" },
    {
        id: "visits",
        slug: "visits",
        label: "Visits and family time",
        short: "Visits",
        stage: "understand",
        job: "Visits planned, held and missed",
        onlyFor: CHILD_WELFARE,
    },
    {
        id: "plan",
        slug: "plan",
        label: "Plan, barriers and help",
        short: "Plan",
        stage: "understand",
        job: "Permanency plan, barriers and help offered",
        onlyFor: CHILD_WELFARE,
    },
    { id: "missing", slug: "missing", label: "What's missing", short: "Missing", stage: "check", job: "Expected papers, problems, contradictions" },
    { id: "proof", slug: "proof", label: "Proof", short: "Proof", stage: "check", job: "Each point, and the pages that support it" },
    { id: "search", slug: "search", label: "Search", short: "Search", stage: "check", job: "Find any word in any document" },
    { id: "write", slug: "write", label: "Write", short: "Write", stage: "act", job: "Draft a filing from cited facts" },
    { id: "export", slug: "export", label: "Report and export", short: "Report", stage: "act", job: "Scores, signed report, download" },
    { id: "people", slug: "people", label: "People and settings", short: "People", stage: null, job: "Who is on the case, invitations" },
];

/** A case with no type predates case types; it was created as a child-welfare case. */
export function effectiveCaseType(caseType: CaseType | undefined): CaseType {
    return caseType ?? "chips";
}

/** Whether a case of this type keeps the tab: core tabs always, extension tabs for their case types. */
export function caseHasTab(tab: CaseTab, caseType: CaseType | undefined): boolean {
    return !tab.onlyFor || tab.onlyFor.includes(effectiveCaseType(caseType));
}

export function visibleCaseTabs(caseType: CaseType | undefined): CaseTab[] {
    return CASE_TABS.filter((tab) => caseHasTab(tab, caseType));
}

export function caseTab(id: CaseTabId): CaseTab {
    const tab = CASE_TABS.find((candidate) => candidate.id === id);
    if (!tab) throw new Error("unknown case tab");
    return tab;
}

export function caseTabHref(caseId: string, id: CaseTabId): string {
    const base = `/cases/${encodeURIComponent(caseId)}`;
    const { slug } = caseTab(id);
    return slug ? `${base}/${slug}` : base;
}

/** Which tab a pathname under /cases/[caseId] shows; Overview for the case root or anything unknown. */
export function caseTabFromPath(pathname: string | null | undefined): CaseTabId {
    const parts = (pathname ?? "").split("?")[0].split("/").filter(Boolean);
    // ["cases", caseId, slug?]
    const slug = parts[0] === "cases" ? (parts[2] ?? "") : "";
    return CASE_TABS.find((tab) => tab.slug === slug)?.id ?? "overview";
}

export function tabsInStage(tabs: CaseTab[], stage: CaseStage): CaseTab[] {
    return tabs.filter((tab) => tab.stage === stage);
}
