"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText } from "lucide-react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
import { getCaseTimeline, type CaseCitation, type CaseTimeline } from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import { openCaseDocumentAtPage } from "./CaseSearch";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";

type Filter = "all" | "document" | "order" | "entry";

const FILTERS: { value: Filter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "document", label: "Filings" },
    { value: "order", label: "Orders" },
    { value: "entry", label: "Statements" },
];

/** A cited page as a button that opens the document there; a citation the reader cannot open is plain text. */
export function CitationLink({
    caseId,
    cite,
    onError,
}: {
    caseId: string;
    cite: CaseCitation;
    onError: (message: string) => void;
}) {
    const text = `${cite.title ?? "A document you cannot open"}${cite.page === null ? "" : `, page ${cite.page}`}`;
    if (!cite.usable) return <span className="text-gray-500">{text}</span>;
    return (
        <button
            type="button"
            onClick={() =>
                void openCaseDocumentAtPage(caseId, cite.case_document_id, cite.page ?? 1).catch((error) =>
                    onError(userFacingApiError(error, "Could not open that document.")),
                )
            }
            className="inline-flex items-center gap-1 rounded text-left text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
        >
            <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
            {text}
            <span className="sr-only"> (opens the document in a new tab)</span>
        </button>
    );
}

/** The Timeline tab: every dated event on the case, newest last, each with the pages it rests on. */
export function CaseTimelinePanel({ caseId, sideLabel }: { caseId: string; sideLabel: (id: string) => string }) {
    const [timeline, setTimeline] = useState<CaseTimeline | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [openError, setOpenError] = useState<string | null>(null);
    const [filter, setFilter] = useState<Filter>("all");

    const load = useCallback(async () => {
        try {
            setTimeline((await getCaseTimeline(caseId)).timeline);
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this case's timeline."));
        }
    }, [caseId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the timeline for this case; state is set only after the request settles
        void load();
    }, [load]);

    const events = useMemo(
        () => (timeline?.events ?? []).filter((event) => filter === "all" || event.source === filter),
        [timeline, filter],
    );

    return (
        <section aria-labelledby="case-timeline-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-timeline-heading" className={cn("min-w-0 flex-1", SECTION_HEADING_CLASS)}>
                    Timeline
                </h2>
                <ModalSegmentedToggle size="sm" value={filter} onChange={setFilter} options={FILTERS} className="w-72" />
            </div>
            {timeline ? <p className={MUTED_TEXT_CLASS}>{timeline.limit}</p> : null}
            {openError ? (
                <p role="alert" className="text-sm text-red-600">
                    {openError}
                </p>
            ) : null}
            {loadError ? (
                <GlassCardUI>
                    <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
                        <p className={cn("min-w-0 flex-1", MUTED_TEXT_CLASS)}>{loadError}</p>
                        <PillButtonUI tone="white" size="sm" onClick={() => void load()}>
                            Try again
                        </PillButtonUI>
                    </div>
                </GlassCardUI>
            ) : timeline === null ? (
                <div className="space-y-2" aria-busy="true">
                    {[1, 2, 3].map((placeholder) => (
                        <span key={placeholder} className="block h-12 animate-pulse rounded-xl bg-gray-100" />
                    ))}
                </div>
            ) : events.length === 0 ? (
                <p className={MUTED_TEXT_CLASS}>
                    {filter === "all" ? "No dated filings, orders or statements yet." : "Nothing of this kind is dated yet."}
                </p>
            ) : (
                <ol className="space-y-2" aria-label="Events, oldest first">
                    {events.map((event) => (
                        <li key={event.key}>
                            <GlassCardUI>
                                <div className="grid grid-cols-1 gap-1 px-4 py-3 @min-[32rem]:grid-cols-[7rem_minmax(0,1fr)]">
                                    <p className="text-sm tabular-nums text-gray-500">{event.on}</p>
                                    <div className="min-w-0 space-y-1">
                                        <p className="break-words text-sm text-gray-900">
                                            {event.source === "document" ? `Filed: ${event.title}` : event.title}
                                        </p>
                                        <p className={cn(MUTED_TEXT_CLASS, "break-words")}>
                                            {[
                                                sideLabel(event.side_id),
                                                event.visibility === "shared" ? "All sides" : "Your side only",
                                            ].join(" · ")}
                                        </p>
                                        {event.citations.length > 0 ? (
                                            <ul className="space-y-0.5 text-sm">
                                                {event.citations.map((cite, index) => (
                                                    <li key={`${cite.case_document_id}:${cite.page ?? ""}:${index}`}>
                                                        <CitationLink caseId={caseId} cite={cite} onError={setOpenError} />
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : null}
                                    </div>
                                </div>
                            </GlassCardUI>
                        </li>
                    ))}
                </ol>
            )}
            {timeline && timeline.undated.length > 0 ? (
                <p className={MUTED_TEXT_CLASS}>
                    {timeline.undated.length === 1
                        ? "1 statement has no date and is not on the timeline."
                        : `${timeline.undated.length} statements have no date and are not on the timeline.`}
                </p>
            ) : null}
        </section>
    );
}
