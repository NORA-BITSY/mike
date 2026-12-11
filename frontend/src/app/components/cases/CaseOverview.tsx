"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { GlassCardUI } from "@mike/ui";
import { getCaseTimeline, type CaseTimelineEvent } from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";
import { CASE_STAGES, caseTabHref, tabsInStage, type CaseTabId } from "@/app/lib/caseTabs";
import { ROLE_LABELS, CASE_TYPE_LABELS } from "./caseLabels";
import { openTodos, type CaseSummary } from "./caseSummary";
import { useCaseWorkspace } from "./CaseWorkspace";

const SECTION_HEADING_CLASS = "mb-3 text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const LINK_CLASS =
    "rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400";

export interface NextItem {
    key: string;
    when: string | null;
    text: string;
    /** Where the line leads, said in words. */
    goes: string;
    tab: CaseTabId;
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/**
 * "What needs you next": deadlines, to-dos with a date, open problems and
 * request gaps, soonest first, each naming the tab it opens. Built only from
 * what the summary already holds; nothing here is inferred.
 */
export function nextItems(summary: CaseSummary | null, limit = 8): NextItem[] {
    if (!summary) return [];
    const dated: NextItem[] = [];
    for (const clock of summary.manifest?.clocks ?? []) {
        if (clock.satisfied) continue;
        dated.push({
            key: `clock:${clock.clockId}:${clock.instanceKey ?? ""}`,
            when: clock.dueOn,
            text: clock.daysRemaining < 0 ? `${clock.title} (past due)` : clock.title,
            goes: "Deadline",
            tab: "todos",
        });
    }
    for (const requirement of openTodos(summary.board)) {
        const due = requirement.terms.body.due;
        if (due?.kind !== "date") continue;
        dated.push({
            key: `todo:${requirement.id}`,
            when: due.on,
            text: requirement.terms.body.action,
            goes: "To-do",
            tab: "todos",
        });
    }
    dated.sort((a, b) => (a.when ?? "").localeCompare(b.when ?? ""));

    const undated: NextItem[] = [];
    for (const request of summary.gaps?.requests ?? []) {
        if (request.status !== "gaps") continue;
        const missing = request.missing.length;
        undated.push({
            key: `request:${request.entry_id}`,
            when: null,
            text: `${request.title}: ${missing === 1 ? "1 item" : `${missing} items`} not back yet`,
            goes: "Request",
            tab: "requests",
        });
    }
    const flags = (summary.manifest?.flags ?? [])
        .filter((flag) => flag.state === "open")
        .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));
    for (const flag of flags) {
        undated.push({ key: `flag:${flag.key}`, when: null, text: flag.title, goes: "Missing", tab: "missing" });
    }
    return [...dated, ...undated].slice(0, limit);
}

function formatDay(value: string): string {
    const date = new Date(`${value.slice(0, 10)}T00:00:00`);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** The Overview tab: the case at a glance and what needs the person next. */
export function CaseOverview() {
    const { caseId, seat, tabs, summary, counts } = useCaseWorkspace();
    const [recent, setRecent] = useState<CaseTimelineEvent[] | null>(null);

    useEffect(() => {
        let live = true;
        getCaseTimeline(caseId)
            .then((result) => {
                if (live) setRecent([...result.timeline.events].sort((a, b) => b.on.localeCompare(a.on)).slice(0, 3));
            })
            .catch(() => {
                if (live) setRecent([]);
            });
        return () => {
            live = false;
        };
    }, [caseId]);

    const items = nextItems(summary);

    return (
        <>
            <section aria-labelledby="case-summary-heading">
                <h1 id="case-summary-heading" className="break-words text-lg font-medium text-gray-900">
                    {seat.title}
                </h1>
                <p className={MUTED_TEXT_CLASS}>
                    {CASE_TYPE_LABELS[seat.case_type ?? "chips"]} · {seat.jurisdiction}
                    {seat.case_number ? ` · No. ${seat.case_number}` : ""}
                    {seat.status === "closed" ? " · Closed" : ""}
                </p>
                <p className={MUTED_TEXT_CLASS}>
                    You are on the {seat.side_label} side as {ROLE_LABELS[seat.role].toLowerCase()}
                    {seat.is_admin ? ", and an admin of it" : ""}.
                </p>
            </section>

            <section aria-labelledby="case-next-heading">
                <h2 id="case-next-heading" className={SECTION_HEADING_CLASS}>
                    What needs you next
                </h2>
                {summary === null ? (
                    <div className="space-y-2" aria-busy="true">
                        {[1, 2, 3].map((placeholder) => (
                            <span key={placeholder} className="block h-10 animate-pulse rounded-xl bg-gray-100" />
                        ))}
                    </div>
                ) : items.length === 0 ? (
                    <p className={MUTED_TEXT_CLASS}>
                        Nothing is due and nothing is flagged.{" "}
                        <Link href={caseTabHref(caseId, "add")} className={cn(LINK_CLASS, "text-blue-700 hover:underline")}>
                            Add documents
                        </Link>{" "}
                        to start, or check the stages below.
                    </p>
                ) : (
                    <GlassCardUI>
                        <ul className="divide-y divide-gray-100" aria-label="What needs you next">
                            {items.map((item) => (
                                <li key={item.key}>
                                    <Link
                                        href={caseTabHref(caseId, item.tab)}
                                        className={cn(
                                            LINK_CLASS,
                                            "grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-start gap-3 px-4 py-2.5 text-sm hover:bg-gray-50",
                                        )}
                                    >
                                        <span className="tabular-nums text-gray-500">{item.when ? formatDay(item.when) : "—"}</span>
                                        <span className="break-words text-gray-900">{item.text}</span>
                                        <span className="flex items-center gap-0.5 whitespace-nowrap text-gray-500">
                                            {item.goes}
                                            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                                        </span>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    </GlassCardUI>
                )}
            </section>

            <section aria-labelledby="case-stages-heading">
                <h2 id="case-stages-heading" className={SECTION_HEADING_CLASS}>
                    Stages of this case
                </h2>
                <ul className="grid grid-cols-1 gap-3 @min-[36rem]:grid-cols-2">
                    {CASE_STAGES.map(({ stage, label, question }) => {
                        const stageTabs = tabsInStage(tabs, stage);
                        return (
                            <li key={stage}>
                                <GlassCardUI>
                                    <div className="space-y-1.5 px-4 py-3">
                                        <p className="text-sm font-medium text-gray-900">{label}</p>
                                        <p className={MUTED_TEXT_CLASS}>{question}</p>
                                        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                                            {stageTabs.map((tab) => (
                                                <li key={tab.id}>
                                                    <Link
                                                        href={caseTabHref(caseId, tab.id)}
                                                        className={cn(LINK_CLASS, "text-blue-700 hover:underline")}
                                                    >
                                                        {tab.label}
                                                        {counts[tab.id] ? ` (${counts[tab.id]})` : ""}
                                                    </Link>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                </GlassCardUI>
                            </li>
                        );
                    })}
                </ul>
            </section>

            <section aria-labelledby="case-recent-heading">
                <h2 id="case-recent-heading" className={SECTION_HEADING_CLASS}>
                    Latest on the timeline
                </h2>
                {recent === null ? (
                    <span className="block h-10 animate-pulse rounded-xl bg-gray-100" aria-busy="true" />
                ) : recent.length === 0 ? (
                    <p className={MUTED_TEXT_CLASS}>No dated events yet.</p>
                ) : (
                    <ul className="space-y-1 text-sm">
                        {recent.map((event) => (
                            <li key={event.key} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3">
                                <span className="tabular-nums text-gray-500">{formatDay(event.on)}</span>
                                <span className="break-words text-gray-800">
                                    {event.source === "document" ? `Filed: ${event.title}` : event.title}
                                </span>
                            </li>
                        ))}
                        <li>
                            <Link
                                href={caseTabHref(caseId, "timeline")}
                                className={cn(LINK_CLASS, "text-blue-700 hover:underline")}
                            >
                                See the whole timeline
                            </Link>
                        </li>
                    </ul>
                )}
            </section>
        </>
    );
}
