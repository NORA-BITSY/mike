"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { PageHeader } from "@/app/components/shared/PageHeader";
import { PageSheet } from "@/app/components/shared/PageSheet";
import {
    getCaseBoard,
    getCaseDetail,
    getCaseManifest,
    getCaseRequestGaps,
    MikeApiError,
    type CaseDetail,
    type CaseMembership,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import { caseAssistantEnabled } from "@/app/lib/caseAssistant/flag";
import { CaseAssistantRail } from "./CaseAssistantRail";
import { CaseTabsNav, CaseStageBar, CaseStageRow } from "./CaseTabsNav";
import { countsFromSummary, type CaseCounts, type CaseSummary } from "./caseSummary";
import { caseTab, caseTabFromPath, visibleCaseTabs, type CaseTab } from "@/app/lib/caseTabs";

const MUTED_TEXT_CLASS = "text-sm text-gray-500";

interface CaseWorkspaceValue {
    caseId: string;
    detail: CaseDetail;
    seat: CaseMembership;
    tabs: CaseTab[];
    summary: CaseSummary | null;
    counts: CaseCounts;
    reload: () => Promise<void>;
    reloadSummary: () => Promise<void>;
    /** Opens the case assistant (the side column on a wide screen, a sheet otherwise); false when it is off. */
    openAssistant: (() => void) | null;
}

const CaseWorkspaceContext = createContext<CaseWorkspaceValue | null>(null);

export function useCaseWorkspace(): CaseWorkspaceValue {
    const value = useContext(CaseWorkspaceContext);
    if (!value) throw new Error("useCaseWorkspace outside CaseWorkspace");
    return value;
}

/**
 * The frame around every tab of one case: the header, the case rail grouped
 * by stage (a bottom bar and a row of tabs on a phone), and the case
 * assistant's column. Each tab is its own route; the page inside renders
 * only its tab's content.
 */
export function CaseWorkspace({ caseId, children }: { caseId: string; children: ReactNode }) {
    const router = useRouter();
    const pathname = usePathname();
    const [detail, setDetail] = useState<CaseDetail | null>(null);
    const [summary, setSummary] = useState<CaseSummary | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [notFound, setNotFound] = useState(false);
    const [assistantOpen, setAssistantOpen] = useState(false);
    const assistant = caseAssistantEnabled();

    const load = useCallback(async () => {
        try {
            setDetail(await getCaseDetail(caseId));
            setLoadError(null);
            setNotFound(false);
        } catch (error) {
            if (error instanceof MikeApiError && error.status === 404) {
                setNotFound(true);
            } else {
                setLoadError(userFacingApiError(error, "Could not load this case."));
            }
        }
    }, [caseId]);

    const loadSummary = useCallback(async () => {
        const [board, manifest, gaps] = await Promise.all([
            getCaseBoard(caseId).catch(() => null),
            getCaseManifest(caseId).catch(() => null),
            getCaseRequestGaps(caseId).catch(() => null),
        ]);
        setSummary({ board, manifest, gaps });
    }, [caseId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the case once per case; state is set only after the requests settle
        void load();
        void loadSummary();
    }, [load, loadSummary]);

    const seat = detail?.case ?? null;
    const tabs = useMemo(() => visibleCaseTabs(seat?.case_type), [seat?.case_type]);
    const counts = useMemo(() => countsFromSummary(summary), [summary]);
    const activeId = caseTabFromPath(pathname);
    // An extension tab opened on a case type without it shows Overview's name, not a tab it lacks.
    const active = tabs.find((tab) => tab.id === activeId) ?? caseTab("overview");
    const openAssistant = useCallback(() => {
        const input = document.getElementById("case-assistant-input");
        if (input && input.offsetParent !== null) input.focus();
        else setAssistantOpen(true);
    }, []);

    const value = useMemo<CaseWorkspaceValue | null>(
        () =>
            detail && seat
                ? {
                      caseId,
                      detail,
                      seat,
                      tabs,
                      summary,
                      counts,
                      reload: load,
                      reloadSummary: loadSummary,
                      openAssistant: assistant ? openAssistant : null,
                  }
                : null,
        [assistant, caseId, counts, detail, load, loadSummary, openAssistant, seat, summary, tabs],
    );

    const loading = !detail && !loadError && !notFound;

    return (
        <PageSheet>
            <PageHeader
                shrink
                loading={loading}
                breadcrumbs={[
                    { label: "My cases", onClick: () => router.push("/cases") },
                    {
                        label: seat?.title,
                        loading,
                        skeletonClassName: "w-40",
                        onClick: active.id === "overview" ? undefined : () => router.push(`/cases/${encodeURIComponent(caseId)}`),
                    },
                    ...(seat && active.id !== "overview" ? [{ label: active.label }] : []),
                ]}
            />
            <div className="flex min-h-0 flex-1">
                {value ? (
                    <aside aria-label="Case tabs" className="hidden w-56 shrink-0 overflow-y-auto px-3 pb-6 pt-2 md:block">
                        <CaseTabsNav caseId={caseId} tabs={tabs} counts={counts} active={active.id} />
                    </aside>
                ) : null}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {value ? <CaseStageRow caseId={caseId} tabs={tabs} counts={counts} active={active} /> : null}
                    <div
                        className={cn(
                            "@container min-h-0 flex-1 overflow-y-auto px-4 pt-2 md:px-6 md:pb-8",
                            // Room for the phone's bottom bar.
                            "pb-24",
                        )}
                    >
                        <div className="mx-auto max-w-3xl space-y-8">
                            {notFound ? (
                                <p className={MUTED_TEXT_CLASS} role="alert">
                                    This case does not exist, or you are not on it.{" "}
                                    <Link href="/cases" className="text-blue-700 underline">
                                        Back to my cases
                                    </Link>
                                </p>
                            ) : loadError ? (
                                <GlassCardUI>
                                    <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
                                        <p className={cn("min-w-0 flex-1", MUTED_TEXT_CLASS)}>{loadError}</p>
                                        <PillButtonUI tone="white" size="sm" onClick={() => void load()}>
                                            Try again
                                        </PillButtonUI>
                                    </div>
                                </GlassCardUI>
                            ) : !value ? (
                                <div className="space-y-3" aria-busy="true">
                                    {[1, 2].map((placeholder) => (
                                        <GlassCardUI key={placeholder}>
                                            <div className="space-y-1.5 px-4 py-3">
                                                <span className="block h-4 w-32 max-w-full animate-pulse rounded bg-gray-200" />
                                                <span className="block h-3 w-48 max-w-full animate-pulse rounded bg-gray-200" />
                                            </div>
                                        </GlassCardUI>
                                    ))}
                                </div>
                            ) : (
                                <CaseWorkspaceContext.Provider value={value}>{children}</CaseWorkspaceContext.Provider>
                            )}
                        </div>
                    </div>
                </div>
                {assistant && value ? (
                    <aside aria-label="Case assistant" className="hidden w-80 shrink-0 border-l border-gray-200 lg:block">
                        <CaseAssistantRail caseId={caseId} caseType={seat?.case_type} />
                    </aside>
                ) : null}
            </div>
            {value ? <CaseStageBar caseId={caseId} tabs={tabs} active={active} /> : null}
            {assistant && value ? (
                assistantOpen ? (
                    <div className="fixed inset-x-0 bottom-0 z-50 h-[75vh] border-t border-gray-200 shadow-lg lg:hidden">
                        <CaseAssistantRail
                            caseId={caseId}
                            caseType={seat?.case_type}
                            onClose={() => setAssistantOpen(false)}
                        />
                    </div>
                ) : (
                    <div className="fixed bottom-20 right-4 z-40 md:bottom-4 lg:hidden">
                        <PillButtonUI tone="black" size="sm" onClick={() => setAssistantOpen(true)}>
                            Case assistant
                        </PillButtonUI>
                    </div>
                )
            ) : null}
        </PageSheet>
    );
}
