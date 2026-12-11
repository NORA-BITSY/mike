"use client";

import { useState, type FormEvent } from "react";
import { FileText, Search } from "lucide-react";
import {
    getCaseDocumentFile,
    searchCaseDocuments,
    type CaseSearchResult,
    type CaseSearchView,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";

// NORA One colours (night, teal, gold), as on the sign-in card and the
// social image. Kept here because the rest of the workspace uses the
// shared light theme; search is the one NORA One surface on this page.
const NIGHT = "bg-[#050811]";
const TEAL_TEXT = "text-[#7be9eb]";
const GOLD_TEXT = "text-[#efd09a]";
const SOFT_TEXT = "text-[#d7e1e8]";
const FOCUS_RING =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7be9eb] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050811]";

const MAX_QUERY = 300;

function formatDate(value: string | null): string | null {
    if (!value) return null;
    const date = new Date(`${value}T00:00:00`);
    return Number.isNaN(date.getTime())
        ? null
        : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Split a snippet into plain and matched pieces (matches come as <<word>>). */
export function snippetParts(snippet: string): Array<{ text: string; match: boolean }> {
    const parts: Array<{ text: string; match: boolean }> = [];
    const re = /<<(.*?)>>/g;
    let last = 0;
    for (let m = re.exec(snippet); m; m = re.exec(snippet)) {
        if (m.index > last) parts.push({ text: snippet.slice(last, m.index), match: false });
        parts.push({ text: m[1], match: true });
        last = m.index + m[0].length;
    }
    if (last < snippet.length) parts.push({ text: snippet.slice(last), match: false });
    return parts;
}

export function pageLabel(result: Pick<CaseSearchResult, "page" | "page_end">): string {
    return result.page_end > result.page ? `Pages ${result.page}–${result.page_end}` : `Page ${result.page}`;
}

export function coverageNote(view: CaseSearchView): string | null {
    const { visible, indexed } = view.coverage;
    if (visible === 0) return "There are no documents on this case yet.";
    const waiting = visible - indexed;
    if (waiting <= 0) return null;
    return `${waiting} of ${visible} ${visible === 1 ? "document is" : "documents are"} not searchable yet. Scanned pages without text, and files still being read, are left out.`;
}

/**
 * Open a case document as filed, at a page. Call it straight from a click:
 * the new tab is opened before the file is fetched so browsers allow it.
 */
export async function openCaseDocumentAtPage(caseId: string, caseDocumentId: string, page: number) {
    const tab = window.open("about:blank", "_blank");
    try {
        const { blob } = await getCaseDocumentFile(caseId, caseDocumentId, "original");
        const url = `${URL.createObjectURL(blob)}#page=${page}`;
        if (tab) tab.location.href = url;
        else window.location.assign(url);
        setTimeout(() => URL.revokeObjectURL(url.split("#")[0]), 60_000);
    } catch (error) {
        tab?.close();
        throw error;
    }
}

/**
 * Search box and results for one case. Results come only from documents
 * the reader may already open, each with the page it was found on; choosing
 * a result opens that document at that page.
 */
export function CaseSearch({ caseId }: { caseId: string }) {
    const [query, setQuery] = useState("");
    const [view, setView] = useState<CaseSearchView | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit(event: FormEvent) {
        event.preventDefault();
        const q = query.trim();
        if (!q) return;
        setBusy(true);
        setError(null);
        try {
            setView(await searchCaseDocuments(caseId, q));
        } catch (err) {
            setError(userFacingApiError(err, "Search did not work. Try again."));
        } finally {
            setBusy(false);
        }
    }

    async function open(result: CaseSearchResult) {
        setError(null);
        try {
            await openCaseDocumentAtPage(caseId, result.case_document_id, result.page);
        } catch (err) {
            setError(userFacingApiError(err, "Could not open that document."));
        }
    }

    const note = view ? coverageNote(view) : null;

    return (
        <section aria-labelledby="case-search-heading" className={cn(NIGHT, "rounded-2xl px-4 py-5 md:px-6")}>
            <h2 id="case-search-heading" className={cn("font-eb-garamond text-2xl", GOLD_TEXT)}>
                Search this case
            </h2>
            <p className={cn("mt-1 text-sm", SOFT_TEXT)}>
                Look through every document you can open on this case. Each result shows the page it came from.
            </p>
            <form role="search" onSubmit={(e) => void submit(e)} className="mt-4 flex flex-wrap gap-2">
                <label htmlFor="case-search-input" className="sr-only">
                    Search words
                </label>
                <input
                    id="case-search-input"
                    type="search"
                    value={query}
                    maxLength={MAX_QUERY}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="For example: missed visits, drug test results, placement order"
                    className={cn(
                        "min-w-0 flex-1 basis-64 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-[#8b9aa6]",
                        FOCUS_RING,
                    )}
                />
                <button
                    type="submit"
                    disabled={busy || !query.trim()}
                    className={cn(
                        "inline-flex items-center gap-2 rounded-lg bg-[#7be9eb] px-4 py-2 text-sm font-medium text-[#050811] disabled:opacity-50",
                        FOCUS_RING,
                    )}
                >
                    <Search className="h-4 w-4" aria-hidden="true" />
                    {busy ? "Searching…" : "Search"}
                </button>
            </form>

            {error ? (
                <p role="alert" className="mt-3 text-sm text-[#ffb4a8]">
                    {error}
                </p>
            ) : null}

            {busy && !view ? (
                <ul className="mt-4 space-y-3" aria-busy="true" aria-label="Loading results">
                    {[0, 1].map((i) => (
                        <li key={i} className="space-y-2 rounded-xl bg-white/5 p-3">
                            <span className="block h-4 w-48 max-w-full animate-pulse rounded bg-white/10" />
                            <span className="block h-3 w-full animate-pulse rounded bg-white/10" />
                        </li>
                    ))}
                </ul>
            ) : null}

            {view ? (
                <div className="mt-4 space-y-3" aria-live="polite">
                    <p className={cn("text-xs", SOFT_TEXT)}>
                        {view.results.length === 0
                            ? `Nothing found for “${view.query}”.`
                            : `${view.results.length} ${view.results.length === 1 ? "passage" : "passages"} for “${view.query}”.`}{" "}
                        {view.mode === "keyword"
                            ? "Matching your exact words."
                            : "Matching your words and passages that say the same thing differently."}
                    </p>
                    {note ? <p className={cn("text-xs", SOFT_TEXT)}>{note}</p> : null}
                    <ol className="space-y-3">
                        {view.results.map((r) => {
                            const date = formatDate(r.filed_on);
                            return (
                                <li key={`${r.case_document_id}:${r.page}:${r.snippet.slice(0, 24)}`}>
                                    <button
                                        type="button"
                                        onClick={() => void open(r)}
                                        className={cn(
                                            "w-full rounded-xl bg-white/5 p-3 text-left hover:bg-white/10",
                                            FOCUS_RING,
                                        )}
                                    >
                                        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                                            <span className="flex min-w-0 items-center gap-2 break-words text-sm font-medium text-white">
                                                <FileText className={cn("h-4 w-4 shrink-0", TEAL_TEXT)} aria-hidden="true" />
                                                {r.title}
                                            </span>
                                            <span className={cn("text-xs font-medium", GOLD_TEXT)}>{pageLabel(r)}</span>
                                            {date ? <span className={cn("text-xs", SOFT_TEXT)}>Filed {date}</span> : null}
                                        </span>
                                        <span className={cn("mt-1.5 block break-words text-sm leading-relaxed", SOFT_TEXT)}>
                                            {snippetParts(r.snippet).map((part, i) =>
                                                part.match ? (
                                                    <mark key={i} className={cn("rounded bg-transparent font-semibold", TEAL_TEXT)}>
                                                        {part.text}
                                                    </mark>
                                                ) : (
                                                    <span key={i}>{part.text}</span>
                                                ),
                                            )}
                                        </span>
                                        <span className="sr-only">Opens the document at {pageLabel(r).toLowerCase()}.</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ol>
                </div>
            ) : null}
        </section>
    );
}
