"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { FormTextInput } from "@/app/components/ui/form-field";
import {
    getCaseScores,
    type CaseReportPack,
    type CaseScoreBasis,
    type CaseScoreItem,
    type CaseScoresView,
    type CaseScoreSubject,
    type CaseScoring,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const SUBHEADING_CLASS = "text-xs font-medium uppercase tracking-wide text-gray-500";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const BODY_TEXT_CLASS = "break-words text-sm text-gray-700";

export const SUBJECT_LABELS: Record<CaseScoreSubject, string> = {
    agency: "Agency",
    parent: "Parent",
    record: "Record",
};

const OUTCOME_LABELS: Record<CaseScoreBasis["outcome"], string> = {
    met: "Met",
    unmet: "Not met",
    disputed: "Disputed",
    pending: "Pending",
};

const OUTCOME_CLASSES: Record<CaseScoreBasis["outcome"], string> = {
    met: "text-green-700",
    unmet: "text-red-700",
    disputed: "text-amber-700",
    pending: "text-gray-500",
};

const BASIS_LABELS: Record<string, string> = {
    order: "Court order",
    case_plan: "Case plan",
    statute: "Statute",
    agreement: "Agreement",
    other: "Other",
};

/** 0.8333 -> "83%". */
export function percent(score: number | null): string {
    return score === null ? "Not enough on record" : `${Math.round(score * 100)}%`;
}

function ReferenceLine({ reference }: { reference: CaseScoreItem["reference"] }) {
    if (!reference) return <p className={MUTED_TEXT_CLASS}>No published standard is named for this item.</p>;
    const status = reference.verification.status;
    return (
        <p className={MUTED_TEXT_CLASS}>
            Standard: {reference.source}, {reference.item}.{" "}
            {status === "verified" ? (
                "Verified."
            ) : status === "partial" ? (
                "Partly verified."
            ) : (
                <span className="font-medium text-amber-700">Unverified.</span>
            )}
        </p>
    );
}

function ScoreItemCard({ item, printable }: { item: CaseScoreItem; printable: boolean }) {
    const [open, setOpen] = useState(false);
    const showBasis = open || printable;
    const byBasis = item.by_basis ? Object.entries(item.by_basis) : [];
    return (
        <li className="break-inside-avoid">
            <GlassCardUI>
                <div className="space-y-1.5 px-4 py-3">
                    <div className="flex flex-wrap items-baseline gap-2">
                        <p className="min-w-0 flex-1 break-words text-sm font-medium text-gray-900">{item.title}</p>
                        <p className="text-sm font-medium text-gray-900">{percent(item.score)}</p>
                    </div>
                    {item.description ? <p className={BODY_TEXT_CLASS}>{item.description}</p> : null}
                    <ReferenceLine reference={item.reference} />
                    <p className={MUTED_TEXT_CLASS}>
                        {item.met} of {item.counted} met. {item.disputed} disputed, {item.pending} pending.
                        {item.weight === 0 ? " Shown only, not counted in the overall score." : ""}
                    </p>
                    {byBasis.length > 0 ? (
                        <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label={`${item.title} by basis`}>
                            {byBasis.map(([basis, count]) => (
                                <li key={basis} className="text-sm text-gray-700">
                                    {BASIS_LABELS[basis] ?? basis}: {count?.met ?? 0} of {count?.counted ?? 0} met
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    {item.basis.length === 0 ? (
                        <p className={MUTED_TEXT_CLASS}>Nothing on record for this item.</p>
                    ) : (
                        <>
                            {printable ? null : (
                                <PillButtonUI
                                    tone="white"
                                    size="xs"
                                    aria-expanded={open}
                                    onClick={() => setOpen((value) => !value)}
                                    className="print:hidden"
                                >
                                    {open ? "Hide what was counted" : `Show what was counted (${item.basis.length})`}
                                </PillButtonUI>
                            )}
                            {showBasis ? (
                                <ul className="space-y-1" aria-label={`What ${item.title} counted`}>
                                    {item.basis.map((row) => (
                                        <li key={`${row.kind}:${row.id}`} className="text-sm text-gray-700">
                                            <span className="break-words">{row.label}</span>
                                            {" · "}
                                            <span className={cn("font-medium", OUTCOME_CLASSES[row.outcome])}>
                                                {OUTCOME_LABELS[row.outcome]}
                                            </span>
                                            {row.note ? <span className="text-gray-500"> · {row.note}</span> : null}
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                        </>
                    )}
                </div>
            </GlassCardUI>
        </li>
    );
}

/**
 * The scores themselves, without loading: shared by the workspace section and
 * the printable report. `printable` lists every basis row instead of folding
 * them away.
 */
export function ScoringView({
    scoring,
    pack,
    printable = false,
}: {
    scoring: CaseScoring | null;
    pack: CaseReportPack;
    printable?: boolean;
}) {
    if (!scoring) {
        return (
            <p className={MUTED_TEXT_CLASS}>
                {pack
                    ? "This case's jurisdiction pack does not define scores."
                    : "No jurisdiction pack covers this case, so there are no scores."}
            </p>
        );
    }
    return (
        <div className="space-y-4">
            <div
                role="note"
                aria-label="What these scores mean"
                className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
                <p className="font-medium">{scoring.title}</p>
                <p className="break-words">{scoring.disclaimer}</p>
                <p>These scores rate practice against a published standard. They are not a legal finding.</p>
            </div>

            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3 print:grid-cols-3" aria-label="Scores by subject">
                {scoring.subjects.map((subject) => (
                    <li key={subject.subject} className="break-inside-avoid">
                        <GlassCardUI>
                            <div className="space-y-0.5 px-4 py-3">
                                <p className={SUBHEADING_CLASS}>{SUBJECT_LABELS[subject.subject]}</p>
                                <p className="text-lg font-medium text-gray-900">{percent(subject.score)}</p>
                                <p className={MUTED_TEXT_CLASS}>
                                    {subject.items_scored} of {subject.items_total} items scored
                                </p>
                            </div>
                        </GlassCardUI>
                    </li>
                ))}
            </ul>

            {(["agency", "parent", "record"] as const).map((subject) => {
                const items = scoring.items.filter((item) => item.subject === subject);
                if (items.length === 0) return null;
                return (
                    <div key={subject} className="space-y-2">
                        <h3 className={SUBHEADING_CLASS}>{SUBJECT_LABELS[subject]} items</h3>
                        <ul className="space-y-2">
                            {items.map((item) => (
                                <ScoreItemCard key={item.id} item={item} printable={printable} />
                            ))}
                        </ul>
                    </div>
                );
            })}
        </div>
    );
}

/** The scoring section of the case workspace. */
export function CaseScores({ caseId }: { caseId: string }) {
    const [data, setData] = useState<CaseScoresView | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [asOf, setAsOf] = useState<string | undefined>(undefined);
    const [draftDate, setDraftDate] = useState("");

    const load = useCallback(async () => {
        try {
            const view = await getCaseScores(caseId, asOf);
            setData(view);
            setDraftDate((current) => current || view.as_of);
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this case's scores."));
        }
    }, [caseId, asOf]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the scores for this case; state is set only after the request settles
        void load();
    }, [load]);

    function applyDate(event: FormEvent) {
        event.preventDefault();
        setAsOf(draftDate || undefined);
    }

    const reportHref = `/cases/${encodeURIComponent(caseId)}/report${data ? `?as_of=${encodeURIComponent(data.as_of)}` : ""}`;

    return (
        <section aria-labelledby="case-scores-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-scores-heading" className={cn("min-w-0 flex-1", SECTION_HEADING_CLASS)}>
                    Scores and report
                </h2>
                <Link
                    href={reportHref}
                    className="rounded-full border border-gray-200 bg-white px-3 py-1 text-sm text-gray-700 hover:bg-gray-50"
                >
                    Report, sign-offs and downloads
                </Link>
            </div>

            <form className="flex flex-wrap items-end gap-2" onSubmit={applyDate}>
                <label htmlFor="case-scores-as-of" className="text-sm text-gray-700">
                    As of
                </label>
                <FormTextInput
                    id="case-scores-as-of"
                    type="date"
                    value={draftDate}
                    onChange={(event) => setDraftDate(event.target.value)}
                    className="w-44"
                />
                <PillButtonUI tone="white" size="sm" type="submit">
                    Show
                </PillButtonUI>
            </form>

            {loadError ? (
                <GlassCardUI>
                    <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
                        <p className={cn("min-w-0 flex-1", MUTED_TEXT_CLASS)}>{loadError}</p>
                        <PillButtonUI tone="white" size="sm" onClick={() => void load()}>
                            Try again
                        </PillButtonUI>
                    </div>
                </GlassCardUI>
            ) : data === null ? (
                <div className="space-y-2" aria-busy="true">
                    <span className="block h-8 w-80 max-w-full animate-pulse rounded-full bg-gray-200" />
                </div>
            ) : (
                <>
                    <p className={MUTED_TEXT_CLASS}>As of {data.as_of}.</p>
                    <ScoringView scoring={data.scoring} pack={data.pack} />
                </>
            )}
        </section>
    );
}
