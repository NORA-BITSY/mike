"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { ChevronRight, FileText, Folder, Upload } from "lucide-react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { Modal } from "@/app/components/modals/Modal";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
import { TABLE_CHECKBOX_CLASS } from "@/app/components/shared/TablePrimitive";
import {
    dryRunCaseDropboxImport,
    fileCaseDocument,
    getCaseDocumentFile,
    getCaseDuplicates,
    getDropboxStatus,
    listCaseDocuments,
    listCaseImports,
    listDropboxFolder,
    startCaseDropboxImport,
    startDropboxOAuth,
    uploadStandaloneDocuments,
    withdrawCaseDocument,
    MikeApiError,
    type CaseDocument,
    type CaseDocumentVisibility,
    type CaseDuplicateFinding,
    type CaseImportStatus,
    type CaseMembership,
    type CaseSide,
    type DropboxDryRun,
    type DropboxDryRunVerdict,
    type DropboxEntry,
    type DropboxStatus,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { caseTabHref } from "@/app/lib/caseTabs";
import { cn } from "@/app/lib/utils";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const IMPORT_POLL_MS = 4000;
const AUTHORIZATION_TIMEOUT_MS = 3 * 60_000;

const VISIBILITY_OPTIONS: { value: CaseDocumentVisibility; label: string }[] = [
    { value: "side", label: "My side only" },
    { value: "shared", label: "All sides" },
];

/** Plain sentences for the codes an import can stop with. */
export const IMPORT_ERROR_LABELS: Record<string, string> = {
    not_on_case: "You are no longer on this case.",
    case_closed: "The case was closed.",
    not_connected: "Dropbox is not connected.",
    dropbox_auth_failed: "Dropbox access expired. Reconnect Dropbox.",
    dropbox_not_found: "The file is no longer in Dropbox.",
    too_large: "The file is larger than 100 MB.",
    hash_mismatch: "The download did not match Dropbox's copy.",
    unsupported_type: "Only PDF files can be imported.",
    unreadable_pdf: "The PDF could not be read.",
    import_failed: "The import failed. Try again.",
};

function formatBytes(size: number | null): string {
    if (size === null) return "Unknown size";
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value: string | null): string | null {
    if (!value) return null;
    const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
    return Number.isNaN(date.getTime())
        ? null
        : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

async function openBlob(load: () => Promise<{ blob: Blob }>) {
    // Open the tab synchronously so the browser treats it as user-initiated.
    const tab = window.open("about:blank", "_blank");
    try {
        const { blob } = await load();
        const url = URL.createObjectURL(blob);
        if (tab) tab.location.href = url;
        else window.location.assign(url);
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
        tab?.close();
        throw error;
    }
}

/**
 * The documents on a case, as the caller's side may see them, with a source
 * inspector for the one selected. New documents come from an upload or from
 * the caller's Dropbox and are filed either for every side or for the
 * caller's side only; the default is the caller's side only, so nothing is
 * shared by accident.
 */
export function CaseDocuments({
    caseId,
    seat,
    sides,
    mode = "all",
}: {
    caseId: string;
    seat: CaseMembership;
    sides: CaseSide[];
    /** "add" is the Add documents tab (getting papers in), "list" the Documents tab, "all" both. */
    mode?: "all" | "add" | "list";
}) {
    const [documents, setDocuments] = useState<CaseDocument[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [visibility, setVisibility] = useState<CaseDocumentVisibility>("side");
    const [busy, setBusy] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [imports, setImports] = useState<CaseImportStatus[]>([]);
    const [duplicates, setDuplicates] = useState<CaseDuplicateFinding[]>([]);
    const [dropboxOpen, setDropboxOpen] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const canAdd = seat.status === "active" && mode !== "list";

    const load = useCallback(async () => {
        try {
            const [docs, jobs, copies] = await Promise.all([
                listCaseDocuments(caseId),
                listCaseImports(caseId).catch(() => [] as CaseImportStatus[]),
                // Possible copies are a hint; the list stands without them.
                getCaseDuplicates(caseId).catch(() => null),
            ]);
            setDocuments(docs);
            setImports(jobs);
            setDuplicates(copies?.findings ?? []);
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this case's documents."));
        }
    }, [caseId]);

    useEffect(() => {
        void load();
    }, [load]);

    const importing = imports.filter((job) => job.status === "pending" || job.status === "running");
    const failedImports = imports.filter((job) => job.status === "failed");

    useEffect(() => {
        if (importing.length === 0) return;
        const timer = setTimeout(() => void load(), IMPORT_POLL_MS);
        return () => clearTimeout(timer);
    }, [importing.length, load, imports]);

    const sideLabel = useMemo(() => {
        const labels = new Map(sides.map((side) => [side.id, side.label]));
        return (sideId: string) =>
            sideId === seat.side_id ? `${labels.get(sideId) ?? "Your side"} (your side)` : labels.get(sideId) ?? "Another side";
    }, [sides, seat.side_id]);

    const selected = documents?.find((doc) => doc.id === selectedId) ?? null;

    const copyNotes = useMemo(() => {
        const titles = new Map((documents ?? []).map((doc) => [doc.id, doc.title]));
        return copyNotesByDocument(duplicates, (id) => titles.get(id) ?? "another document");
    }, [documents, duplicates]);

    async function upload(event: ChangeEvent<HTMLInputElement>) {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        if (files.length === 0) return;
        setBusy("upload");
        setActionError(null);
        try {
            const outcomes = await uploadStandaloneDocuments(files.map((file) => ({ file })));
            const failed: string[] = [];
            for (const outcome of outcomes) {
                const documentId = (outcome.result as { id?: string } | null)?.id;
                if (outcome.status !== "completed" || !documentId) {
                    failed.push(outcome.filename);
                    continue;
                }
                try {
                    await fileCaseDocument(caseId, { document_id: documentId, visibility });
                } catch {
                    failed.push(outcome.filename);
                }
            }
            if (failed.length) {
                setActionError(`Could not add ${failed.length === 1 ? failed[0] : `${failed.length} files`}. Try again.`);
            }
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not upload those files."));
        } finally {
            setBusy(null);
            await load();
        }
    }

    async function withdraw(doc: CaseDocument) {
        setBusy(`withdraw:${doc.id}`);
        setActionError(null);
        try {
            await withdrawCaseDocument(caseId, doc.id);
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not withdraw that document."));
        } finally {
            setBusy(null);
            await load();
        }
    }

    async function open(doc: CaseDocument, rendition: "original" | "searchable") {
        setActionError(null);
        try {
            await openBlob(() => getCaseDocumentFile(caseId, doc.id, rendition));
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not open that document."));
        }
    }

    return (
        <section aria-labelledby="case-documents-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-documents-heading" className={cn(SECTION_HEADING_CLASS, "min-w-0 flex-1")}>
                    {mode === "add" ? "Add documents" : "Documents"}
                </h2>
                {mode === "list" && seat.status === "active" ? (
                    <Link
                        href={caseTabHref(caseId, "add")}
                        className="rounded text-sm text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                    >
                        Add documents
                    </Link>
                ) : null}
                {canAdd ? (
                    <>
                        <ModalSegmentedToggle
                            size="sm"
                            value={visibility}
                            onChange={setVisibility}
                            options={VISIBILITY_OPTIONS}
                            className="w-56"
                        />
                        <PillButtonUI
                            tone="white"
                            size="sm"
                            loading={busy === "upload"}
                            onClick={() => fileInput.current?.click()}
                        >
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                            Upload
                        </PillButtonUI>
                        <PillButtonUI tone="white" size="sm" onClick={() => setDropboxOpen(true)}>
                            From Dropbox
                        </PillButtonUI>
                        <input
                            ref={fileInput}
                            type="file"
                            accept="application/pdf,.pdf,.docx,.doc"
                            multiple
                            hidden
                            onChange={(event) => void upload(event)}
                            aria-label="Choose files to add to the case"
                        />
                    </>
                ) : null}
            </div>
            {canAdd ? (
                <p className={MUTED_TEXT_CLASS}>
                    New documents are added for{" "}
                    {visibility === "side" ? "your side only" : "every side on the case"}. Adding one
                    moves it out of your library and onto the case; it cannot be edited afterwards, only withdrawn.
                </p>
            ) : null}

            {importing.length > 0 ? (
                <p className={MUTED_TEXT_CLASS} role="status">
                    Importing {importing.length} {importing.length === 1 ? "file" : "files"} from Dropbox…
                </p>
            ) : null}
            {failedImports.length > 0 ? (
                <details className="text-sm text-gray-700">
                    <summary className="cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400">
                        {failedImports.length} Dropbox {failedImports.length === 1 ? "file was" : "files were"} not imported
                    </summary>
                    <ul className="mt-1 space-y-1">
                        {failedImports.map((job) => (
                            <li key={job.id} className="break-all">
                                {job.file_id}: {IMPORT_ERROR_LABELS[job.error ?? "import_failed"] ?? IMPORT_ERROR_LABELS.import_failed}
                            </li>
                        ))}
                    </ul>
                </details>
            ) : null}
            {actionError ? (
                <p role="alert" className="text-sm text-red-600">
                    {actionError}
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
            ) : documents === null ? (
                <ul className="space-y-2" aria-busy="true">
                    {[1, 2, 3].map((placeholder) => (
                        <li key={placeholder}>
                            <GlassCardUI>
                                <div className="space-y-1.5 px-4 py-3">
                                    <span className="block h-4 w-56 max-w-full animate-pulse rounded bg-gray-200" />
                                    <span className="block h-3 w-72 max-w-full animate-pulse rounded bg-gray-200" />
                                </div>
                            </GlassCardUI>
                        </li>
                    ))}
                </ul>
            ) : documents.length === 0 ? (
                <p className={MUTED_TEXT_CLASS}>No documents yet.</p>
            ) : mode === "add" ? (
                <p className={MUTED_TEXT_CLASS}>
                    {documents.length === 1 ? "1 document is" : `${documents.length} documents are`} on this case.{" "}
                    <Link
                        href={caseTabHref(caseId, "documents")}
                        className="rounded text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                    >
                        See every document
                    </Link>
                </p>
            ) : (
                <div className="grid grid-cols-1 gap-3 @min-[44rem]:grid-cols-[minmax(0,1fr)_18rem]">
                    <ul className="space-y-2" aria-label="Case documents">
                        {documents.map((doc) => {
                            const date = formatDate(doc.filed_on) ?? formatDate(doc.created_at);
                            return (
                                <li key={doc.id}>
                                    <button
                                        type="button"
                                        onClick={() => setSelectedId(doc.id === selectedId ? null : doc.id)}
                                        aria-pressed={doc.id === selectedId}
                                        className={cn(
                                            "block w-full rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400",
                                        )}
                                    >
                                        <GlassCardUI>
                                            <div className={cn("space-y-0.5 px-4 py-3", doc.id === selectedId && "bg-gray-50")}>
                                                <p
                                                    className={cn(
                                                        "break-words text-sm font-medium text-gray-900",
                                                        doc.withdrawn_at && "line-through decoration-gray-400",
                                                    )}
                                                >
                                                    {doc.title}
                                                </p>
                                                <p className={cn(MUTED_TEXT_CLASS, "break-words")}>
                                                    {[
                                                        doc.filed_on ? `Filed ${date}` : `Added ${date}`,
                                                        sideLabel(doc.side_id),
                                                        doc.visibility === "shared" ? "All sides" : "This side only",
                                                    ].join(" · ")}
                                                </p>
                                                <p className={cn(MUTED_TEXT_CLASS, "break-words")}>
                                                    {[
                                                        doc.page_count !== null ? `${doc.page_count} ${doc.page_count === 1 ? "page" : "pages"}` : null,
                                                        doc.textless_page_count ? `${doc.textless_page_count} without text` : null,
                                                        doc.has_searchable_copy ? "Searchable copy" : null,
                                                        doc.source === "dropbox" ? "From Dropbox" : "Uploaded",
                                                        caseNumberFlag(doc),
                                                        copyNotes.has(doc.id) ? "Possible copy" : null,
                                                        doc.withdrawn_at ? "Withdrawn" : null,
                                                    ]
                                                        .filter(Boolean)
                                                        .join(" · ")}
                                                </p>
                                            </div>
                                        </GlassCardUI>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                    {selected ? (
                        <SourceInspector
                            doc={selected}
                            sideLabel={sideLabel(selected.side_id)}
                            copies={copyNotes.get(selected.id) ?? []}
                            canWithdraw={selected.side_id === seat.side_id && !selected.withdrawn_at}
                            withdrawing={busy === `withdraw:${selected.id}`}
                            onOpen={(rendition) => void open(selected, rendition)}
                            onWithdraw={() => void withdraw(selected)}
                        />
                    ) : (
                        <p className={cn(MUTED_TEXT_CLASS, "hidden @min-[44rem]:block")}>
                            Select a document to see where it came from.
                        </p>
                    )}
                </div>
            )}

            {dropboxOpen ? (
                <DropboxImportModal
                    caseId={caseId}
                    visibility={visibility}
                    onClose={() => setDropboxOpen(false)}
                    onQueued={() => {
                        setDropboxOpen(false);
                        void load();
                    }}
                />
            ) : null}
        </section>
    );
}

/** A short flag for the list, only when the check found a problem. */
function caseNumberFlag(doc: CaseDocument): string | null {
    const check = doc.case_number_check;
    if (check?.status === "not_found") return "Case number not found";
    if (check?.status === "corrected") return "Case number misread by OCR";
    return null;
}

function caseNumberDetail(doc: CaseDocument): string {
    const check = doc.case_number_check;
    if (!check) return "Not checked";
    const pass = check.engine === "paddleocr" ? " (on a second OCR reading)" : "";
    if (check.status === "matched") return `Found as printed${pass}`;
    if (check.status === "corrected") {
        return `Read as ${check.found ?? "a near match"}, which looks like an OCR misreading of the case number${pass}`;
    }
    return "Not found in the document's text";
}

/**
 * Plain sentences about possible copies, per document. A finding is a hint
 * for the person to look at; nothing is merged or hidden.
 */
function copyNotesByDocument(
    findings: CaseDuplicateFinding[],
    title: (id: string) => string,
): Map<string, string[]> {
    const notes = new Map<string, string[]>();
    const add = (id: string, note: string) => notes.set(id, [...(notes.get(id) ?? []), note]);
    const pct = (n: number) => `${Math.round(n * 100)}%`;
    for (const f of findings) {
        if (f.kind === "same_bytes") {
            add(f.documents[0], `The same file as “${title(f.documents[1])}”`);
            add(f.documents[1], `The same file as “${title(f.documents[0])}”`);
        } else if (f.kind === "near_duplicate") {
            add(f.documents[0], `About ${pct(f.similarity)} the same text as “${title(f.documents[1])}”`);
            add(f.documents[1], `About ${pct(f.similarity)} the same text as “${title(f.documents[0])}”`);
        } else {
            const pages = f.pages.from === f.pages.to ? `page ${f.pages.from}` : `pages ${f.pages.from}–${f.pages.to}`;
            add(f.part, `Appears in “${title(f.within)}” at ${pages}`);
            add(f.within, `Holds a copy of “${title(f.part)}” at ${pages}`);
        }
    }
    return notes;
}

function SourceInspector({
    doc,
    sideLabel,
    copies,
    canWithdraw,
    withdrawing,
    onOpen,
    onWithdraw,
}: {
    doc: CaseDocument;
    sideLabel: string;
    copies: string[];
    canWithdraw: boolean;
    withdrawing: boolean;
    onOpen: (rendition: "original" | "searchable") => void;
    onWithdraw: () => void;
}) {
    const rows: [string, string][] = [
        ["File", doc.filename ?? "Unknown"],
        ["Size", formatBytes(doc.size_bytes)],
        ["Pages", doc.page_count === null ? "Unknown" : String(doc.page_count)],
        ["Pages without text", doc.textless_page_count === null ? "Not measured" : String(doc.textless_page_count)],
        ["Filed by", sideLabel],
        ["Visible to", doc.visibility === "shared" ? "Every side on the case" : "This side only"],
        ["Source", doc.source === "dropbox" ? `Dropbox (${doc.source_ref ?? "file id not kept"})` : "Upload"],
        ["Added", formatDate(doc.created_at) ?? doc.created_at],
        ["Case number", caseNumberDetail(doc)],
        ["SHA-256", doc.content_sha256],
    ];
    if (doc.filed_on) rows.splice(4, 0, ["Dated", formatDate(doc.filed_on) ?? doc.filed_on]);
    if (doc.withdrawn_at) rows.push(["Withdrawn", formatDate(doc.withdrawn_at) ?? doc.withdrawn_at]);
    if (copies.length > 0) rows.push(["Possible copies", copies.join("; ")]);
    return (
        <GlassCardUI>
            <div className="space-y-3 px-4 py-3" aria-label="Source details">
                <p className="break-words text-sm font-medium text-gray-900">{doc.title}</p>
                <dl className="space-y-1.5">
                    {rows.map(([label, value]) => (
                        <div key={label}>
                            <dt className="text-xs text-gray-500">{label}</dt>
                            <dd className="break-all text-sm text-gray-800">{value}</dd>
                        </div>
                    ))}
                </dl>
                <div className="flex flex-wrap gap-2">
                    <PillButtonUI tone="white" size="xs" onClick={() => onOpen("original")}>
                        Open as filed
                    </PillButtonUI>
                    {doc.has_searchable_copy ? (
                        <PillButtonUI tone="white" size="xs" onClick={() => onOpen("searchable")}>
                            Open searchable copy
                        </PillButtonUI>
                    ) : null}
                    {canWithdraw ? (
                        <PillButtonUI tone="white" size="xs" loading={withdrawing} onClick={onWithdraw}>
                            Withdraw
                        </PillButtonUI>
                    ) : null}
                </div>
            </div>
        </GlassCardUI>
    );
}

function DropboxImportModal({
    caseId,
    visibility,
    onClose,
    onQueued,
}: {
    caseId: string;
    visibility: CaseDocumentVisibility;
    onClose: () => void;
    onQueued: () => void;
}) {
    const [status, setStatus] = useState<DropboxStatus | null>(null);
    const [path, setPath] = useState<string>("");
    const [entries, setEntries] = useState<DropboxEntry[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [listing, setListing] = useState(false);
    const [selected, setSelected] = useState<Map<string, DropboxEntry>>(new Map());
    const [error, setError] = useState<string | null>(null);
    const [connecting, setConnecting] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [checking, setChecking] = useState(false);
    const [dryRun, setDryRun] = useState<DropboxDryRun | null>(null);

    const refreshStatus = useCallback(async () => {
        try {
            setStatus(await getDropboxStatus());
        } catch (err) {
            setError(userFacingApiError(err, "Could not check your Dropbox connection."));
        }
    }, []);

    useEffect(() => {
        void refreshStatus();
    }, [refreshStatus]);

    const list = useCallback(
        async (nextPath: string, nextCursor?: string) => {
            setListing(true);
            setError(null);
            try {
                const page = await listDropboxFolder({ path: nextPath, cursor: nextCursor });
                setEntries((prev) => (nextCursor ? [...prev, ...page.entries] : page.entries));
                setCursor(page.hasMore ? page.cursor : null);
            } catch (err) {
                if (err instanceof MikeApiError && err.status === 409) await refreshStatus();
                setError(userFacingApiError(err, "Could not list that Dropbox folder."));
            } finally {
                setListing(false);
            }
        },
        [refreshStatus],
    );

    useEffect(() => {
        if (status?.connected) void list(path);
    }, [status?.connected, path, list]);

    // A check is about one folder: moving to another clears it.
    useEffect(() => setDryRun(null), [path]);

    async function connect() {
        const popup = window.open(
            "about:blank",
            "mike_dropbox_oauth",
            "popup,width=560,height=720,menubar=no,toolbar=no,location=no,status=no",
        );
        setConnecting(true);
        setError(null);
        try {
            if (!popup) throw new Error("popup_blocked");
            const { authorizationUrl } = await startDropboxOAuth();
            popup.location.href = authorizationUrl;
            const started = Date.now();
            while (Date.now() - started < AUTHORIZATION_TIMEOUT_MS) {
                await new Promise((resolve) => setTimeout(resolve, 1500));
                const next = await getDropboxStatus().catch(() => null);
                if (next?.connected) {
                    setStatus(next);
                    return;
                }
                if (popup.closed && Date.now() - started > 5000) break;
            }
            setError("Dropbox was not connected. Try again.");
        } catch (err) {
            setError(
                err instanceof Error && err.message === "popup_blocked"
                    ? "Allow popups for NORA One, then try connecting Dropbox again."
                    : userFacingApiError(err, "Could not start connecting Dropbox."),
            );
        } finally {
            setConnecting(false);
            try {
                popup?.close();
            } catch {
                // The popup may already have closed itself.
            }
        }
    }

    function toggle(entry: DropboxEntry) {
        setSelected((prev) => {
            const next = new Map(prev);
            if (next.has(entry.id)) next.delete(entry.id);
            else next.set(entry.id, entry);
            return next;
        });
    }

    const pdfs = entries.filter((entry) => entry.kind === "file" && /\.pdf$/i.test(entry.name));
    const allPdfsSelected = pdfs.length > 0 && pdfs.every((entry) => selected.has(entry.id));

    async function submit() {
        setSubmitting(true);
        setError(null);
        try {
            await startCaseDropboxImport(caseId, { file_ids: [...selected.keys()], visibility });
            onQueued();
        } catch (err) {
            setError(userFacingApiError(err, "Could not start the import."));
        } finally {
            setSubmitting(false);
        }
    }

    async function check() {
        setChecking(true);
        setError(null);
        try {
            setDryRun(
                await dryRunCaseDropboxImport(
                    caseId,
                    selected.size > 0 ? { file_ids: [...selected.keys()] } : { folder: path, recursive: true },
                ),
            );
        } catch (err) {
            setError(userFacingApiError(err, "Could not check those files."));
        } finally {
            setChecking(false);
        }
    }

    function selectWouldImport(report: DropboxDryRun) {
        const take = new Set(report.import_file_ids);
        const next = new Map<string, DropboxEntry>();
        for (const file of report.files) {
            if (!take.has(file.id)) continue;
            next.set(file.id, {
                kind: "file",
                id: file.id,
                name: file.name,
                path: file.path,
                size: file.size,
                contentHash: null,
                modifiedAt: null,
            });
        }
        setSelected(next);
    }

    const crumbs = path ? path.split("/").filter(Boolean) : [];

    return (
        <Modal
            open
            onClose={onClose}
            breadcrumbs={["Add from Dropbox"]}
            footerStatus={
                status?.connected ? (
                    <span className="text-sm text-gray-500">
                        {selected.size} selected · added for{" "}
                        {visibility === "side" ? "your side only" : "every side"}
                    </span>
                ) : undefined
            }
            primaryAction={
                status?.connected
                    ? {
                          label: submitting ? "Importing…" : `Import ${selected.size || ""}`.trim(),
                          disabled: selected.size === 0 || submitting,
                          onClick: () => void submit(),
                          type: "button",
                      }
                    : undefined
            }
            cancelAction={{ label: "Cancel", onClick: onClose, type: "button" }}
        >
            <div className="space-y-3 px-1">
                {error ? (
                    <p role="alert" className="text-sm text-red-600">
                        {error}
                    </p>
                ) : null}
                {status === null ? (
                    <span className="block h-4 w-48 animate-pulse rounded bg-gray-200" aria-busy="true" />
                ) : !status.configured ? (
                    <p className={MUTED_TEXT_CLASS}>
                        Dropbox is not set up on this server yet. An administrator needs to add a Dropbox app key
                        {status.redirectUri ? ` with the redirect address ${status.redirectUri}` : ""}.
                    </p>
                ) : !status.connected ? (
                    <div className="space-y-2">
                        <p className={MUTED_TEXT_CLASS}>
                            Connect your Dropbox to choose files. NORA One only reads the files you pick.
                        </p>
                        <PillButtonUI tone="black" size="sm" loading={connecting} onClick={() => void connect()}>
                            Connect Dropbox
                        </PillButtonUI>
                    </div>
                ) : (
                    <>
                        <nav aria-label="Dropbox folder" className="flex flex-wrap items-center gap-1 text-sm">
                            <button
                                type="button"
                                className="rounded px-1 text-gray-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                                onClick={() => setPath("")}
                            >
                                Dropbox
                            </button>
                            {crumbs.map((crumb, index) => (
                                <span key={`${crumb}-${index}`} className="flex items-center gap-1">
                                    <ChevronRight className="h-3 w-3 text-gray-400" aria-hidden="true" />
                                    <button
                                        type="button"
                                        className="break-all rounded px-1 text-gray-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                                        onClick={() => setPath(`/${crumbs.slice(0, index + 1).join("/")}`)}
                                    >
                                        {crumb}
                                    </button>
                                </span>
                            ))}
                        </nav>
                        <div className="flex flex-wrap items-center gap-2">
                            <PillButtonUI tone="white" size="xs" loading={checking} onClick={() => void check()}>
                                {selected.size > 0 ? `Check the ${selected.size} selected first` : "Check this folder first"}
                            </PillButtonUI>
                            <span className="text-xs text-gray-500">Reads the listing only. Nothing is imported.</span>
                        </div>
                        {dryRun ? (
                            <DryRunSummary
                                report={dryRun}
                                onSelect={dryRun.import_file_ids.length > 0 ? () => selectWouldImport(dryRun) : undefined}
                            />
                        ) : null}
                        {pdfs.length > 0 ? (
                            <label className="flex items-center text-sm text-gray-700">
                                <input
                                    type="checkbox"
                                    className={TABLE_CHECKBOX_CLASS}
                                    checked={allPdfsSelected}
                                    onChange={() =>
                                        setSelected((prev) => {
                                            const next = new Map(prev);
                                            for (const entry of pdfs) {
                                                if (allPdfsSelected) next.delete(entry.id);
                                                else next.set(entry.id, entry);
                                            }
                                            return next;
                                        })
                                    }
                                />
                                Every PDF listed in this folder ({pdfs.length}
                                {cursor ? "+" : ""})
                            </label>
                        ) : null}
                        <ul className="space-y-1" aria-busy={listing}>
                            {entries.map((entry) =>
                                entry.kind === "folder" ? (
                                    <li key={entry.id}>
                                        <button
                                            type="button"
                                            className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-sm text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                                            onClick={() => setPath(entry.path)}
                                        >
                                            <Folder className="h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
                                            <span className="break-all">{entry.name}</span>
                                        </button>
                                    </li>
                                ) : (
                                    <li key={entry.id}>
                                        <label
                                            className={cn(
                                                "flex items-center gap-2 px-1 py-1 text-sm",
                                                /\.pdf$/i.test(entry.name) ? "text-gray-800" : "text-gray-400",
                                            )}
                                        >
                                            <input
                                                type="checkbox"
                                                className={TABLE_CHECKBOX_CLASS}
                                                checked={selected.has(entry.id)}
                                                disabled={!/\.pdf$/i.test(entry.name)}
                                                onChange={() => toggle(entry)}
                                            />
                                            <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                                            <span className="min-w-0 flex-1 break-all">{entry.name}</span>
                                            <span className="shrink-0 text-xs text-gray-500">{formatBytes(entry.size)}</span>
                                        </label>
                                    </li>
                                ),
                            )}
                        </ul>
                        {listing ? <p className={MUTED_TEXT_CLASS}>Loading…</p> : null}
                        {!listing && entries.length === 0 ? <p className={MUTED_TEXT_CLASS}>This folder is empty.</p> : null}
                        {cursor && !listing ? (
                            <PillButtonUI tone="white" size="xs" onClick={() => void list(path, cursor)}>
                                Show more
                            </PillButtonUI>
                        ) : null}
                    </>
                )}
            </div>
        </Modal>
    );
}

const VERDICT_LABELS: Record<DropboxDryRunVerdict, string> = {
    new: "new",
    changed_since_import: "changed since they were imported",
    previously_imported: "imported before (checked again on import)",
    already_filed: "already in the case",
    same_bytes_filed: "copies of files already in the case",
    repeat_in_selection: "listed twice",
    unsupported_type: "not PDFs",
    too_large: "too large",
};

function DryRunSummary({ report, onSelect }: { report: DropboxDryRun; onSelect?: () => void }) {
    const { totals } = report;
    const parts = (Object.keys(VERDICT_LABELS) as DropboxDryRunVerdict[])
        .filter((verdict) => totals.by_verdict[verdict] > 0)
        .map((verdict) => `${totals.by_verdict[verdict]} ${VERDICT_LABELS[verdict]}`);
    return (
        <div className="space-y-1 rounded-xl bg-gray-50 px-3 py-2 text-sm text-gray-700" role="status">
            <p>
                {totals.files} {totals.files === 1 ? "file" : "files"} ({formatBytes(totals.bytes)}
                {report.truncated ? ", listing stopped early" : ""}). An import would bring in {totals.would_import} (
                {formatBytes(totals.would_import_bytes)}).
            </p>
            {parts.length > 0 ? <p className="text-xs text-gray-500">{parts.join(" · ")}</p> : null}
            {totals.name_problems > 0 ? (
                <p className="text-xs text-gray-500">
                    {totals.name_problems} {totals.name_problems === 1 ? "name looks" : "names look"} malformed (odd
                    characters, no extension or a very long path).
                </p>
            ) : null}
            {report.over_batch_limit ? (
                <p className="text-xs text-gray-500">One import takes {report.batch_limit} files; run it again for the rest.</p>
            ) : null}
            {onSelect ? (
                <PillButtonUI tone="white" size="xs" onClick={onSelect}>
                    Select the {report.import_file_ids.length} to import
                </PillButtonUI>
            ) : null}
        </div>
    );
}
