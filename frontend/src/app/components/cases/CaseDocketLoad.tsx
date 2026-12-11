"use client";

import { useCallback, useEffect, useState } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import {
    adoptCaseProposal,
    listCaseDocketLoads,
    listCaseProposals,
    startCaseDocketLoad,
    type CaseDocketLoad as CaseDocketLoadJob,
    type CaseMembership,
    type CaseProposal,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const LOAD_POLL_MS = 4000;

/** Plain sentences for the codes a load can stop with. */
const LOAD_ERRORS: Record<string, string> = {
    not_on_case: "You are no longer on this case.",
    case_closed: "The case is closed.",
    no_pack: "No jurisdiction pack covers this case.",
    not_found: "The document was withdrawn.",
    not_pdf: "Only PDFs can be loaded.",
    unreadable_pdf: "The PDF could not be read.",
    load_failed: "Loading failed. Try again.",
};

export function summarizeLoads(loads: CaseDocketLoadJob[]): {
    running: number;
    failed: number;
    done: number;
    parts: number;
    proposed: number;
    unsigned: number;
    open: number;
} {
    const out = { running: 0, failed: 0, done: 0, parts: 0, proposed: 0, unsigned: 0, open: 0 };
    for (const load of loads) {
        if (load.status === "pending" || load.status === "running") out.running++;
        else if (load.status === "failed") out.failed++;
        else out.done++;
        out.parts += load.summary?.parts_filed ?? 0;
        out.proposed += (load.summary?.types_proposed ?? 0) + (load.summary?.facts_proposed ?? 0);
        out.unsigned += load.summary?.unsigned_orders ?? 0;
        out.open += load.summary?.undecided_pairs ?? 0;
    }
    return out;
}

function confidenceLabel(value: number | null): string | null {
    if (value === null) return null;
    if (value >= 0.9) return "high confidence";
    if (value >= 0.7) return "medium confidence";
    return "low confidence";
}

/**
 * Load the side's filed docket: split bundles into their documents, say what
 * each is and read the facts it states. What the loader finds stays a
 * private proposal of this side until someone adopts it, so nothing is
 * shared or counted by accident.
 */
export function CaseDocketLoad({ caseId, seat }: { caseId: string; seat: CaseMembership }) {
    const [loads, setLoads] = useState<CaseDocketLoadJob[]>([]);
    const [proposals, setProposals] = useState<CaseProposal[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const canWrite = seat.status === "active";

    const load = useCallback(async () => {
        try {
            const [jobs, open] = await Promise.all([listCaseDocketLoads(caseId), listCaseProposals(caseId)]);
            setLoads(jobs);
            setProposals(open);
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this case's docket proposals."));
        }
    }, [caseId]);

    useEffect(() => {
        void load();
    }, [load]);

    const summary = summarizeLoads(loads);
    useEffect(() => {
        if (summary.running === 0) return;
        const timer = setTimeout(() => void load(), LOAD_POLL_MS);
        return () => clearTimeout(timer);
    }, [summary.running, load, loads]);

    const start = async () => {
        setActionError(null);
        setBusy("start");
        try {
            await startCaseDocketLoad(caseId);
            await load();
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not start loading the docket."));
        } finally {
            setBusy(null);
        }
    };

    const adopt = async (proposal: CaseProposal) => {
        setActionError(null);
        setBusy(proposal.entry_id);
        try {
            await adoptCaseProposal(caseId, proposal.entry_id);
            await load();
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not adopt that proposal."));
        } finally {
            setBusy(null);
        }
    };

    const failures = loads.filter((job) => job.status === "failed");

    return (
        <section aria-labelledby="case-docket-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-docket-heading" className={cn("min-w-0 flex-1", SECTION_HEADING_CLASS)}>
                    Load a court docket
                </h2>
                {canWrite ? (
                    <PillButtonUI
                        tone="white"
                        size="sm"
                        type="button"
                        disabled={busy !== null || summary.running > 0}
                        onClick={() => void start()}
                    >
                        {summary.running > 0 ? "Loading…" : "Load our filed PDFs"}
                    </PillButtonUI>
                ) : null}
            </div>
            <p className={MUTED_TEXT_CLASS}>
                Reads each PDF your side filed, splits a bundle into the documents it holds, and proposes what each
                document is and which facts it states. Proposals are private to your side until you adopt them.
            </p>

            {actionError ? (
                <p role="alert" className="text-sm text-red-700">
                    {actionError}
                </p>
            ) : null}

            {loadError ? (
                <GlassCardUI>
                    <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
                        <p className={cn("min-w-0 flex-1", MUTED_TEXT_CLASS)}>{loadError}</p>
                        <PillButtonUI tone="white" size="sm" type="button" onClick={() => void load()}>
                            Try again
                        </PillButtonUI>
                    </div>
                </GlassCardUI>
            ) : proposals === null ? (
                <div className="space-y-2" aria-busy="true">
                    {[1, 2].map((placeholder) => (
                        <GlassCardUI key={placeholder}>
                            <div className="space-y-1.5 px-4 py-3">
                                <span className="block h-4 w-64 max-w-full animate-pulse rounded bg-gray-200" />
                                <span className="block h-3 w-80 max-w-full animate-pulse rounded bg-gray-200" />
                            </div>
                        </GlassCardUI>
                    ))}
                </div>
            ) : (
                <>
                    {loads.length ? (
                        <p className={MUTED_TEXT_CLASS} aria-live="polite">
                            {summary.running ? `${summary.running} still loading. ` : ""}
                            {summary.done} loaded
                            {summary.parts ? `, ${summary.parts} documents cut from bundles` : ""}
                            {summary.unsigned ? `, ${summary.unsigned} unsigned orders left untyped` : ""}
                            {summary.failed ? `, ${summary.failed} failed` : ""}.
                        </p>
                    ) : null}
                    {failures.length ? (
                        <ul className="space-y-1 text-sm text-red-700">
                            {failures.slice(0, 5).map((job) => (
                                <li key={job.id}>{LOAD_ERRORS[job.error ?? "load_failed"] ?? LOAD_ERRORS.load_failed}</li>
                            ))}
                        </ul>
                    ) : null}
                    {proposals.length === 0 ? (
                        <p className={MUTED_TEXT_CLASS}>No open proposals.</p>
                    ) : (
                        <ul className="space-y-2" aria-label="Open proposals">
                            {proposals.map((proposal) => (
                                <li key={proposal.entry_id}>
                                    <GlassCardUI>
                                        <div className="flex flex-wrap items-start gap-3 px-4 py-3">
                                            <div className="min-w-0 flex-1 space-y-1">
                                                <p className="break-words text-sm text-gray-900">
                                                    {proposal.kind === "document_type" ? "Document type: " : ""}
                                                    {proposal.text}
                                                    {proposal.item_key ? ` (${proposal.item_key})` : ""}
                                                </p>
                                                <p className="break-words text-xs text-gray-500">
                                                    {proposal.document_title ?? "A case document"}
                                                    {proposal.page ? `, page ${proposal.page}` : ""}
                                                    {confidenceLabel(proposal.confidence)
                                                        ? ` · ${confidenceLabel(proposal.confidence)}`
                                                        : ""}
                                                </p>
                                                {proposal.quote ? (
                                                    <p className="break-words text-xs italic text-gray-500">
                                                        “{proposal.quote}”
                                                    </p>
                                                ) : null}
                                            </div>
                                            {canWrite ? (
                                                <PillButtonUI
                                                    tone="white"
                                                    size="sm"
                                                    type="button"
                                                    disabled={busy !== null}
                                                    aria-label={`Adopt and share: ${proposal.text}`}
                                                    onClick={() => void adopt(proposal)}
                                                >
                                                    Adopt
                                                </PillButtonUI>
                                            ) : null}
                                        </div>
                                    </GlassCardUI>
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
        </section>
    );
}
