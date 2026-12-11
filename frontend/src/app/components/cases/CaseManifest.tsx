"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import { FieldLabel, FORM_CONTROL_GLASS_CLASS, FormTextInput } from "@/app/components/ui/form-field";
import {
    classifyCaseDocument,
    getCaseManifest,
    listCaseDocuments,
    recordCaseFact,
    recordCaseRequest,
    resolveCaseFlag,
    respondToCaseEntry,
    type CaseDocument,
    type CaseFactDefinition,
    type CaseFlagSeverity,
    type CaseManifest as CaseManifestData,
    type CaseManifestFlag,
    type CaseManifestStatement,
    type CaseMembership,
    type CaseSide,
    type CaseVisibility,
} from "@/app/lib/mikeApi";
import { prefillDate, prefillText } from "@/app/lib/caseAssistant/prefill";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const SUBHEADING_CLASS = "text-xs font-medium uppercase tracking-wide text-gray-500";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const TEXTAREA_CLASS = cn(FORM_CONTROL_GLASS_CLASS, "min-h-20 w-full resize-y py-2");

export const FLAG_TYPE_LABELS: Record<string, string> = {
    missing: "Missing",
    unfinished: "Unfinished",
    pending: "Pending",
    clock: "Deadline",
    unverified_authority: "Pack not verified",
    contradictory: "Contradictory",
    unclear: "Unclear",
    infeasible: "Infeasible",
};

const SEVERITY_LABELS: Record<CaseFlagSeverity, string> = { high: "High", medium: "Medium", low: "Low" };
const SEVERITY_ORDER: CaseFlagSeverity[] = ["high", "medium", "low"];

const OWNER_LABELS: Record<string, string> = {
    parent: "Parent",
    agency: "Agency",
    attorney: "Attorney",
    court: "Court",
    any: "Any side",
};

const LEVEL_LABELS: Record<string, string> = {
    required: "Required",
    conditional: "Required here",
    optional: "Optional",
};

const VISIBILITY_OPTIONS: { value: CaseVisibility; label: string }[] = [
    { value: "side", label: "My side only" },
    { value: "shared", label: "All sides" },
];

/** A fact or field value as a reader would say it. */
export function formatFactValue(value: unknown): string {
    if (value === null || value === undefined) return "Not stated";
    if (value === true) return "Yes";
    if (value === false) return "No";
    if (Array.isArray(value)) return value.length ? value.join(", ") : "None";
    return String(value);
}

/** Sort flags: open first, then by severity, then by title. */
export function sortFlags(flags: CaseManifestFlag[]): CaseManifestFlag[] {
    return [...flags].sort((a, b) => {
        if ((a.state === "open") !== (b.state === "open")) return a.state === "open" ? -1 : 1;
        const bySeverity = SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);
        return bySeverity || a.title.localeCompare(b.title);
    });
}

/**
 * What the case's jurisdiction pack expects of this case: the documents it
 * should hold, the clocks that run, and every flag that something is
 * missing, contradictory, unclear, unfinished, pending or overdue. The
 * server derives all of it from the record; this view shows it and lets a
 * side state the facts, document types, resolutions and requests it rests on.
 */
export function CaseManifest({
    caseId,
    seat,
    sides,
}: {
    caseId: string;
    seat: CaseMembership;
    sides: CaseSide[];
}) {
    const [manifest, setManifest] = useState<CaseManifestData | null>(null);
    const [documents, setDocuments] = useState<CaseDocument[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [panel, setPanel] = useState<"fact" | "type" | "request" | null>(null);
    const [showAuthority, setShowAuthority] = useState(false);
    const canWrite = seat.status === "active";

    const load = useCallback(async () => {
        try {
            const [next, docs] = await Promise.all([getCaseManifest(caseId), listCaseDocuments(caseId)]);
            setManifest(next);
            setDocuments(docs.filter((doc) => !doc.withdrawn_at));
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load what this case is missing."));
        }
    }, [caseId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the manifest for this case; state is set only after the request settles
        void load();
    }, [load]);

    const sideLabel = useCallback(
        (sideId: string) => sides.find((side) => side.id === sideId)?.label ?? "Another side",
        [sides],
    );

    const act = useCallback(
        async (work: () => Promise<unknown>, fallback: string) => {
            setActionError(null);
            try {
                await work();
                await load();
                return true;
            } catch (error) {
                setActionError(userFacingApiError(error, fallback));
                return false;
            }
        },
        [load],
    );
    const respond = useCallback(
        (entryId: string, response: "confirm" | "dispute", text?: string) =>
            act(() => respondToCaseEntry(caseId, entryId, { response, text }), "Could not record your response."),
        [act, caseId],
    );

    const flags = useMemo(() => {
        if (!manifest) return [];
        return sortFlags(manifest.flags.filter((flag) => showAuthority || flag.type !== "unverified_authority"));
    }, [manifest, showAuthority]);
    const hiddenAuthority = manifest?.flags.filter((flag) => flag.type === "unverified_authority").length ?? 0;
    const openCount = manifest?.flags.filter((flag) => flag.state === "open" && flag.type !== "unverified_authority").length ?? 0;

    return (
        <section aria-labelledby="case-manifest-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-manifest-heading" className={cn("min-w-0 flex-1", SECTION_HEADING_CLASS)}>
                    What&apos;s missing
                </h2>
                {canWrite && manifest?.pack ? (
                    <>
                        <PillButtonUI tone="white" size="sm" onClick={() => setPanel(panel === "fact" ? null : "fact")}>
                            State a fact
                        </PillButtonUI>
                        <PillButtonUI tone="white" size="sm" onClick={() => setPanel(panel === "type" ? null : "type")}>
                            Say what a document is
                        </PillButtonUI>
                        <PillButtonUI tone="white" size="sm" onClick={() => setPanel(panel === "request" ? null : "request")}>
                            Record a request
                        </PillButtonUI>
                    </>
                ) : null}
            </div>

            {actionError ? (
                <p role="alert" className="text-sm text-red-700">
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
            ) : manifest === null ? (
                <div className="space-y-2" aria-busy="true">
                    {[1, 2, 3].map((placeholder) => (
                        <GlassCardUI key={placeholder}>
                            <div className="space-y-1.5 px-4 py-3">
                                <span className="block h-4 w-64 max-w-full animate-pulse rounded bg-gray-200" />
                                <span className="block h-3 w-80 max-w-full animate-pulse rounded bg-gray-200" />
                            </div>
                        </GlassCardUI>
                    ))}
                </div>
            ) : manifest.pack === null ? (
                <p className={MUTED_TEXT_CLASS}>
                    No jurisdiction pack covers {manifest.case.jurisdiction} yet, so there is nothing to check this case
                    against.
                </p>
            ) : (
                <>
                    <p className={MUTED_TEXT_CLASS}>
                        Checked against {manifest.pack.title}, pack {manifest.pack.id}@{manifest.pack.version}
                        {manifest.pack.status === "draft" ? " (draft: not yet checked against the official texts)" : ""}, as of{" "}
                        {manifest.as_of}. {openCount === 1 ? "1 open flag." : `${openCount} open flags.`}
                    </p>

                    {panel === "fact" ? (
                        <FactForm
                            manifest={manifest}
                            onCancel={() => setPanel(null)}
                            onSubmit={async (input) => {
                                const done = await act(() => recordCaseFact(caseId, input), "Could not record the fact.");
                                if (done) setPanel(null);
                            }}
                        />
                    ) : null}
                    {panel === "type" ? (
                        <DocumentTypeForm
                            manifest={manifest}
                            documents={documents}
                            onCancel={() => setPanel(null)}
                            onSubmit={async (caseDocumentId, input) => {
                                const done = await act(
                                    () => classifyCaseDocument(caseId, caseDocumentId, input),
                                    "Could not record the document type.",
                                );
                                if (done) setPanel(null);
                            }}
                        />
                    ) : null}
                    {panel === "request" ? (
                        <RequestForm
                            sides={sides.filter((side) => side.id !== seat.side_id)}
                            onCancel={() => setPanel(null)}
                            onSubmit={async (input) => {
                                const done = await act(() => recordCaseRequest(caseId, input), "Could not record the request.");
                                if (done) setPanel(null);
                            }}
                        />
                    ) : null}

                    <FlagList
                        flags={flags}
                        manifest={manifest}
                        seat={seat}
                        canWrite={canWrite}
                        sideLabel={sideLabel}
                        onRespond={respond}
                        onResolve={(input) =>
                            act(() => resolveCaseFlag(caseId, input), "Could not record the resolution.")
                        }
                    />
                    {hiddenAuthority > 0 ? (
                        <PillButtonUI tone="white" size="xs" onClick={() => setShowAuthority(!showAuthority)}>
                            {showAuthority
                                ? "Hide pack verification flags"
                                : `Show ${hiddenAuthority} pack verification flag${hiddenAuthority === 1 ? "" : "s"}`}
                        </PillButtonUI>
                    ) : null}

                    <DocumentChecklist manifest={manifest} documents={documents} />
                    <FactList manifest={manifest} seat={seat} sideLabel={sideLabel} onRespond={respond} />
                    <Classifications manifest={manifest} documents={documents} seat={seat} sideLabel={sideLabel} onRespond={respond} />
                </>
            )}
        </section>
    );
}

/** Confirm or dispute another side's shared statement. A dispute needs a reason. */
export function Answer({
    statement,
    seat,
    onRespond,
}: {
    statement: CaseManifestStatement;
    seat: CaseMembership;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
}) {
    const [disputing, setDisputing] = useState(false);
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    if (seat.status !== "active" || statement.visibility !== "shared" || statement.side_id === seat.side_id) {
        return null;
    }
    const mine = statement.stances[seat.side_id];
    const run = async (response: "confirm" | "dispute", text?: string) => {
        setBusy(true);
        const done = await onRespond(statement.entry_id, response, text);
        setBusy(false);
        if (done) {
            setDisputing(false);
            setReason("");
        }
    };
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                {mine ? (
                    <span className={MUTED_TEXT_CLASS}>Your side {mine === "confirm" ? "confirmed" : "disputed"} this.</span>
                ) : null}
                {mine !== "confirm" ? (
                    <PillButtonUI tone="white" size="xs" loading={busy} onClick={() => void run("confirm")}>
                        Confirm
                    </PillButtonUI>
                ) : null}
                {mine !== "dispute" ? (
                    <PillButtonUI tone="white" size="xs" onClick={() => setDisputing(!disputing)}>
                        Dispute
                    </PillButtonUI>
                ) : null}
            </div>
            {disputing ? (
                <form
                    className="space-y-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (reason.trim()) void run("dispute", reason.trim());
                    }}
                >
                    <FieldLabel htmlFor={`answer-${statement.entry_id}`}>Why your side disputes this</FieldLabel>
                    <textarea
                        id={`answer-${statement.entry_id}`}
                        className={TEXTAREA_CLASS}
                        value={reason}
                        maxLength={10_000}
                        onChange={(event) => setReason(event.target.value)}
                        required
                    />
                    <PillButtonUI type="submit" tone="black" size="xs" loading={busy} disabled={!reason.trim()}>
                        Record dispute
                    </PillButtonUI>
                </form>
            ) : null}
        </div>
    );
}

export function statedBy(statement: CaseManifestStatement, sideLabel: (id: string) => string): string {
    const parts = [`${sideLabel(statement.side_id)}`];
    for (const [sideId, stance] of Object.entries(statement.stances)) {
        parts.push(`${stance === "confirm" ? "confirmed" : "disputed"} by ${sideLabel(sideId)}`);
    }
    return parts.join(" · ");
}

function FlagList({
    flags,
    manifest,
    seat,
    canWrite,
    sideLabel,
    onRespond,
    onResolve,
}: {
    flags: CaseManifestFlag[];
    manifest: CaseManifestData;
    seat: CaseMembership;
    canWrite: boolean;
    sideLabel: (id: string) => string;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
    onResolve: (input: {
        visibility: CaseVisibility;
        flag_key: string;
        state: "not_applicable" | "resolved";
        reason: string;
    }) => Promise<boolean>;
}) {
    const [resolving, setResolving] = useState<string | null>(null);
    if (flags.length === 0) {
        return <p className={MUTED_TEXT_CLASS}>No flags. Nothing the pack checks is missing, overdue or in dispute.</p>;
    }
    return (
        <ul className="space-y-2" aria-label="Flags">
            {flags.map((flag) => {
                const resolutions = manifest.resolutions.filter((r) => r.flag_key === flag.key);
                return (
                    <li key={flag.key}>
                        <GlassCardUI>
                            <div className="space-y-2 px-4 py-3">
                                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                                    <p className="min-w-0 flex-1 break-words text-sm font-medium text-gray-900">{flag.title}</p>
                                    <span className={MUTED_TEXT_CLASS}>
                                        {FLAG_TYPE_LABELS[flag.type] ?? flag.type} · {SEVERITY_LABELS[flag.severity]}
                                        {flag.state !== "open"
                                            ? ` · ${flag.state === "resolved" ? "Resolved" : "Does not apply"}`
                                            : ""}
                                    </span>
                                </div>
                                <p className={MUTED_TEXT_CLASS}>
                                    For: {OWNER_LABELS[flag.owner] ?? flag.owner}. To clear: {flag.clearedBy}
                                </p>
                                {typeof flag.evidence.dueOn === "string" ? (
                                    <p className={MUTED_TEXT_CLASS}>Due {flag.evidence.dueOn}</p>
                                ) : null}
                                {resolutions.map((resolution) => (
                                    <div key={resolution.entry_id} className="space-y-1 border-l-2 border-gray-200 pl-3">
                                        <p className="break-words text-sm text-gray-700">
                                            {resolution.state === "resolved" ? "Resolved" : "Does not apply"}: {resolution.reason}
                                        </p>
                                        <p className={MUTED_TEXT_CLASS}>
                                            {statedBy(resolution, sideLabel)}
                                            {resolution.applied ? "" : " · not applied while disputed"}
                                        </p>
                                        <Answer statement={resolution} seat={seat} onRespond={onRespond} />
                                    </div>
                                ))}
                                {canWrite && flag.state === "open" ? (
                                    resolving === flag.key ? (
                                        <ResolveForm
                                            flagKey={flag.key}
                                            onCancel={() => setResolving(null)}
                                            onSubmit={async (input) => {
                                                const done = await onResolve(input);
                                                if (done) setResolving(null);
                                            }}
                                        />
                                    ) : (
                                        <PillButtonUI tone="white" size="xs" onClick={() => setResolving(flag.key)}>
                                            Resolve
                                        </PillButtonUI>
                                    )
                                ) : null}
                            </div>
                        </GlassCardUI>
                    </li>
                );
            })}
        </ul>
    );
}

function ResolveForm({
    flagKey,
    onCancel,
    onSubmit,
}: {
    flagKey: string;
    onCancel: () => void;
    onSubmit: (input: {
        visibility: CaseVisibility;
        flag_key: string;
        state: "not_applicable" | "resolved";
        reason: string;
    }) => Promise<void>;
}) {
    const [state, setState] = useState<"not_applicable" | "resolved">("not_applicable");
    const [reason, setReason] = useState("");
    const [visibility, setVisibility] = useState<CaseVisibility>("shared");
    const [busy, setBusy] = useState(false);
    const id = `resolve-${flagKey.replace(/[^a-z0-9]/gi, "-")}`;
    return (
        <form
            className="space-y-2"
            onSubmit={async (event: FormEvent) => {
                event.preventDefault();
                if (!reason.trim()) return;
                setBusy(true);
                await onSubmit({ visibility, flag_key: flagKey, state, reason: reason.trim() });
                setBusy(false);
            }}
        >
            <ModalSegmentedToggle
                size="sm"
                value={state}
                onChange={setState}
                options={[
                    { value: "not_applicable", label: "Does not apply" },
                    { value: "resolved", label: "Resolved" },
                ]}
            />
            <FieldLabel htmlFor={id}>Reason every side will see</FieldLabel>
            <textarea
                id={id}
                className={TEXTAREA_CLASS}
                value={reason}
                maxLength={10_000}
                onChange={(event) => setReason(event.target.value)}
                required
            />
            <div className="flex flex-wrap items-center gap-2">
                <ModalSegmentedToggle size="sm" value={visibility} onChange={setVisibility} options={VISIBILITY_OPTIONS} />
                <PillButtonUI type="submit" tone="black" size="xs" loading={busy} disabled={!reason.trim()}>
                    Record
                </PillButtonUI>
                <PillButtonUI type="button" tone="white" size="xs" onClick={onCancel}>
                    Cancel
                </PillButtonUI>
            </div>
        </form>
    );
}

function DocumentChecklist({ manifest, documents }: { manifest: CaseManifestData; documents: CaseDocument[] }) {
    const titles = new Map(documents.map((doc) => [doc.id, doc.title]));
    const itemTitles = new Map<string, string>();
    for (const collection of manifest.collections) {
        for (const item of collection.items) itemTitles.set(item.key, item.title ?? item.key);
    }
    const rows = manifest.documents.filter((doc) => doc.level !== "optional" || doc.present);
    return (
        <div className="space-y-2">
            <h3 className={SUBHEADING_CLASS}>Documents this case should hold</h3>
            {rows.length === 0 ? (
                <p className={MUTED_TEXT_CLASS}>
                    None yet. State the case&apos;s facts (removal, petition, disposition) and the pack will list the
                    documents they call for.
                </p>
            ) : (
                <ul className="space-y-1" aria-label="Documents this case should hold">
                    {rows.map((doc) => (
                        <li
                            key={`${doc.documentTypeId}:${doc.instanceKey ?? ""}`}
                            className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm"
                        >
                            <span className="min-w-0 flex-1 break-words text-gray-800">
                                {doc.title}
                                {doc.expectedForms.length ? ` (${doc.expectedForms.join(", ")})` : ""}
                                {doc.instanceKey ? ` for ${itemTitles.get(doc.instanceKey) ?? doc.instanceKey}` : ""}
                            </span>
                            <span className={MUTED_TEXT_CLASS}>
                                {LEVEL_LABELS[doc.level] ?? doc.level} ·{" "}
                                {doc.present
                                    ? `${doc.confirmed ? "On file" : "On file, not yet confirmed"}: ${doc.case_document_ids
                                          .map((id) => titles.get(id) ?? "a filed document")
                                          .join(", ")}`
                                    : "Missing"}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function FactList({
    manifest,
    seat,
    sideLabel,
    onRespond,
}: {
    manifest: CaseManifestData;
    seat: CaseMembership;
    sideLabel: (id: string) => string;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
}) {
    const stated = manifest.facts.filter((fact) => fact.resolved || fact.derived_value !== null);
    const itemFacts = manifest.item_facts;
    return (
        <div className="space-y-2">
            <h3 className={SUBHEADING_CLASS}>Facts the pack reads</h3>
            {stated.length === 0 && itemFacts.length === 0 ? (
                <p className={MUTED_TEXT_CLASS}>No facts stated yet.</p>
            ) : (
                <ul className="space-y-2" aria-label="Facts">
                    {stated.map((fact) => (
                        <li key={fact.id} className="space-y-1 text-sm">
                            <p className="break-words text-gray-800">
                                {fact.title}:{" "}
                                <span className="font-medium">
                                    {formatFactValue(fact.resolved?.source === "stated" ? fact.resolved.value : fact.derived_value)}
                                </span>
                                {fact.resolved?.source !== "stated" && fact.derived_value !== null
                                    ? ` (from ${fact.derivedFrom ?? "the record"})`
                                    : ""}
                                {fact.resolved?.conflict ? " · the sides disagree" : ""}
                            </p>
                            {fact.resolved?.statements.map((statement) => (
                                <div key={statement.entry_id} className="space-y-1 pl-3">
                                    <p className={MUTED_TEXT_CLASS}>
                                        {formatFactValue(statement.value)}, stated by {statedBy(statement, sideLabel)}
                                        {statement.detail ? `: ${statement.detail}` : ""}
                                    </p>
                                    <Answer statement={statement} seat={seat} onRespond={onRespond} />
                                </div>
                            ))}
                            {fact.resolved?.drafts.length ? (
                                <p className={cn("pl-3", MUTED_TEXT_CLASS)}>
                                    Your side&apos;s private draft: {formatFactValue(fact.resolved.drafts.at(-1)?.value)}
                                </p>
                            ) : null}
                        </li>
                    ))}
                    {itemFacts.map((fact) => (
                        <li key={fact.key} className="space-y-1 text-sm">
                            <p className="break-words text-gray-800">
                                {manifest.collections.find((c) => c.name === fact.collection)?.title ?? fact.collection},{" "}
                                {fact.item_key}, {fact.fact}: <span className="font-medium">{formatFactValue(fact.value)}</span>
                                {fact.conflict ? " · the sides disagree" : ""}
                            </p>
                            {fact.statements.map((statement) => (
                                <div key={statement.entry_id} className="space-y-1 pl-3">
                                    <p className={MUTED_TEXT_CLASS}>
                                        {formatFactValue(statement.value)}, stated by {statedBy(statement, sideLabel)}
                                    </p>
                                    <Answer statement={statement} seat={seat} onRespond={onRespond} />
                                </div>
                            ))}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function Classifications({
    manifest,
    documents,
    seat,
    sideLabel,
    onRespond,
}: {
    manifest: CaseManifestData;
    documents: CaseDocument[];
    seat: CaseMembership;
    sideLabel: (id: string) => string;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
}) {
    if (manifest.classifications.length === 0) return null;
    const titles = new Map(documents.map((doc) => [doc.id, doc.title]));
    const types = new Map(manifest.document_types.map((type) => [type.id, type.title]));
    return (
        <div className="space-y-2">
            <h3 className={SUBHEADING_CLASS}>What each filed document is</h3>
            <ul className="space-y-2" aria-label="Document types">
                {manifest.classifications.map((c) => (
                    <li key={c.entry_id} className="space-y-1 text-sm">
                        <p className="break-words text-gray-800">
                            {titles.get(c.case_document_id) ?? "A filed document"} is the{" "}
                            {types.get(c.document_type_id) ?? c.document_type_id}
                            {c.instance_key ? ` (${c.instance_key})` : ""}
                        </p>
                        <p className={MUTED_TEXT_CLASS}>
                            {statedBy(c, sideLabel)}
                            {c.confirmed ? "" : " · not yet confirmed"}
                        </p>
                        <Answer statement={c} seat={seat} onRespond={onRespond} />
                    </li>
                ))}
            </ul>
        </div>
    );
}

function ValueInput({
    def,
    value,
    onChange,
}: {
    def: CaseFactDefinition;
    value: string;
    onChange: (next: string) => void;
}) {
    if (def.type === "boolean") {
        return (
            <ModalSegmentedToggle
                size="sm"
                value={value || "true"}
                onChange={onChange}
                options={[
                    { value: "true", label: "Yes" },
                    { value: "false", label: "No" },
                ]}
            />
        );
    }
    if (def.type === "enum") {
        return (
            <ModalSelect
                id="fact-value"
                aria-label="Value"
                value={value}
                options={(def.values ?? []).map((v) => ({ value: v, label: v }))}
                onChange={onChange}
            />
        );
    }
    return (
        <FormTextInput
            id="fact-value"
            type={def.type === "date" ? "date" : def.type === "number" ? "number" : "text"}
            placeholder={def.type === "dates" ? "YYYY-MM-DD, YYYY-MM-DD" : undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
        />
    );
}

/** Turn what the form holds into the value the API expects. */
export function factInputValue(def: CaseFactDefinition, raw: string): unknown {
    switch (def.type) {
        case "boolean":
            return raw !== "false";
        case "number":
            return Number(raw);
        case "dates":
            return raw
                .split(/[\s,]+/)
                .map((d) => d.trim())
                .filter(Boolean);
        default:
            return raw.trim();
    }
}

function FactForm({
    manifest,
    onCancel,
    onSubmit,
}: {
    manifest: CaseManifestData;
    onCancel: () => void;
    onSubmit: (input: {
        visibility: CaseVisibility;
        fact: string;
        value: unknown;
        collection?: string;
        item_key?: string;
        detail?: string;
    }) => Promise<void>;
}) {
    // "" for a case fact, else a collection name.
    const [collection, setCollection] = useState("");
    const [itemKey, setItemKey] = useState("");
    const [factId, setFactId] = useState(manifest.facts[0]?.id ?? "");
    const [raw, setRaw] = useState("");
    const [detail, setDetail] = useState("");
    const [visibility, setVisibility] = useState<CaseVisibility>("side");
    const [busy, setBusy] = useState(false);

    const collectionDef = manifest.collections.find((c) => c.name === collection) ?? null;
    const defs: CaseFactDefinition[] = collectionDef ? collectionDef.fields : manifest.facts;
    const def = defs.find((d) => d.id === factId) ?? defs[0];

    return (
        <GlassCardUI>
            <form
                className="space-y-3 p-4"
                onSubmit={async (event: FormEvent) => {
                    event.preventDefault();
                    if (!def) return;
                    setBusy(true);
                    await onSubmit({
                        visibility,
                        fact: def.id,
                        value: factInputValue(def, raw),
                        ...(collectionDef ? { collection: collectionDef.name, item_key: itemKey.trim() } : {}),
                        ...(detail.trim() ? { detail: detail.trim() } : {}),
                    });
                    setBusy(false);
                }}
            >
                <div>
                    <FieldLabel htmlFor="fact-about">About</FieldLabel>
                    <ModalSelect
                        id="fact-about"
                        aria-label="About"
                        value={collection || "case"}
                        options={[
                            { value: "case", label: "The case" },
                            ...manifest.collections
                                .filter((c) => !c.from_requirements)
                                .map((c) => ({ value: c.name, label: c.title })),
                        ]}
                        onChange={(next) => {
                            const name = next === "case" ? "" : next;
                            setCollection(name);
                            const nextDefs = manifest.collections.find((c) => c.name === name)?.fields ?? manifest.facts;
                            setFactId(nextDefs[0]?.id ?? "");
                            setRaw("");
                        }}
                    />
                </div>
                {collectionDef ? (
                    <div>
                        <FieldLabel htmlFor="fact-item">Which one (a short name you reuse, such as 2025-02-move)</FieldLabel>
                        <FormTextInput
                            id="fact-item"
                            value={itemKey}
                            maxLength={80}
                            onChange={(event) => setItemKey(event.target.value)}
                            required
                        />
                        {collectionDef.items.length ? (
                            <p className={MUTED_TEXT_CLASS}>Already recorded: {collectionDef.items.map((i) => i.key).join(", ")}</p>
                        ) : null}
                    </div>
                ) : null}
                <div>
                    <FieldLabel htmlFor="fact-name">Fact</FieldLabel>
                    <ModalSelect
                        id="fact-name"
                        aria-label="Fact"
                        value={def?.id ?? ""}
                        wrapLabels
                        options={defs.map((d) => ({ value: d.id, label: d.title }))}
                        onChange={(next) => {
                            setFactId(next);
                            setRaw("");
                        }}
                    />
                </div>
                {def ? (
                    <div>
                        <FieldLabel htmlFor="fact-value">Value</FieldLabel>
                        <ValueInput def={def} value={raw} onChange={setRaw} />
                    </div>
                ) : null}
                <div>
                    <FieldLabel htmlFor="fact-detail">Basis (optional)</FieldLabel>
                    <textarea
                        id="fact-detail"
                        className={TEXTAREA_CLASS}
                        value={detail}
                        maxLength={10_000}
                        onChange={(event) => setDetail(event.target.value)}
                    />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <ModalSegmentedToggle size="sm" value={visibility} onChange={setVisibility} options={VISIBILITY_OPTIONS} />
                    <PillButtonUI
                        type="submit"
                        tone="black"
                        size="sm"
                        loading={busy}
                        disabled={!def || (def.type !== "boolean" && !raw.trim()) || (Boolean(collectionDef) && !itemKey.trim())}
                    >
                        Record fact
                    </PillButtonUI>
                    <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                        Cancel
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}

function DocumentTypeForm({
    manifest,
    documents,
    onCancel,
    onSubmit,
}: {
    manifest: CaseManifestData;
    documents: CaseDocument[];
    onCancel: () => void;
    onSubmit: (
        caseDocumentId: string,
        input: { visibility: CaseVisibility; document_type_id: string; instance_key?: string },
    ) => Promise<void>;
}) {
    const [docId, setDocId] = useState(documents[0]?.id ?? "");
    const [typeId, setTypeId] = useState(manifest.document_types[0]?.id ?? "");
    const [itemKey, setItemKey] = useState("");
    const [visibility, setVisibility] = useState<CaseVisibility>("shared");
    const [busy, setBusy] = useState(false);
    const type = manifest.document_types.find((t) => t.id === typeId);
    const items = type?.collection ? (manifest.collections.find((c) => c.name === type.collection)?.items ?? []) : [];

    if (documents.length === 0) {
        return (
            <GlassCardUI>
                <div className="flex flex-wrap items-center gap-3 p-4">
                    <p className={cn("min-w-0 flex-1", MUTED_TEXT_CLASS)}>File a document on the case first.</p>
                    <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                        Close
                    </PillButtonUI>
                </div>
            </GlassCardUI>
        );
    }
    return (
        <GlassCardUI>
            <form
                className="space-y-3 p-4"
                onSubmit={async (event: FormEvent) => {
                    event.preventDefault();
                    setBusy(true);
                    await onSubmit(docId, {
                        visibility,
                        document_type_id: typeId,
                        ...(type?.collection ? { instance_key: itemKey } : {}),
                    });
                    setBusy(false);
                }}
            >
                <div>
                    <FieldLabel htmlFor="type-document">Filed document</FieldLabel>
                    <ModalSelect
                        id="type-document"
                        aria-label="Filed document"
                        value={docId}
                        wrapLabels
                        options={documents.map((doc) => ({ value: doc.id, label: doc.title }))}
                        onChange={setDocId}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="type-type">It is</FieldLabel>
                    <ModalSelect
                        id="type-type"
                        aria-label="Document type"
                        value={typeId}
                        wrapLabels
                        options={manifest.document_types.map((t) => ({
                            value: t.id,
                            label: `${t.title}${t.forms.length ? ` (${t.forms.join(", ")})` : ""}`,
                        }))}
                        onChange={(next) => {
                            setTypeId(next);
                            setItemKey("");
                        }}
                    />
                </div>
                {type?.collection ? (
                    <div>
                        <FieldLabel htmlFor="type-item">For which item</FieldLabel>
                        {items.length ? (
                            <ModalSelect
                                id="type-item"
                                aria-label="For which item"
                                value={itemKey}
                                wrapLabels
                                options={items.map((item) => ({ value: item.key, label: item.title ?? item.key }))}
                                onChange={setItemKey}
                            />
                        ) : (
                            <p className={MUTED_TEXT_CLASS}>
                                Nothing of that kind is recorded yet. Add the requirement or state the item first.
                            </p>
                        )}
                    </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                    <ModalSegmentedToggle size="sm" value={visibility} onChange={setVisibility} options={VISIBILITY_OPTIONS} />
                    <PillButtonUI
                        type="submit"
                        tone="black"
                        size="sm"
                        loading={busy}
                        disabled={!docId || !typeId || (Boolean(type?.collection) && !itemKey)}
                    >
                        Record
                    </PillButtonUI>
                    <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                        Cancel
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}

/** Expected items typed one per line, as the API takes them. */
export function expectedFromLines(text: string): Array<{ label: string }> {
    const seen = new Set<string>();
    const out: Array<{ label: string }> = [];
    for (const line of text.split("\n")) {
        const label = line.trim().slice(0, 300);
        const key = label.toLowerCase();
        if (!label || seen.has(key)) continue;
        seen.add(key);
        out.push({ label });
    }
    return out.slice(0, 100);
}

export function RequestForm({
    sides,
    onCancel,
    onSubmit,
    initial = {},
}: {
    sides: CaseSide[];
    /** Values the case assistant filled in (title, sent_on, expected lines). */
    initial?: Record<string, unknown>;
    onCancel: () => void;
    onSubmit: (input: {
        visibility: CaseVisibility;
        title: string;
        sent_on?: string;
        to_side_id?: string;
        expected?: Array<{ label: string }>;
    }) => Promise<void>;
}) {
    const [title, setTitle] = useState(() => prefillText(initial, "title"));
    const [expected, setExpected] = useState(() => prefillText(initial, "expected"));
    const [sentOn, setSentOn] = useState(() => prefillDate(initial, "sent_on"));
    const [toSide, setToSide] = useState(sides[0]?.id ?? "");
    const [busy, setBusy] = useState(false);
    return (
        <GlassCardUI>
            <form
                className="space-y-3 p-4"
                onSubmit={async (event: FormEvent) => {
                    event.preventDefault();
                    if (!title.trim()) return;
                    setBusy(true);
                    await onSubmit({
                        visibility: "shared",
                        title: title.trim(),
                        ...(sentOn ? { sent_on: sentOn } : {}),
                        ...(toSide ? { to_side_id: toSide } : {}),
                        ...(expectedFromLines(expected).length ? { expected: expectedFromLines(expected) } : {}),
                    });
                    setBusy(false);
                }}
            >
                <div>
                    <FieldLabel htmlFor="request-title">What was asked for</FieldLabel>
                    <FormTextInput id="request-title" value={title} maxLength={300} onChange={(event) => setTitle(event.target.value)} required />
                </div>
                <div>
                    <FieldLabel htmlFor="request-expected">What should come back, one per line (optional)</FieldLabel>
                    <textarea
                        id="request-expected"
                        className={TEXTAREA_CLASS}
                        value={expected}
                        placeholder={"Rent ledger\nInspection reports"}
                        onChange={(event) => setExpected(event.target.value)}
                    />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                        <FieldLabel htmlFor="request-sent">Sent on</FieldLabel>
                        <FormTextInput id="request-sent" type="date" value={sentOn} onChange={(event) => setSentOn(event.target.value)} />
                    </div>
                    {sides.length ? (
                        <div>
                            <FieldLabel htmlFor="request-to">Asked of</FieldLabel>
                            <ModalSelect
                                id="request-to"
                                aria-label="Asked of"
                                value={toSide}
                                options={sides.map((side) => ({ value: side.id, label: side.label }))}
                                onChange={setToSide}
                            />
                        </div>
                    ) : null}
                </div>
                <p className={MUTED_TEXT_CLASS}>
                    A request is shared with every side and stays pending until the side asked answers it here.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                    <PillButtonUI type="submit" tone="black" size="sm" loading={busy} disabled={!title.trim()}>
                        Record request
                    </PillButtonUI>
                    <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                        Cancel
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}
