"use client";

import { useState } from "react";
import Link from "next/link";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import type { CaseCitation, CaseProofLine } from "@/app/lib/mikeApi";
import { caseTabHref } from "@/app/lib/caseTabs";
import { cn } from "@/app/lib/utils";
import { SafetyCheck, useCaseProof } from "./CaseProof";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const LINK_CLASS =
    "rounded text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400";

function citeText(cite: CaseCitation): string {
    return `${cite.title ?? "Document"}${cite.page === null ? "" : `, p. ${cite.page}`}`;
}

/** A supported point as a sentence with its sources, ready to paste into a draft. */
export function citedSentence(line: CaseProofLine): string {
    const sources = line.citations.filter((cite) => cite.usable).map(citeText);
    const text = line.text.trim().replace(/[.\s]+$/, "");
    return sources.length ? `${text}. (${sources.join("; ")}.)` : `${text}.`;
}

/**
 * The Write tab. Drafting starts in the case assistant, scoped to this case;
 * a full drafting tab comes later, once NORA's managed models have a key.
 * Until then this tab gathers what a draft rests on: the supported points,
 * each copied with its cited pages, and a wording check.
 */
export function CaseWrite({ caseId, openAssistant }: { caseId: string; openAssistant: (() => void) | null }) {
    const { proof } = useCaseProof(caseId);
    const [copied, setCopied] = useState<string | null>(null);
    const [copyError, setCopyError] = useState(false);

    async function copy(line: CaseProofLine) {
        setCopyError(false);
        try {
            await navigator.clipboard.writeText(citedSentence(line));
            setCopied(line.entry_id);
        } catch {
            setCopyError(true);
        }
    }

    return (
        <>
            <section aria-labelledby="case-write-heading" className="space-y-3">
                <h2 id="case-write-heading" className={SECTION_HEADING_CLASS}>
                    Write
                </h2>
                <GlassCardUI>
                    <div className="space-y-2 p-4">
                        <p className="text-sm text-gray-800">
                            Start a draft with the case assistant. It works only from this case: the documents,
                            timeline and proof you can already open.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                            {openAssistant ? (
                                <PillButtonUI tone="blue" size="sm" onClick={openAssistant}>
                                    Open the case assistant
                                </PillButtonUI>
                            ) : (
                                <p className={MUTED_TEXT_CLASS}>The case assistant is not switched on for this site yet.</p>
                            )}
                        </div>
                        <p className="text-xs text-gray-500">
                            Drafting a whole filing here comes later. Not legal advice.
                        </p>
                    </div>
                </GlassCardUI>
            </section>

            <section aria-labelledby="case-write-facts-heading" className="space-y-3">
                <h2 id="case-write-facts-heading" className={SECTION_HEADING_CLASS}>
                    Points you can cite
                </h2>
                <p className={MUTED_TEXT_CLASS}>
                    Each copies as a sentence with its pages. Weaker points are on{" "}
                    <Link href={caseTabHref(caseId, "proof")} className={LINK_CLASS}>
                        Proof
                    </Link>
                    , and dates on the{" "}
                    <Link href={caseTabHref(caseId, "timeline")} className={LINK_CLASS}>
                        Timeline
                    </Link>
                    .
                </p>
                {copyError ? (
                    <p role="alert" className="text-sm text-red-600">
                        Could not copy. Select the text and copy it instead.
                    </p>
                ) : null}
                {proof === null ? (
                    <span className="block h-14 animate-pulse rounded-xl bg-gray-100" aria-busy="true" />
                ) : proof.supported.length === 0 ? (
                    <p className={MUTED_TEXT_CLASS}>No point cites a page of a shared document yet.</p>
                ) : (
                    <ul className="space-y-2">
                        {proof.supported.map((line) => (
                            <li key={line.entry_id}>
                                <GlassCardUI>
                                    <div className="flex flex-wrap items-start gap-3 px-4 py-3">
                                        <p className={cn("min-w-0 flex-1 basis-60 break-words text-sm text-gray-900")}>
                                            {citedSentence(line)}
                                        </p>
                                        <PillButtonUI tone="white" size="xs" onClick={() => void copy(line)}>
                                            {copied === line.entry_id ? "Copied" : "Copy"}
                                        </PillButtonUI>
                                    </div>
                                </GlassCardUI>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <SafetyCheck caseId={caseId} />
        </>
    );
}
