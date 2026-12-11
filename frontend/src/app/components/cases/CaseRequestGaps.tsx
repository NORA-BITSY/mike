"use client";

// Records requests: what the caller's side asked for against what came back
// (docs/nora-request-gaps.md). The server computes the comparison; this shows
// it, with its limit, and writes requests and receipts. It describes the
// record only and suggests no next step.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import { FieldLabel, FORM_CONTROL_GLASS_CLASS, FormTextInput } from "@/app/components/ui/form-field";
import { Answer, RequestForm, expectedFromLines } from "./CaseManifest";
import {
    getCaseRequestGaps,
    listCaseDocuments,
    recordCaseRequest,
    recordCaseRequestReceipt,
    respondToCaseEntry,
    type CaseDocument,
    type CaseMembership,
    type CaseReceiptCompleteness,
    type CaseReceivedItem,
    type CaseRequestGap,
    type CaseRequestGapReport,
    type CaseRequestGapStatus,
    type CaseSide,
    type CaseVisibility,
} from "@/app/lib/mikeApi";
import { notePrefillSaved, useCasePrefill, type CasePrefill } from "@/app/lib/caseAssistant/prefill";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const TEXTAREA_CLASS = cn(FORM_CONTROL_GLASS_CLASS, "min-h-20 w-full resize-y py-2");

export const GAP_STATUS_LABELS: Record<CaseRequestGapStatus, string> = {
    no_expected_items: "Nothing listed to compare",
    nothing_recorded: "Nothing recorded as received",
    gaps: "Some listed items not received",
    all_expected_seen: "Every listed item received",
};

export const COMPLETENESS_LABELS: Record<CaseReceiptCompleteness, string> = {
    said_complete: "Responder said this was everything",
    said_partial: "Responder said more would follow",
    not_said: "Responder did not say",
};

const VISIBILITY_OPTIONS: Array<{ value: CaseVisibility; label: string }> = [
    { value: "shared", label: "Shared" },
    { value: "side", label: "Only my side" },
];

const NO_DOCUMENT = "";

const REQUEST_PREFILL = ["record_request"] as const;

export function CaseRequestGaps({ caseId, seat, sides }: { caseId: string; seat: CaseMembership; sides: CaseSide[] }) {
    const [report, setReport] = useState<CaseRequestGapReport | null>(null);
    const [documents, setDocuments] = useState<CaseDocument[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [asking, setAsking] = useState(false);
    // A request the case assistant filled in; the person checks and saves it.
    const [prefill, setPrefill] = useState<CasePrefill | null>(null);
    const canWrite = seat.status === "active";

    useCasePrefill(caseId, REQUEST_PREFILL, (next) => {
        if (!canWrite) return;
        setPrefill(next);
        setAsking(true);
    });

    const load = useCallback(async () => {
        try {
            const [next, docs] = await Promise.all([getCaseRequestGaps(caseId), listCaseDocuments(caseId)]);
            setReport(next);
            setDocuments(docs.filter((doc) => !doc.withdrawn_at));
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this case's records requests."));
        }
    }, [caseId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the report for this case; state is set only after the request settles
        void load();
    }, [load]);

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
    const sideLabel = (sideId: string | null) =>
        sides.find((side) => side.id === sideId)?.label ?? (sideId ? "Another side" : "Not named");

    return (
        <section aria-labelledby="case-request-gaps-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-request-gaps-heading" className={cn("min-w-0 flex-1", SECTION_HEADING_CLASS)}>
                    Records requests
                </h2>
                {canWrite ? (
                    <PillButtonUI tone="white" size="sm" onClick={() => setAsking(!asking)}>
                        Record a request
                    </PillButtonUI>
                ) : null}
            </div>
            {actionError ? (
                <p role="alert" className="text-sm text-red-700">
                    {actionError}
                </p>
            ) : null}
            {loadError ? (
                <p role="alert" className="text-sm text-red-700">
                    {loadError}
                </p>
            ) : null}
            {asking ? (
                <RequestForm
                    key={prefill?.seq ?? 0}
                    initial={prefill?.params}
                    sides={sides.filter((side) => side.id !== seat.side_id)}
                    onCancel={() => {
                        setAsking(false);
                        setPrefill(null);
                    }}
                    onSubmit={async (input) => {
                        const done = await act(() => recordCaseRequest(caseId, input), "Could not record the request.");
                        if (done) {
                            setAsking(false);
                            if (prefill) void notePrefillSaved(prefill);
                            setPrefill(null);
                        }
                    }}
                />
            ) : null}
            {report ? (
                <>
                    <p className={MUTED_TEXT_CLASS}>{report.inference_limit}</p>
                    {report.requests.length === 0 ? (
                        <p className={MUTED_TEXT_CLASS}>Your side has not recorded a request yet.</p>
                    ) : (
                        <ul className="space-y-3">
                            {report.requests.map((request) => (
                                <li key={request.entry_id}>
                                    <RequestCard
                                        request={request}
                                        seat={seat}
                                        canWrite={canWrite}
                                        documents={documents}
                                        sideLabel={sideLabel}
                                        onRespond={(entryId, response, text) =>
                                            act(
                                                () => respondToCaseEntry(caseId, entryId, { response, text }),
                                                "Could not record your response.",
                                            )
                                        }
                                        onReceipt={(input) =>
                                            act(
                                                () => recordCaseRequestReceipt(caseId, request.entry_id, input),
                                                "Could not record what came back.",
                                            )
                                        }
                                        onExpected={(lines) =>
                                            act(
                                                () =>
                                                    recordCaseRequest(caseId, {
                                                        visibility: request.visibility,
                                                        title: request.title,
                                                        ...(request.sent_on ? { sent_on: request.sent_on } : {}),
                                                        ...(request.to_side_id ? { to_side_id: request.to_side_id } : {}),
                                                        expected: [
                                                            ...request.expected.map(({ category, label }) => ({ category, label })),
                                                            ...expectedFromLines(lines).filter(
                                                                (item) =>
                                                                    !request.expected.some(
                                                                        (known) => known.label.toLowerCase() === item.label.toLowerCase(),
                                                                    ),
                                                            ),
                                                        ],
                                                        supersedes_id: request.entry_id,
                                                    }),
                                                "Could not update what the request asked for.",
                                            )
                                        }
                                    />
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            ) : null}
        </section>
    );
}

export function RequestCard({
    request,
    seat,
    canWrite,
    documents,
    sideLabel,
    onRespond,
    onReceipt,
    onExpected,
}: {
    request: CaseRequestGap;
    seat: CaseMembership;
    canWrite: boolean;
    documents: CaseDocument[];
    sideLabel: (sideId: string | null) => string;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
    onReceipt: (input: {
        visibility: CaseVisibility;
        received_on: string;
        completeness: CaseReceiptCompleteness;
        items: CaseReceivedItem[];
    }) => Promise<boolean>;
    onExpected: (lines: string) => Promise<boolean>;
}) {
    const [panel, setPanel] = useState<"receipt" | "expected" | null>(null);
    const received = new Set(request.received_categories);
    const docTitle = (id: string | undefined) => documents.find((doc) => doc.id === id)?.title ?? null;
    return (
        <GlassCardUI>
            <div className="space-y-3 px-4 py-3" aria-label={`Request: ${request.title}`}>
                <div className="space-y-0.5">
                    <p className="break-words text-sm font-medium text-gray-900">{request.title}</p>
                    <p className={MUTED_TEXT_CLASS}>
                        {request.sent_on ? `Sent ${request.sent_on}` : "Date not recorded"} · Asked of {sideLabel(request.to_side_id)}
                        {request.visibility === "side" ? " · Only your side sees this" : ""}
                    </p>
                    <p className="text-sm text-gray-700">{GAP_STATUS_LABELS[request.status]}</p>
                </div>
                {request.expected.length ? (
                    <ul className="space-y-0.5 text-sm" aria-label="What the request asked for">
                        {request.expected.map((item) => (
                            <li key={item.category} className={received.has(item.category) ? "text-gray-900" : "text-amber-800"}>
                                {received.has(item.category) ? "Received: " : "Not recorded as received: "}
                                {item.label}
                            </li>
                        ))}
                    </ul>
                ) : null}
                {request.unlisted.length ? (
                    <p className={MUTED_TEXT_CLASS}>Also received, not listed in the request: {request.unlisted.join(", ")}</p>
                ) : null}
                {request.receipts.length ? (
                    <div className="space-y-2">
                        <h3 className={SECTION_HEADING_CLASS}>What came back</h3>
                        <ul className="space-y-2">
                            {request.receipts.map((receipt) => (
                                <li key={receipt.entry_id} className="space-y-0.5 text-sm">
                                    <p className="text-gray-900">
                                        {receipt.received_on} · recorded by {sideLabel(receipt.side_id)}
                                        {receipt.draft ? " (only your side)" : ""}
                                        {receipt.disputed ? " · disputed, not counted" : ""}
                                    </p>
                                    <p className={MUTED_TEXT_CLASS}>{COMPLETENESS_LABELS[receipt.completeness]}</p>
                                    {receipt.items.length ? (
                                        <ul className="list-disc pl-5 text-gray-700">
                                            {receipt.items.map((item, index) => (
                                                <li key={`${item.category}-${index}`}>
                                                    {item.category}
                                                    {docTitle(item.case_document_id) ? ` (${docTitle(item.case_document_id)})` : ""}
                                                    {item.description ? `: ${item.description}` : ""}
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p className={MUTED_TEXT_CLASS}>Nothing enclosed.</p>
                                    )}
                                    <Answer
                                        statement={{
                                            entry_id: receipt.entry_id,
                                            side_id: receipt.side_id,
                                            visibility: receipt.visibility,
                                            created_at: "",
                                            stances: receipt.stances,
                                        }}
                                        seat={seat}
                                        onRespond={onRespond}
                                    />
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                {canWrite ? (
                    <div className="flex flex-wrap gap-2">
                        <PillButtonUI tone="white" size="xs" onClick={() => setPanel(panel === "receipt" ? null : "receipt")}>
                            Record what came back
                        </PillButtonUI>
                        <PillButtonUI tone="white" size="xs" onClick={() => setPanel(panel === "expected" ? null : "expected")}>
                            Add to what was asked for
                        </PillButtonUI>
                    </div>
                ) : null}
                {panel === "receipt" ? (
                    <ReceiptForm
                        request={request}
                        documents={documents}
                        onCancel={() => setPanel(null)}
                        onSubmit={async (input) => {
                            if (await onReceipt(input)) setPanel(null);
                        }}
                    />
                ) : null}
                {panel === "expected" ? (
                    <ExpectedForm
                        onCancel={() => setPanel(null)}
                        onSubmit={async (lines) => {
                            if (await onExpected(lines)) setPanel(null);
                        }}
                    />
                ) : null}
            </div>
        </GlassCardUI>
    );
}

function ExpectedForm({ onCancel, onSubmit }: { onCancel: () => void; onSubmit: (lines: string) => Promise<void> }) {
    const [lines, setLines] = useState("");
    const [busy, setBusy] = useState(false);
    return (
        <form
            className="space-y-2"
            onSubmit={async (event: FormEvent) => {
                event.preventDefault();
                if (!expectedFromLines(lines).length) return;
                setBusy(true);
                await onSubmit(lines);
                setBusy(false);
            }}
        >
            <FieldLabel htmlFor="request-more-expected">More items, one per line</FieldLabel>
            <textarea id="request-more-expected" className={TEXTAREA_CLASS} value={lines} onChange={(event) => setLines(event.target.value)} />
            <p className={MUTED_TEXT_CLASS}>This records a corrected request in place of the current one.</p>
            <div className="flex flex-wrap gap-2">
                <PillButtonUI type="submit" tone="black" size="sm" loading={busy} disabled={!expectedFromLines(lines).length}>
                    Save
                </PillButtonUI>
                <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                    Cancel
                </PillButtonUI>
            </div>
        </form>
    );
}

function ReceiptForm({
    request,
    documents,
    onCancel,
    onSubmit,
}: {
    request: CaseRequestGap;
    documents: CaseDocument[];
    onCancel: () => void;
    onSubmit: (input: {
        visibility: CaseVisibility;
        received_on: string;
        completeness: CaseReceiptCompleteness;
        items: CaseReceivedItem[];
    }) => Promise<void>;
}) {
    const [receivedOn, setReceivedOn] = useState("");
    const [completeness, setCompleteness] = useState<CaseReceiptCompleteness>("not_said");
    const [checked, setChecked] = useState<Record<string, boolean>>({});
    const [docFor, setDocFor] = useState<Record<string, string>>({});
    const [other, setOther] = useState("");
    const [visibility, setVisibility] = useState<CaseVisibility>(request.visibility === "side" ? "side" : "shared");
    const [busy, setBusy] = useState(false);
    const usable = documents.filter((doc) => visibility === "side" || doc.visibility === "shared");

    const items = (): CaseReceivedItem[] => [
        ...request.expected
            .filter((item) => checked[item.category])
            .map((item) => ({
                category: item.category,
                ...(docFor[item.category] ? { case_document_id: docFor[item.category] } : {}),
            })),
        ...expectedFromLines(other).map((line) => ({ category: line.label })),
    ];

    return (
        <form
            className="space-y-3"
            aria-label="Record what came back"
            onSubmit={async (event: FormEvent) => {
                event.preventDefault();
                if (!receivedOn) return;
                setBusy(true);
                await onSubmit({ visibility, received_on: receivedOn, completeness, items: items() });
                setBusy(false);
            }}
        >
            <div className="grid gap-3 sm:grid-cols-2">
                <div>
                    <FieldLabel htmlFor={`receipt-on-${request.entry_id}`}>Received on</FieldLabel>
                    <FormTextInput
                        id={`receipt-on-${request.entry_id}`}
                        type="date"
                        value={receivedOn}
                        required
                        onChange={(event) => setReceivedOn(event.target.value)}
                    />
                </div>
                <div>
                    <FieldLabel as="p" id={`receipt-completeness-${request.entry_id}`}>
                        Did the responder say it was everything?
                    </FieldLabel>
                    <ModalSelect
                        id={`receipt-completeness-select-${request.entry_id}`}
                        aria-label="Did the responder say it was everything?"
                        value={completeness}
                        options={(Object.keys(COMPLETENESS_LABELS) as CaseReceiptCompleteness[]).map((value) => ({
                            value,
                            label: COMPLETENESS_LABELS[value],
                        }))}
                        onChange={(value) => setCompleteness(value as CaseReceiptCompleteness)}
                    />
                </div>
            </div>
            {request.expected.length ? (
                <fieldset className="space-y-2">
                    <legend className="text-xs text-gray-500">Which listed items came back</legend>
                    {request.expected.map((item) => (
                        <div key={item.category} className="flex flex-wrap items-center gap-2">
                            <label className="flex items-center gap-2 text-sm text-gray-900">
                                <input
                                    type="checkbox"
                                    checked={Boolean(checked[item.category])}
                                    onChange={(event) => setChecked({ ...checked, [item.category]: event.target.checked })}
                                />
                                {item.label}
                            </label>
                            {checked[item.category] && usable.length ? (
                                <ModalSelect
                                    id={`receipt-doc-${request.entry_id}-${item.category}`}
                                    aria-label={`Filed copy of ${item.label}`}
                                    value={docFor[item.category] ?? NO_DOCUMENT}
                                    options={[
                                        { value: NO_DOCUMENT, label: "No filed copy" },
                                        ...usable.map((doc) => ({ value: doc.id, label: doc.title })),
                                    ]}
                                    onChange={(value) => setDocFor({ ...docFor, [item.category]: value })}
                                />
                            ) : null}
                        </div>
                    ))}
                </fieldset>
            ) : null}
            <div>
                <FieldLabel htmlFor={`receipt-other-${request.entry_id}`}>Anything else that came, one per line (optional)</FieldLabel>
                <textarea
                    id={`receipt-other-${request.entry_id}`}
                    className={TEXTAREA_CLASS}
                    value={other}
                    onChange={(event) => setOther(event.target.value)}
                />
            </div>
            <div className="flex flex-wrap items-center gap-2">
                {request.visibility === "shared" ? (
                    <ModalSegmentedToggle size="sm" value={visibility} onChange={setVisibility} options={VISIBILITY_OPTIONS} />
                ) : null}
                <PillButtonUI type="submit" tone="black" size="sm" loading={busy} disabled={!receivedOn}>
                    Record
                </PillButtonUI>
                <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                    Cancel
                </PillButtonUI>
            </div>
        </form>
    );
}
