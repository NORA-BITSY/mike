import type { CaseViewId } from "@mike/client";

/**
 * Where each workbench view is drawn today. The case page is one long page,
 * so most views are a heading to scroll to; the rest are routes. When the
 * navigation layout changes, change this table and nothing else: the
 * assistant and the registry only know view ids.
 */
export type CaseViewTarget = { kind: "route"; href: string } | { kind: "anchor"; elementId: string };

const ANCHORS: Partial<Record<CaseViewId, string>> = {
    "case.overview": "case-summary-heading",
    "case.search": "case-search-heading",
    "case.documents": "case-documents-heading",
    "case.docket": "case-docket-heading",
    "case.orders": "case-requirements-heading",
    "case.manifest": "case-manifest-heading",
    "case.requests": "case-request-gaps-heading",
    "case.tracks": "case-tracks-heading",
    "case.scores": "case-scores-heading",
    "case.people": "case-sides-heading",
};

export function caseViewTarget(view: CaseViewId, caseId: string): CaseViewTarget {
    switch (view) {
        case "cases":
            return { kind: "route", href: "/cases" };
        case "case.report":
            return { kind: "route", href: `/cases/${encodeURIComponent(caseId)}/report` };
        case "packs":
            return { kind: "route", href: "/jurisdiction-packs" };
        case "settings":
            return { kind: "route", href: "/settings" };
        default: {
            const elementId = ANCHORS[view];
            return elementId
                ? { kind: "anchor", elementId }
                : { kind: "route", href: `/cases/${encodeURIComponent(caseId)}` };
        }
    }
}
