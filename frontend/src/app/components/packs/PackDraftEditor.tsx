"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { PageHeader } from "@/app/components/shared/PageHeader";
import { PageSheet } from "@/app/components/shared/PageSheet";
import { FieldLabel, FormTextInput, FORM_CONTROL_GLASS_CLASS } from "@/app/components/ui/form-field";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import {
    addPackDraftEdit,
    discardPackDraft,
    exportPackDraft,
    getPackDraft,
    listCases,
    previewPackDraft,
    revertPackDraftEdit,
    type CaseMembership,
    type PackDiffPart,
    type PackDraftExport,
    type PackDraftPreview,
    type PackDraftView,
    type PackFile,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import {
    PACK_SECTIONS,
    downloadText,
    listPath,
    parseJsonText,
    sectionEntries,
    verificationDraft,
    verificationValue,
    type PackEntry,
    type PackSectionId,
    type VerificationDraft,
} from "./packSections";

const SECTION_HEADING_CLASS = "mb-3 text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const TEXTAREA_CLASS = cn(FORM_CONTROL_GLASS_CLASS, "min-h-20 w-full resize-y py-2");
const CODE_AREA_CLASS = cn(TEXTAREA_CLASS, "min-h-64 font-mono text-xs");

const STATE_LABELS: Record<PackDraftView["edits"][number]["state"], string> = {
    applied: "Applied",
    rejected: "No longer applies",
    reverted: "Reverted",
    revert: "Revert",
};

/**
 * One draft of a jurisdiction pack: pick an entry, change it with a reason,
 * see what breaks, preview the effect on a case, and export the version
 * directory. Every change is a new edit; nothing is overwritten.
 */
export function PackDraftEditor({ draftId }: { draftId: string }) {
    const router = useRouter();
    const [view, setView] = useState<PackDraftView | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [section, setSection] = useState<PackSectionId>("documents");
    const [selectedPath, setSelectedPath] = useState<string | null>(null);
    const [exported, setExported] = useState<PackDraftExport | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);

    const load = useCallback(async () => {
        const [result] = await Promise.allSettled([getPackDraft(draftId)]);
        if (result.status === "fulfilled") {
            setView(result.value);
            setLoadError(null);
        } else {
            setLoadError(userFacingApiError(result.reason, "Could not load the draft."));
        }
    }, [draftId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the draft; state is set only after the request settles
        void load();
    }, [load]);

    const sectionDef = PACK_SECTIONS.find((s) => s.id === section)!;
    const entries = useMemo(() => (view ? sectionEntries(section, view.files) : []), [view, section]);
    const selected = entries.find((e) => e.path === selectedPath) ?? null;
    const discarded = Boolean(view?.draft.discarded_at);

    async function runExport() {
        setActionError(null);
        try {
            setExported(await exportPackDraft(draftId));
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not export the draft."));
        }
    }

    async function discard() {
        setActionError(null);
        try {
            await discardPackDraft(draftId);
            router.push("/jurisdiction-packs");
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not discard the draft."));
        }
    }

    const title = view ? `${view.draft.pack_id} ${view.draft.base_version} → ${view.draft.version}` : undefined;

    return (
        <PageSheet>
            <PageHeader
                shrink
                loading={!view && !loadError}
                breadcrumbs={[
                    { label: "Jurisdiction packs", onClick: () => router.push("/jurisdiction-packs") },
                    { label: title, loading: !view && !loadError, skeletonClassName: "w-48" },
                ]}
            />
            <div className="@container min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-2 md:px-6">
                <div className="mx-auto max-w-4xl space-y-8">
                    {loadError ? (
                        <p className="text-sm text-red-700" role="alert">
                            {loadError}
                        </p>
                    ) : null}
                    {!view && !loadError ? <div className="h-40 animate-pulse rounded-xl bg-gray-100" /> : null}
                    {view ? (
                        <>
                            {view.draft.note ? <p className="break-words text-sm text-gray-700">{view.draft.note}</p> : null}
                            {discarded ? <p className={MUTED_TEXT_CLASS}>This draft was discarded and can no longer change.</p> : null}

                            <ProblemsPanel view={view} />

                            <section aria-labelledby="pack-entries-heading">
                                <h2 id="pack-entries-heading" className={SECTION_HEADING_CLASS}>
                                    Entries
                                </h2>
                                <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Pack sections">
                                    {PACK_SECTIONS.map((s) => (
                                        <PillButtonUI
                                            key={s.id}
                                            tone={s.id === section ? "black" : "white"}
                                            size="xs"
                                            type="button"
                                            aria-pressed={s.id === section}
                                            onClick={() => {
                                                setSection(s.id);
                                                setSelectedPath(null);
                                            }}
                                        >
                                            {s.label}
                                        </PillButtonUI>
                                    ))}
                                </div>
                                <div className="grid gap-4 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                                    <ul className="max-h-[32rem] space-y-1 overflow-y-auto" aria-label={`${sectionDef.label} entries`}>
                                        {entries.map((entry) => (
                                            <li key={entry.path}>
                                                <button
                                                    type="button"
                                                    aria-pressed={entry.path === selectedPath}
                                                    onClick={() => setSelectedPath(entry.path)}
                                                    className={cn(
                                                        "w-full rounded-lg px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40",
                                                        entry.path === selectedPath ? "bg-gray-900/5" : "hover:bg-gray-900/[0.03]",
                                                    )}
                                                >
                                                    <span className="block break-words text-sm font-medium text-gray-900">{entry.label}</span>
                                                    <span className="block break-words text-xs text-gray-500">{entry.detail}</span>
                                                </button>
                                            </li>
                                        ))}
                                        {entries.length === 0 ? <li className={MUTED_TEXT_CLASS}>Nothing in this section.</li> : null}
                                    </ul>
                                    {selected ? (
                                        <EntryEditor
                                            key={`${selected.path}:${view.edits.length}`}
                                            draftId={draftId}
                                            file={sectionDef.file}
                                            entry={selected}
                                            removable={sectionDef.list}
                                            appendPath={sectionDef.list ? `${listPath(section, view.files)}/-` : null}
                                            disabled={discarded}
                                            onSaved={() => void load()}
                                        />
                                    ) : (
                                        <p className={MUTED_TEXT_CLASS}>Choose an entry to change it.</p>
                                    )}
                                </div>
                            </section>

                            <PreviewPanel draftId={draftId} />

                            <HistoryPanel view={view} draftId={draftId} disabled={discarded} onChanged={() => void load()} />

                            <section aria-labelledby="pack-export-heading">
                                <h2 id="pack-export-heading" className={SECTION_HEADING_CLASS}>
                                    Export
                                </h2>
                                <p className={cn(MUTED_TEXT_CLASS, "mb-3")}>
                                    Export gives the version directory to commit. It is refused while the draft has problems.
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    <PillButtonUI tone="black" size="sm" type="button" onClick={() => void runExport()}>
                                        Export files
                                    </PillButtonUI>
                                    {!discarded ? (
                                        <PillButtonUI tone="danger" size="sm" type="button" onClick={() => void discard()}>
                                            Discard draft
                                        </PillButtonUI>
                                    ) : null}
                                </div>
                                {actionError ? (
                                    <p className="mt-2 text-sm text-red-700" role="alert">
                                        {actionError}
                                    </p>
                                ) : null}
                                {exported ? (
                                    <div className="mt-3 space-y-2">
                                        <p className="break-all text-sm text-gray-700">{exported.directory}</p>
                                        <div className="flex flex-wrap gap-2">
                                            {exported.files.map((file) => (
                                                <PillButtonUI
                                                    key={file.name}
                                                    tone="white"
                                                    size="xs"
                                                    type="button"
                                                    onClick={() => downloadText(file.name, file.content)}
                                                >
                                                    Download {file.name}
                                                </PillButtonUI>
                                            ))}
                                        </div>
                                        <p className={MUTED_TEXT_CLASS}>{exported.registry_note}</p>
                                    </div>
                                ) : null}
                            </section>
                        </>
                    ) : null}
                </div>
            </div>
        </PageSheet>
    );
}

function ProblemsPanel({ view }: { view: PackDraftView }) {
    return (
        <section aria-labelledby="pack-problems-heading">
            <h2 id="pack-problems-heading" className={SECTION_HEADING_CLASS}>
                {view.problems.length === 0 ? "No problems" : `${view.problems.length} problem${view.problems.length === 1 ? "" : "s"}`}
            </h2>
            {view.problems.length === 0 ? (
                <p className={MUTED_TEXT_CLASS}>The draft passes every check the pack tests apply.</p>
            ) : (
                <ul className="space-y-1">
                    {view.problems.map((problem, index) => (
                        <li key={`${problem.check}-${index}`} className="break-words text-sm text-red-700">
                            <span className="font-medium">{problem.check}:</span> {problem.message}
                        </li>
                    ))}
                </ul>
            )}
            {view.base_problems > 0 ? (
                <p className={MUTED_TEXT_CLASS}>{view.base_problems} of these were already in the version this draft starts from.</p>
            ) : null}
        </section>
    );
}

function EntryEditor({
    draftId,
    file,
    entry,
    removable,
    appendPath,
    disabled,
    onSaved,
}: {
    draftId: string;
    file: PackFile;
    entry: PackEntry;
    removable: boolean;
    appendPath: string | null;
    disabled: boolean;
    onSaved: () => void;
}) {
    const [jsonText, setJsonText] = useState(() => JSON.stringify(entry.value, null, 2));
    const [reason, setReason] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const verification = entry.verificationPath;

    async function submit(op: "set" | "remove", path: string, value?: unknown) {
        if (!reason.trim()) {
            setError("Say why the change is made.");
            return;
        }
        setSaving(true);
        setError(null);
        try {
            await addPackDraftEdit(draftId, { file, op, path, value, reason: reason.trim() });
            onSaved();
        } catch (err) {
            setError(userFacingApiError(err, "Could not save the change."));
            setSaving(false);
        }
    }

    function saveJson(path: string) {
        const parsed = parseJsonText(jsonText);
        if (!parsed.ok) {
            setError(`The entry is not valid JSON: ${parsed.message}`);
            return;
        }
        void submit("set", path, parsed.value);
    }

    return (
        <GlassCardUI>
            <div className="space-y-4 px-4 py-4">
                <p className="break-all text-xs text-gray-500">
                    {file} · {entry.path}
                </p>
                {verification ? (
                    <VerificationEditor
                        value={(() => {
                            const parts = verification.slice(entry.path.length + 1).split("/");
                            let node: unknown = entry.value;
                            for (const part of parts) node = (node as Record<string, unknown> | undefined)?.[part];
                            return node;
                        })()}
                        disabled={disabled || saving}
                        onSave={(value) => void submit("set", verification, value)}
                    />
                ) : null}
                <div>
                    <FieldLabel htmlFor="pack-entry-json">Entry (JSON)</FieldLabel>
                    <textarea
                        id="pack-entry-json"
                        className={CODE_AREA_CLASS}
                        value={jsonText}
                        spellCheck={false}
                        disabled={disabled}
                        onChange={(event) => setJsonText(event.target.value)}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="pack-entry-reason">Why</FieldLabel>
                    <FormTextInput
                        id="pack-entry-reason"
                        value={reason}
                        maxLength={2000}
                        disabled={disabled}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder="What changed in the law or the standard"
                    />
                </div>
                {error ? (
                    <p className="break-words text-sm text-red-700" role="alert">
                        {error}
                    </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                    <PillButtonUI tone="black" size="sm" type="button" disabled={disabled || saving} onClick={() => saveJson(entry.path)}>
                        Save entry
                    </PillButtonUI>
                    {appendPath ? (
                        <PillButtonUI tone="white" size="sm" type="button" disabled={disabled || saving} onClick={() => saveJson(appendPath)}>
                            Add as new entry
                        </PillButtonUI>
                    ) : null}
                    {removable ? (
                        <PillButtonUI
                            tone="danger"
                            size="sm"
                            type="button"
                            disabled={disabled || saving}
                            onClick={() => void submit("remove", entry.path)}
                        >
                            Remove entry
                        </PillButtonUI>
                    ) : null}
                </div>
            </div>
        </GlassCardUI>
    );
}

function VerificationEditor({
    value,
    disabled,
    onSave,
}: {
    value: unknown;
    disabled: boolean;
    onSave: (value: ReturnType<typeof verificationValue>) => void;
}) {
    const [draft, setDraft] = useState<VerificationDraft>(() => verificationDraft(value));
    const set = (patch: Partial<VerificationDraft>) => setDraft((d) => ({ ...d, ...patch }));
    return (
        <fieldset className="space-y-3 rounded-xl border border-gray-200 px-3 py-3">
            <legend className="px-1 text-sm font-medium text-gray-700">Verification</legend>
            <div>
                <FieldLabel as="p">Status</FieldLabel>
                <ModalSelect
                    id="pack-verification-status"
                    aria-label="Verification status"
                    value={draft.status}
                    options={[
                        { value: "unverified", label: "Unverified" },
                        { value: "partial", label: "Partial (official listing or excerpt)" },
                        { value: "verified", label: "Verified (read in full on the official site)" },
                    ]}
                    onChange={(status) =>
                        set({
                            status: status as VerificationDraft["status"],
                            ...(status === "verified" ? { method: "official-full-text" } : {}),
                        })
                    }
                />
            </div>
            <div className="grid gap-3 @lg:grid-cols-2">
                <div>
                    <FieldLabel htmlFor="pack-verification-method">Method</FieldLabel>
                    <FormTextInput id="pack-verification-method" value={draft.method} onChange={(e) => set({ method: e.target.value })} />
                </div>
                <div>
                    <FieldLabel htmlFor="pack-verification-date">Checked on</FieldLabel>
                    <FormTextInput
                        id="pack-verification-date"
                        type="date"
                        value={draft.checkedOn}
                        onChange={(e) => set({ checkedOn: e.target.value })}
                    />
                </div>
            </div>
            <div>
                <FieldLabel htmlFor="pack-verification-sources">Official sources, one URL per line</FieldLabel>
                <textarea
                    id="pack-verification-sources"
                    className={TEXTAREA_CLASS}
                    value={draft.sources}
                    onChange={(e) => set({ sources: e.target.value })}
                />
            </div>
            <div>
                <FieldLabel htmlFor="pack-verification-note">What was checked</FieldLabel>
                <textarea id="pack-verification-note" className={TEXTAREA_CLASS} value={draft.note} onChange={(e) => set({ note: e.target.value })} />
            </div>
            <PillButtonUI tone="white" size="sm" type="button" disabled={disabled} onClick={() => onSave(verificationValue(draft))}>
                Save verification
            </PillButtonUI>
        </fieldset>
    );
}

function PreviewPanel({ draftId }: { draftId: string }) {
    const [cases, setCases] = useState<CaseMembership[] | null>(null);
    const [caseId, setCaseId] = useState("");
    const [asOf, setAsOf] = useState("");
    const [preview, setPreview] = useState<PackDraftPreview | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [running, setRunning] = useState(false);

    useEffect(() => {
        listCases()
            .then((list) => {
                setCases(list);
                setCaseId((current) => current || list[0]?.case_id || "");
            })
            .catch((err: unknown) => {
                setCases([]);
                setError(userFacingApiError(err, "Could not load your cases."));
            });
    }, []);

    async function run() {
        setRunning(true);
        setError(null);
        try {
            setPreview(await previewPackDraft(draftId, { case_id: caseId, ...(asOf ? { as_of: asOf } : {}) }));
        } catch (err) {
            setPreview(null);
            setError(userFacingApiError(err, "Could not preview the draft on that case."));
        } finally {
            setRunning(false);
        }
    }

    return (
        <section aria-labelledby="pack-preview-heading">
            <h2 id="pack-preview-heading" className={SECTION_HEADING_CLASS}>
                Preview on a case
            </h2>
            <p className={cn(MUTED_TEXT_CLASS, "mb-3")}>
                Runs the case twice, as your side sees it: with the bundled pack and with this draft. The case itself keeps the
                bundled pack.
            </p>
            {cases && cases.length === 0 && !error ? <p className={MUTED_TEXT_CLASS}>You are not on any case.</p> : null}
            {cases && cases.length > 0 ? (
                <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-56 flex-1">
                        <FieldLabel as="p">Case</FieldLabel>
                        <ModalSelect
                            id="pack-preview-case"
                            aria-label="Case"
                            value={caseId}
                            options={cases.map((c) => ({ value: c.case_id, label: c.title }))}
                            onChange={setCaseId}
                        />
                    </div>
                    <div>
                        <FieldLabel htmlFor="pack-preview-as-of">As of</FieldLabel>
                        <FormTextInput id="pack-preview-as-of" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
                    </div>
                    <PillButtonUI tone="black" size="sm" type="button" disabled={!caseId || running} onClick={() => void run()}>
                        Preview
                    </PillButtonUI>
                </div>
            ) : null}
            {error ? (
                <p className="mt-2 text-sm text-red-700" role="alert">
                    {error}
                </p>
            ) : null}
            {preview ? (
                <div className="mt-4 space-y-4">
                    <p className={MUTED_TEXT_CLASS}>As of {preview.as_of}</p>
                    <DiffList
                        title="Flags"
                        part={preview.diff.flags}
                        describe={(f) => `${f.title} (${f.type}, ${f.severity})`}
                        describeChange={(b, a) => `${a.title}: ${b.severity} → ${a.severity}${b.state !== a.state ? `, ${b.state} → ${a.state}` : ""}`}
                    />
                    <DiffList
                        title="Documents"
                        part={preview.diff.documents}
                        describe={(d) => `${d.title}${d.instanceKey ? ` (${d.instanceKey})` : ""}, ${d.level}`}
                        describeChange={(b, a) => `${a.title}: ${b.level} → ${a.level}`}
                    />
                    <DiffList
                        title="Clocks"
                        part={preview.diff.clocks}
                        describe={(c) => `${c.title}, due ${c.dueOn}`}
                        describeChange={(b, a) => `${a.title}: due ${b.dueOn} → ${a.dueOn}`}
                    />
                </div>
            ) : null}
        </section>
    );
}

function DiffList<T>({
    title,
    part,
    describe,
    describeChange,
}: {
    title: string;
    part: PackDiffPart<T>;
    describe: (item: T) => string;
    describeChange: (before: T, after: T) => string;
}) {
    const none = part.added.length === 0 && part.removed.length === 0 && part.changed.length === 0;
    return (
        <div>
            <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">{title}</h3>
            {none ? (
                <p className={MUTED_TEXT_CLASS}>No change ({part.unchanged} the same).</p>
            ) : (
                <ul className="space-y-1">
                    {part.added.map((item, i) => (
                        <li key={`a${i}`} className="break-words text-sm text-gray-700">
                            New: {describe(item)}
                        </li>
                    ))}
                    {part.removed.map((item, i) => (
                        <li key={`r${i}`} className="break-words text-sm text-gray-700">
                            Gone: {describe(item)}
                        </li>
                    ))}
                    {part.changed.map((c, i) => (
                        <li key={`c${i}`} className="break-words text-sm text-gray-700">
                            Changed: {describeChange(c.before, c.after)}
                        </li>
                    ))}
                    <li className={MUTED_TEXT_CLASS}>{part.unchanged} the same.</li>
                </ul>
            )}
        </div>
    );
}

function HistoryPanel({
    view,
    draftId,
    disabled,
    onChanged,
}: {
    view: PackDraftView;
    draftId: string;
    disabled: boolean;
    onChanged: () => void;
}) {
    const [error, setError] = useState<string | null>(null);
    const rejected = new Map(view.rejected.map((r) => [r.edit_id, r.message]));

    async function revert(editId: string) {
        setError(null);
        try {
            await revertPackDraftEdit(draftId, editId);
            onChanged();
        } catch (err) {
            setError(userFacingApiError(err, "Could not revert that change."));
        }
    }

    return (
        <section aria-labelledby="pack-history-heading">
            <h2 id="pack-history-heading" className={SECTION_HEADING_CLASS}>
                Changes
            </h2>
            {view.edits.length === 0 ? <p className={MUTED_TEXT_CLASS}>No changes yet.</p> : null}
            <ol className="space-y-2">
                {view.edits.map((edit) => (
                    <li key={edit.id} className="rounded-lg px-3 py-2 text-sm text-gray-700">
                        <p className="break-words">
                            <span className="font-medium text-gray-900">{STATE_LABELS[edit.state]}</span>
                            {edit.op === "revert" ? null : (
                                <>
                                    {" "}
                                    · {edit.op} {edit.file}
                                    <span className="break-all"> {edit.path}</span>
                                </>
                            )}
                        </p>
                        <p className="break-words">{edit.reason}</p>
                        {rejected.has(edit.id) ? <p className="break-words text-red-700">{rejected.get(edit.id)}</p> : null}
                        <p className={MUTED_TEXT_CLASS}>{edit.created_at.slice(0, 16).replace("T", " ")}</p>
                        {edit.state === "applied" || edit.state === "rejected" ? (
                            <PillButtonUI tone="white" size="xs" type="button" disabled={disabled} onClick={() => void revert(edit.id)}>
                                Revert
                            </PillButtonUI>
                        ) : null}
                    </li>
                ))}
            </ol>
            {error ? (
                <p className="mt-2 text-sm text-red-700" role="alert">
                    {error}
                </p>
            ) : null}
        </section>
    );
}
