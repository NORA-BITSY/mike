import type { CaseViewId } from "@mike/client";
import type { CaseType } from "@/app/lib/mikeApi";
import { caseHasTab, caseTab, caseTabHref, type CaseTabId } from "@/app/lib/caseTabs";

/**
 * Where each workbench view lives. Every case view is a tab with its own
 * route (docs/nora-case-tabs.md), so moving there is a page change. When the
 * navigation layout changes, change this table and nothing else: the
 * assistant and the registry only know view ids.
 */
export type CaseViewTarget = { kind: "route"; href: string };

const TABS: Partial<Record<CaseViewId, CaseTabId>> = {
    "case.overview": "overview",
    "case.docket": "add",
    "case.documents": "documents",
    "case.requests": "requests",
    "case.timeline": "timeline",
    "case.orders": "orders",
    "case.todos": "todos",
    "case.manifest": "missing",
    "case.proof": "proof",
    "case.search": "search",
    "case.write": "write",
    "case.scores": "export",
    "case.people": "people",
};

export function caseViewTarget(view: CaseViewId, caseId: string, caseType?: CaseType): CaseViewTarget {
    switch (view) {
        case "cases":
            return { kind: "route", href: "/cases" };
        case "case.report":
            return { kind: "route", href: `/cases/${encodeURIComponent(caseId)}/report` };
        case "packs":
            return { kind: "route", href: "/jurisdiction-packs" };
        case "settings":
            return { kind: "route", href: "/settings" };
        case "case.tracks":
            // Visits and the plan are a case-type extension; on a case without
            // them the messages track (the one every case keeps) sits under Timeline.
            return {
                kind: "route",
                href: caseTabHref(caseId, caseHasTab(caseTab("visits"), caseType) ? "visits" : "timeline"),
            };
        default:
            return { kind: "route", href: caseTabHref(caseId, TABS[view] ?? "overview") };
    }
}
