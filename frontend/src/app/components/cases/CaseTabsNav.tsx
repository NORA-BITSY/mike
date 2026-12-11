"use client";

import Link from "next/link";
import { FileSearch, Hammer, LayoutDashboard, ListChecks, Search, type LucideIcon } from "lucide-react";
import { LIQUID_GLASS_HOVER_CLASS, LIQUID_GLASS_SELECTED_CLASS } from "@/app/components/ui/liquid-surface";
import { cn } from "@/app/lib/utils";
import { CASE_STAGES, caseTabHref, tabsInStage, type CaseStage, type CaseTab, type CaseTabId } from "@/app/lib/caseTabs";
import type { CaseCounts } from "./caseSummary";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40";

function Count({ value }: { value: number | undefined }) {
    if (!value) return null;
    return (
        <span className="ml-auto shrink-0 text-xs tabular-nums text-gray-600" aria-hidden="true">
            {value}
        </span>
    );
}

/** The link's name says what a count means; the number alone would not. */
function countedName(name: string, id: CaseTabId, count: number | undefined): string | undefined {
    return count ? `${name}, ${count} ${COUNT_LABELS[id] ?? ""}`.trim() : undefined;
}

const COUNT_LABELS: Partial<Record<CaseTabId, string>> = {
    requests: "requests with gaps",
    todos: "open to-dos",
    missing: "open problems",
};

function TabLink({ caseId, tab, count, active }: { caseId: string; tab: CaseTab; count?: number; active: boolean }) {
    return (
        <Link
            href={caseTabHref(caseId, tab.id)}
            title={tab.job}
            aria-current={active ? "page" : undefined}
            aria-label={countedName(tab.label, tab.id, count)}
            className={cn(
                "flex min-h-7 items-center gap-2 rounded-md px-2 py-1 text-sm",
                active ? `${LIQUID_GLASS_SELECTED_CLASS} text-gray-900` : `text-gray-700 ${LIQUID_GLASS_HOVER_CLASS}`,
                FOCUS_RING,
            )}
        >
            <span className="min-w-0 break-words">{tab.label}</span>
            <Count value={count} />
        </Link>
    );
}

/** The case rail on a laptop: Overview, the four stages with their tabs, then People. */
export function CaseTabsNav({
    caseId,
    tabs,
    counts,
    active,
}: {
    caseId: string;
    tabs: CaseTab[];
    counts: CaseCounts;
    active: CaseTabId;
}) {
    const overview = tabs.find((tab) => tab.id === "overview");
    const people = tabs.find((tab) => tab.id === "people");
    return (
        <nav aria-label="Case" className="space-y-4">
            {overview ? <TabLink caseId={caseId} tab={overview} active={active === "overview"} /> : null}
            {CASE_STAGES.map(({ stage, label, question }) => (
                <div key={stage}>
                    <p className="px-2 text-xs font-semibold text-gray-500" id={`case-stage-${stage}`} title={question}>
                        {label}
                    </p>
                    <ul className="mt-1 space-y-0.5" aria-labelledby={`case-stage-${stage}`}>
                        {tabsInStage(tabs, stage).map((tab) => (
                            <li key={tab.id}>
                                <TabLink caseId={caseId} tab={tab} count={counts[tab.id]} active={active === tab.id} />
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
            {people ? (
                <div className="border-t border-gray-100 pt-3">
                    <TabLink caseId={caseId} tab={people} active={active === "people"} />
                </div>
            ) : null}
        </nav>
    );
}

/** The tabs that share a row on a phone: the active tab's stage, or Overview with People. */
export function rowTabs(tabs: CaseTab[], active: CaseTab): CaseTab[] {
    return active.stage ? tabsInStage(tabs, active.stage) : tabs.filter((tab) => tab.stage === null);
}

/** On a phone: the active stage's tabs in a row that scrolls sideways. */
export function CaseStageRow({
    caseId,
    tabs,
    counts,
    active,
}: {
    caseId: string;
    tabs: CaseTab[];
    counts: CaseCounts;
    active: CaseTab;
}) {
    const row = rowTabs(tabs, active);
    return (
        <nav aria-label="Tabs in this stage" className="shrink-0 overflow-x-auto px-4 pb-1 pt-1 md:hidden">
            <ul className="flex gap-1">
                {row.map((tab) => {
                    const current = tab.id === active.id;
                    return (
                        <li key={tab.id} className="shrink-0">
                            <Link
                                href={caseTabHref(caseId, tab.id)}
                                aria-current={current ? "page" : undefined}
                                aria-label={countedName(tab.label, tab.id, counts[tab.id])}
                                className={cn(
                                    "flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-sm",
                                    current ? `${LIQUID_GLASS_SELECTED_CLASS} text-gray-900` : "text-gray-600",
                                    FOCUS_RING,
                                )}
                            >
                                {tab.short}
                                {counts[tab.id] ? (
                                    <span className="text-xs tabular-nums text-gray-500" aria-hidden="true">
                                        {counts[tab.id]}
                                    </span>
                                ) : null}
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}

const STAGE_ICONS: Record<CaseStage | "overview", LucideIcon> = {
    overview: LayoutDashboard,
    gather: FileSearch,
    understand: ListChecks,
    check: Search,
    act: Hammer,
};

/** On a phone: Overview and the four stages in a bar at the bottom. Each stage opens its first tab. */
export function CaseStageBar({ caseId, tabs, active }: { caseId: string; tabs: CaseTab[]; active: CaseTab }) {
    const items: { key: CaseStage | "overview"; label: string; href: string; current: boolean }[] = [
        { key: "overview", label: "Overview", href: caseTabHref(caseId, "overview"), current: active.stage === null },
        ...CASE_STAGES.map(({ stage, label }) => ({
            key: stage,
            label,
            href: caseTabHref(caseId, tabsInStage(tabs, stage)[0]?.id ?? "overview"),
            current: active.stage === stage,
        })),
    ];
    return (
        <nav
            aria-label="Case stages"
            className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
            <ul className="grid grid-cols-5">
                {items.map(({ key, label, href, current }) => {
                    const Icon = STAGE_ICONS[key];
                    return (
                        <li key={key}>
                            <Link
                                href={href}
                                aria-current={current ? "page" : undefined}
                                className={cn(
                                    "flex flex-col items-center gap-0.5 py-2 text-xs",
                                    current ? "font-medium text-gray-900" : "text-gray-500",
                                    FOCUS_RING,
                                )}
                            >
                                <Icon className="h-5 w-5" aria-hidden="true" />
                                {label}
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}
