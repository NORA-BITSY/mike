"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { FORM_CONTROL_GLASS_CLASS } from "@/app/components/ui/form-field";
import {
    checkCaseSafety,
    getCaseReport,
    type CaseProofLine,
    type CaseProofReport,
    type CaseSafetyFlag,
} from "@/app/lib/mikeApi";
import { caseTabHref } from "@/app/lib/caseTabs";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import { PROOF_REASON_LABELS, SAFETY_CATEGORY_LABELS } from "./CaseReport";
import { CitationLink } from "./CaseTimelinePanel";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const MAX_CHECK = 4000;

/** Loads the proof part of the case report: what is supported by a cited page and what is not yet. */
export function useCaseProof(caseId: string) {
    const [proof, setProof] = useState<CaseProofReport | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const load = useCallback(async () => {
        try {
            setProof((await getCaseReport(caseId)).report.proof);
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load what this case can prove."));
        }
    }, [caseId]);
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load once per case; state is set only after the request settles
        void load();
    }, [load]);
    return { proof, loadError, reload: load };
}

function SafetyNotes({ flags }: { flags: CaseSafetyFlag[] }) {
    if (flags.length === 0) return null;
    return (
        <ul className="space-y-0.5 text-sm text-amber-800">
            {flags.map((flag) => (
                <li key={flag.category} title={flag.note}>
                    {SAFETY_CATEGORY_LABELS[flag.category]}
                    {flag.severity === "medium" ? "" : ` (${flag.severity})`}
                </li>
            ))}
        </ul>
    );
}

function ProofList({
    caseId,
    lines,
    supported,
    sideLabel,
    onOpenError,
}: {
    caseId: string;
    lines: CaseProofLine[];
    supported: boolean;
    sideLabel: (id: string) => string;
    onOpenError: (message: string) => void;
}) {
    return (
        <ul className="space-y-2">
            {lines.map((line) => (
                <li key={line.entry_id}>
                    <GlassCardUI>
                        <div className="space-y-1 px-4 py-3">
                            <p className="break-words text-sm text-gray-900">{line.text}</p>
                            <p className={cn(MUTED_TEXT_CLASS, "break-words")}>
                                {[line.on ?? "No date", sideLabel(line.side_id)].join(" · ")}
                            </p>
                            {supported ? (
                                <ul className="space-y-0.5 text-sm">
                                    {line.citations
                                        .filter((cite) => cite.usable)
                                        .map((cite, index) => (
                                            <li key={`${cite.case_document_id}:${cite.page ?? ""}:${index}`}>
                                                <CitationLink caseId={caseId} cite={cite} onError={onOpenError} />
                                            </li>
                                        ))}
                                </ul>
                            ) : (
                                <p className="text-sm text-gray-700">
                                    {line.reasons
                                        .map((reason) =>
                                            reason === "disputed" && line.disputed_by.length > 0
                                                ? `Disputed by ${line.disputed_by.map(sideLabel).join(", ")}`
                                                : PROOF_REASON_LABELS[reason],
                                        )
                                        .join("; ")}
                                </p>
                            )}
                            <SafetyNotes flags={line.safety} />
                        </div>
                    </GlassCardUI>
                </li>
            ))}
        </ul>
    );
}

/**
 * A box to check wording before it is shared or filed. The check runs on the
 * server and only flags wording; it is not legal advice and it stores nothing.
 */
export function SafetyCheck({ caseId }: { caseId: string }) {
    const [text, setText] = useState("");
    const [cited, setCited] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ flags: CaseSafetyFlag[]; clear: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!text.trim()) return;
        setBusy(true);
        setError(null);
        try {
            setResult(await checkCaseSafety(caseId, { text: text.trim(), cited }));
        } catch (failure) {
            setError(userFacingApiError(failure, "Could not check that wording."));
        } finally {
            setBusy(false);
        }
    }

    return (
        <section aria-labelledby="case-safety-heading">
            <GlassCardUI>
                <form onSubmit={(event) => void submit(event)} className="space-y-3 p-4">
                    <h2 id="case-safety-heading" className={SECTION_HEADING_CLASS}>
                        Check wording before you share it
                    </h2>
                    <label htmlFor="case-safety-text" className="sr-only">
                        Wording to check
                    </label>
                    <textarea
                        id="case-safety-text"
                        value={text}
                        maxLength={MAX_CHECK}
                        onChange={(event) => setText(event.target.value)}
                        placeholder="Paste a sentence or paragraph you plan to file or send."
                        className={cn(FORM_CONTROL_GLASS_CLASS, "min-h-20 w-full resize-y py-2")}
                    />
                    <label className="flex items-center gap-2 text-sm text-gray-700">
                        <input type="checkbox" checked={cited} onChange={(event) => setCited(event.target.checked)} />
                        It cites a page of a document
                    </label>
                    {error ? (
                        <p role="alert" className="text-sm text-red-600">
                            {error}
                        </p>
                    ) : null}
                    {result ? (
                        <div role="status" className="space-y-1 text-sm">
                            {result.clear ? (
                                <p className="text-gray-700">Nothing in this wording was flagged.</p>
                            ) : (
                                <>
                                    <p className="text-gray-700">Read these again before you share it:</p>
                                    <ul className="space-y-1">
                                        {result.flags.map((flag) => (
                                            <li key={flag.category} className="text-amber-800">
                                                {SAFETY_CATEGORY_LABELS[flag.category]}
                                                <span className="block text-gray-600">{flag.note}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </>
                            )}
                        </div>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-3">
                        <p className={cn("min-w-0 flex-1 text-xs", "text-gray-500")}>Flags wording only. Not legal advice. Nothing is saved.</p>
                        <PillButtonUI tone="blue" size="sm" type="submit" loading={busy} disabled={!text.trim()}>
                            Check
                        </PillButtonUI>
                    </div>
                </form>
            </GlassCardUI>
        </section>
    );
}

/** The Proof tab: each shared point, supported by a cited page or not yet, and a wording check. */
export function CaseProof({ caseId, sideLabel }: { caseId: string; sideLabel: (id: string) => string }) {
    const { proof, loadError, reload } = useCaseProof(caseId);
    const [openError, setOpenError] = useState<string | null>(null);
    const empty = proof !== null && proof.supported.length === 0 && proof.not_yet_proven.length === 0;

    return (
        <>
            <section aria-labelledby="case-proof-heading" className="space-y-3">
                <h2 id="case-proof-heading" className={SECTION_HEADING_CLASS}>
                    Proof
                </h2>
                {empty ? (
                    <p className={MUTED_TEXT_CLASS}>
                        Proof links each point to a page of a document on the case. Nothing is recorded yet:{" "}
                        <Link
                            href={caseTabHref(caseId, "add")}
                            className="rounded text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                        >
                            add documents first
                        </Link>
                        . Statements your side records with a page cited then show here.
                    </p>
                ) : null}
                {openError ? (
                    <p role="alert" className="text-sm text-red-600">
                        {openError}
                    </p>
                ) : null}
                {loadError ? (
                    <GlassCardUI>
                        <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
                            <p className={cn("min-w-0 flex-1", MUTED_TEXT_CLASS)}>{loadError}</p>
                            <PillButtonUI tone="white" size="sm" onClick={() => void reload()}>
                                Try again
                            </PillButtonUI>
                        </div>
                    </GlassCardUI>
                ) : proof === null ? (
                    <div className="space-y-2" aria-busy="true">
                        {[1, 2].map((placeholder) => (
                            <span key={placeholder} className="block h-14 animate-pulse rounded-xl bg-gray-100" />
                        ))}
                    </div>
                ) : empty ? null : (
                    <div className="space-y-6">
                        <div className="space-y-2">
                            <h3 className="text-sm font-medium text-gray-800">
                                Supported by documents ({proof.supported.length})
                            </h3>
                            <p className={MUTED_TEXT_CLASS}>{proof.limits.supported}</p>
                            {proof.supported.length === 0 ? (
                                <p className={MUTED_TEXT_CLASS}>No shared point cites a page of a shared document yet.</p>
                            ) : (
                                <ProofList
                                    caseId={caseId}
                                    lines={proof.supported}
                                    supported
                                    sideLabel={sideLabel}
                                    onOpenError={setOpenError}
                                />
                            )}
                        </div>
                        <div className="space-y-2">
                            <h3 className="text-sm font-medium text-gray-800">
                                Not yet proven ({proof.not_yet_proven.length})
                            </h3>
                            <p className={MUTED_TEXT_CLASS}>{proof.limits.not_yet_proven}</p>
                            {proof.not_yet_proven.length === 0 ? (
                                <p className={MUTED_TEXT_CLASS}>
                                    Every shared point cites a page of a shared document and none is disputed.
                                </p>
                            ) : (
                                <ProofList
                                    caseId={caseId}
                                    lines={proof.not_yet_proven}
                                    supported={false}
                                    sideLabel={sideLabel}
                                    onOpenError={setOpenError}
                                />
                            )}
                        </div>
                    </div>
                )}
            </section>
            <SafetyCheck caseId={caseId} />
        </>
    );
}
