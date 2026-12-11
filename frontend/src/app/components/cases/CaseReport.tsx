"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { FORM_CONTROL_GLASS_CLASS, FormTextInput } from "@/app/components/ui/form-field";
import { downloadBlob } from "@/app/lib/downloadDocument";
import {
    exportCaseRecord,
    getCaseReport,
    signCaseReport,
    withdrawCaseEntry,
    MikeApiError,
    type CaseCitation,
    type CaseExportFormat,
    type CaseProofLine,
    type CaseProofReason,
    type CaseSafetyCategory,
    type CaseReport as CaseReportData,
    type CaseReportStageState,
    type CaseReportView,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import { SIDE_KIND_LABELS } from "./caseLabels";
import { FLAG_TYPE_LABELS } from "./CaseManifest";
import { ScoringView } from "./CaseScores";
import { label } from "./CaseTracks";

const SECTION_HEADING_CLASS = "text-base font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const BODY_TEXT_CLASS = "break-words text-sm text-gray-700";
const TABLE_CLASS = "w-full border-collapse text-left text-sm print:text-xs";
const TH_CLASS = "border-b border-gray-300 px-2 py-1.5 font-medium text-gray-700 align-bottom";
const TD_CLASS = "border-b border-gray-100 px-2 py-1.5 align-top text-gray-700 break-words";
const TEXTAREA_CLASS = cn(FORM_CONTROL_GLASS_CLASS, "min-h-20 w-full resize-y py-2");

export const REPORT_STAGES = ["required", "communicated", "enabled", "attempted", "completed", "verified"] as const;

const STAGE_STATE_LABELS: Record<CaseReportStageState, string> = {
    open: "Open",
    claimed: "Claimed",
    confirmed: "Confirmed",
    verified: "Verified",
    partly_met: "Partly met",
    not_met: "Not met",
    not_applicable: "Not applicable",
    disputed: "Disputed",
};

const CONFLICT_MESSAGE =
    "The record changed after this report was loaded, so the report has been reloaded. Read it again before you sign.";

function Section({
    id,
    title,
    pageBreak = false,
    children,
}: {
    id: string;
    title: string;
    pageBreak?: boolean;
    children: ReactNode;
}) {
    return (
        <section aria-labelledby={id} className={cn("space-y-2", pageBreak && "print:break-before-page")}>
            <h2 id={id} className={SECTION_HEADING_CLASS}>
                {title}
            </h2>
            {children}
        </section>
    );
}

function Empty({ children }: { children: ReactNode }) {
    return <p className={MUTED_TEXT_CLASS}>{children}</p>;
}

function Table({ label: tableLabel, head, children }: { label: string; head: string[]; children: ReactNode }) {
    return (
        <div className="overflow-x-auto print:overflow-visible">
            <table className={TABLE_CLASS} aria-label={tableLabel}>
                <thead className="print:table-header-group">
                    <tr>
                        {head.map((cell) => (
                            <th key={cell} scope="col" className={TH_CLASS}>
                                {cell}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>{children}</tbody>
            </table>
        </div>
    );
}

const yesNo = (value: boolean) => (value ? "Yes" : "No");

export const PROOF_REASON_LABELS: Record<CaseProofReason, string> = {
    no_document_cited: "No document cited",
    no_page_cited: "No page given",
    cited_document_not_available: "Cited document not shared or withdrawn",
    page_beyond_document: "Page past the end of the document",
    disputed: "Disputed by another side",
};

export const SAFETY_CATEGORY_LABELS: Record<CaseSafetyCategory, string> = {
    threat_or_harassment: "May read as a threat",
    no_contact_order: "Mentions a no-contact or protective order",
    self_incrimination: "May describe the writer's own conduct",
    unsupported_accusation: "Accusation with no page cited",
    accusation_wording: "Accusing words",
    legal_conclusion: "Legal conclusion",
    overclaim_from_absence: "Says more than a missing record shows",
    money_and_child_contact: "Links money with contact with a child",
    confidential_detail: "May hold confidential details",
};

function citationText(c: CaseCitation): string {
    const title = c.title ?? "A document this report cannot show";
    return c.page === null ? title : `${title}, p. ${c.page}`;
}

function ProofTable({
    label: tableLabel,
    lines,
    sideLabel,
    supported,
}: {
    label: string;
    lines: CaseProofLine[];
    sideLabel: (id: string) => string;
    supported: boolean;
}) {
    return (
        <Table label={tableLabel} head={["Date", "Statement", "Side", supported ? "Pages" : "Why not yet", "Safety"]}>
            {lines.map((line) => (
                <tr key={line.entry_id}>
                    <td className={cn(TD_CLASS, "whitespace-nowrap")}>{line.on ?? "No date"}</td>
                    <td className={TD_CLASS}>{line.text}</td>
                    <td className={TD_CLASS}>{sideLabel(line.side_id)}</td>
                    <td className={TD_CLASS}>
                        {supported
                            ? line.citations.filter((c) => c.usable).map(citationText).join("; ")
                            : line.reasons
                                  .map((r) =>
                                      r === "disputed" && line.disputed_by.length > 0
                                          ? `Disputed by ${line.disputed_by.map(sideLabel).join(", ")}`
                                          : PROOF_REASON_LABELS[r],
                                  )
                                  .join("; ")}
                    </td>
                    <td className={TD_CLASS}>
                        {line.safety.length === 0 ? (
                            "None"
                        ) : (
                            <ul className="space-y-1">
                                {line.safety.map((flag) => (
                                    <li key={flag.category} title={flag.note}>
                                        {SAFETY_CATEGORY_LABELS[flag.category]}
                                        {flag.severity === "medium" ? "" : ` (${flag.severity})`}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </td>
                </tr>
            ))}
        </Table>
    );
}

/** The report body: everything but the sign-off block and the controls. */
export function ReportBody({ report }: { report: CaseReportData }) {
    const flags = [...report.flags].sort((a, b) =>
        (a.state === "open") === (b.state === "open") ? 0 : a.state === "open" ? -1 : 1,
    );
    const { visitation, permanency, barriers, assistance, communications } = report.tracks;
    const totals = Object.entries(visitation.totals);
    const sideLabels = new Map(report.sides.map((side) => [side.id, side.label]));
    const sideLabel = (id: string) => sideLabels.get(id) ?? "Another side";
    return (
        <>
            <Section id="report-sides" title="Sides">
                <ul className="space-y-0.5">
                    {report.sides.map((side) => (
                        <li key={side.id} className={BODY_TEXT_CLASS}>
                            {side.label} ({SIDE_KIND_LABELS[side.kind]})
                        </li>
                    ))}
                </ul>
            </Section>

            <Section id="report-orders" title="Orders">
                {report.orders.length === 0 ? (
                    <Empty>No shared orders are on record.</Empty>
                ) : (
                    <Table label="Orders" head={["Order", "Kind", "Versions", "Operative version"]}>
                        {report.orders.map((order) => (
                            <tr key={order.id}>
                                <td className={TD_CLASS}>{order.title}</td>
                                <td className={TD_CLASS}>{label(order.order_kind)}</td>
                                <td className={TD_CLASS}>{order.versions}</td>
                                <td className={TD_CLASS}>{order.operative_version_id ? "Named" : "None named"}</td>
                            </tr>
                        ))}
                    </Table>
                )}
            </Section>

            <Section id="report-requirements" title="Requirements" pageBreak>
                {report.requirements.length === 0 ? (
                    <Empty>No shared requirements are on record.</Empty>
                ) : (
                    <Table
                        label="Requirements"
                        head={["Action", "Who", "Basis", ...REPORT_STAGES.map(label), "Reached", "Gaps"]}
                    >
                        {report.requirements.map((r) => (
                            <tr key={r.id} className="break-inside-avoid">
                                <td className={TD_CLASS}>
                                    {r.action}
                                    {r.status !== "live" ? (
                                        <span className="block text-gray-500">{label(r.status)}</span>
                                    ) : null}
                                </td>
                                <td className={TD_CLASS}>{SIDE_KIND_LABELS[r.obligor_kind] ?? label(r.obligor_kind)}</td>
                                <td className={TD_CLASS}>{label(r.basis)}</td>
                                {REPORT_STAGES.map((stage) => (
                                    <td key={stage} className={TD_CLASS}>
                                        {r.stages[stage] ? STAGE_STATE_LABELS[r.stages[stage]] : ""}
                                    </td>
                                ))}
                                <td className={TD_CLASS}>{r.reached ? label(r.reached) : "Nothing yet"}</td>
                                <td className={TD_CLASS}>{r.gaps.length > 0 ? r.gaps.map(label).join(", ") : "None"}</td>
                            </tr>
                        ))}
                    </Table>
                )}
            </Section>

            <Section id="report-documents" title="Documents">
                {report.documents.length === 0 ? (
                    <Empty>The pack lists no documents for this case.</Empty>
                ) : (
                    <Table label="Documents" head={["Document", "Level", "On file", "Type confirmed"]}>
                        {report.documents.map((d) => (
                            <tr key={`${d.document_type_id}:${d.instance_key ?? ""}`}>
                                <td className={TD_CLASS}>{d.title}</td>
                                <td className={TD_CLASS}>{label(d.level)}</td>
                                <td className={TD_CLASS}>{yesNo(d.present)}</td>
                                <td className={TD_CLASS}>{yesNo(d.confirmed)}</td>
                            </tr>
                        ))}
                    </Table>
                )}
            </Section>

            <Section id="report-clocks" title="Clocks">
                {report.clocks.length === 0 ? (
                    <Empty>No clocks are running.</Empty>
                ) : (
                    <Table label="Clocks" head={["Clock", "Due", "Days left", "Satisfied"]}>
                        {report.clocks.map((c) => (
                            <tr key={`${c.clock_id}:${c.instance_key ?? ""}`}>
                                <td className={TD_CLASS}>{c.title}</td>
                                <td className={TD_CLASS}>{c.due_on}</td>
                                <td className={TD_CLASS}>{c.days_remaining}</td>
                                <td className={TD_CLASS}>{yesNo(c.satisfied)}</td>
                            </tr>
                        ))}
                    </Table>
                )}
            </Section>

            <Section id="report-flags" title="Flags" pageBreak>
                {flags.length === 0 ? (
                    <Empty>No flags.</Empty>
                ) : (
                    <Table label="Flags" head={["Flag", "Type", "Severity", "Owner", "State", "How it clears"]}>
                        {flags.map((f) => (
                            <tr key={f.key} className="break-inside-avoid">
                                <td className={TD_CLASS}>{f.title}</td>
                                <td className={TD_CLASS}>{FLAG_TYPE_LABELS[f.type] ?? label(f.type)}</td>
                                <td className={TD_CLASS}>{label(f.severity)}</td>
                                <td className={TD_CLASS}>{label(f.owner)}</td>
                                <td className={TD_CLASS}>
                                    {label(f.state)}
                                    {f.resolution_reason ? (
                                        <span className="block text-gray-500">{f.resolution_reason}</span>
                                    ) : null}
                                </td>
                                <td className={TD_CLASS}>{f.clearedBy}</td>
                            </tr>
                        ))}
                    </Table>
                )}
            </Section>

            <Section id="report-tracks" title="Tracks" pageBreak>
                <div className="space-y-1">
                    <h3 className="text-sm font-medium text-gray-900">Visits</h3>
                    <p className={BODY_TEXT_CLASS}>Status: {label(visitation.status)}.</p>
                    {totals.length > 0 ? (
                        <p className={BODY_TEXT_CLASS}>
                            {totals.map(([key, value]) => `${label(key)}: ${value}`).join(". ")}.
                        </p>
                    ) : null}
                    {visitation.suspensions.length === 0 ? (
                        <p className={MUTED_TEXT_CLASS}>No suspensions.</p>
                    ) : (
                        <Table label="Suspensions" head={["Started", "Ended", "Days", "Authority", "Order named"]}>
                            {visitation.suspensions.map((s) => (
                                <tr key={s.id}>
                                    <td className={TD_CLASS}>{s.started_on}</td>
                                    <td className={TD_CLASS}>{s.ended_on ?? "Still in force"}</td>
                                    <td className={TD_CLASS}>{s.days}</td>
                                    <td className={TD_CLASS}>{label(s.authority)}</td>
                                    <td className={TD_CLASS}>{yesNo(Boolean(s.order_id))}</td>
                                </tr>
                            ))}
                        </Table>
                    )}
                </div>

                <div className="space-y-1 break-inside-avoid">
                    <h3 className="text-sm font-medium text-gray-900">Permanency</h3>
                    <p className={BODY_TEXT_CLASS}>
                        Current goal: {permanency.current_goal ? label(permanency.current_goal) : "None recorded"}.
                        {permanency.concurrent_goal ? ` Concurrent goal: ${label(permanency.concurrent_goal)}.` : ""}{" "}
                        Goals recorded: {permanency.goals_recorded}.
                    </p>
                    {permanency.conflict ? <p className={BODY_TEXT_CLASS}>The sides disagree about the goal.</p> : null}
                    {permanency.goal_changed_without_order ? (
                        <p className={BODY_TEXT_CLASS}>The goal changed without a court order.</p>
                    ) : null}
                    <p className={BODY_TEXT_CLASS}>
                        Out of home:{" "}
                        {permanency.out_of_home === null ? "Not recorded" : yesNo(permanency.out_of_home)}.
                        {permanency.removed_on ? ` Removed on ${permanency.removed_on}.` : ""}
                        {permanency.months_in_care_last_22_months !== null
                            ? ` Months in care in the last 22 months: ${permanency.months_in_care_last_22_months}.`
                            : ""}
                        {permanency.fifteen_of_22_on ? ` 15 of 22 months on ${permanency.fifteen_of_22_on}.` : ""}
                    </p>
                </div>

                <div className="space-y-1">
                    <h3 className="text-sm font-medium text-gray-900">Barriers</h3>
                    {barriers.length === 0 ? (
                        <p className={MUTED_TEXT_CLASS}>No barriers recorded.</p>
                    ) : (
                        <Table label="Barriers" head={["Barrier", "Category", "Raised", "Status", "Substantiation", "Addressed"]}>
                            {barriers.map((b) => (
                                <tr key={b.id}>
                                    <td className={TD_CLASS}>{b.text}</td>
                                    <td className={TD_CLASS}>{label(b.category)}</td>
                                    <td className={TD_CLASS}>{b.raised_on}</td>
                                    <td className={TD_CLASS}>{label(b.status)}</td>
                                    <td className={TD_CLASS}>{label(b.substantiation)}</td>
                                    <td className={TD_CLASS}>{yesNo(b.addressed)}</td>
                                </tr>
                            ))}
                        </Table>
                    )}
                </div>

                <div className="space-y-1">
                    <h3 className="text-sm font-medium text-gray-900">Help</h3>
                    {assistance.length === 0 ? (
                        <p className={MUTED_TEXT_CLASS}>No help recorded.</p>
                    ) : (
                        <Table label="Help" head={["Help", "Category", "Offered", "Response", "Delivery", "Disputed"]}>
                            {assistance.map((a) => (
                                <tr key={a.id}>
                                    <td className={TD_CLASS}>{a.text}</td>
                                    <td className={TD_CLASS}>{label(a.category)}</td>
                                    <td className={TD_CLASS}>{a.offered_on}</td>
                                    <td className={TD_CLASS}>{a.response ? label(a.response) : "None"}</td>
                                    <td className={TD_CLASS}>{a.delivery ? label(a.delivery) : "None"}</td>
                                    <td className={TD_CLASS}>{yesNo(a.conflict)}</td>
                                </tr>
                            ))}
                        </Table>
                    )}
                </div>

                <div className="space-y-1">
                    <h3 className="text-sm font-medium text-gray-900">Messages</h3>
                    <p className={BODY_TEXT_CLASS}>
                        {communications.total} recorded. {communications.awaiting_reply} awaiting a reply.{" "}
                        {communications.replied} replied.
                    </p>
                </div>
            </Section>

            <Section id="report-timeline" title="Timeline" pageBreak>
                <p className={MUTED_TEXT_CLASS}>{report.timeline.limit}</p>
                {report.timeline.events.length === 0 ? (
                    <Empty>No dated shared statements, filings or orders are on record.</Empty>
                ) : (
                    <Table label="Timeline" head={["Date", "What", "Side", "Pages cited"]}>
                        {report.timeline.events.map((event) => (
                            <tr key={event.key}>
                                <td className={cn(TD_CLASS, "whitespace-nowrap")}>{event.on}</td>
                                <td className={TD_CLASS}>
                                    {event.source === "document" ? `Filed: ${event.title}` : event.title}
                                </td>
                                <td className={TD_CLASS}>{sideLabel(event.side_id)}</td>
                                <td className={TD_CLASS}>
                                    {event.citations.length === 0 ? "None" : event.citations.map(citationText).join("; ")}
                                </td>
                            </tr>
                        ))}
                    </Table>
                )}
                {report.timeline.undated.length > 0 ? (
                    <p className={MUTED_TEXT_CLASS}>
                        {report.timeline.undated.length === 1
                            ? "1 shared statement has no date and is not on the timeline."
                            : `${report.timeline.undated.length} shared statements have no date and are not on the timeline.`}
                    </p>
                ) : null}
            </Section>

            <Section id="report-supported" title="Supported by documents" pageBreak>
                <p className={MUTED_TEXT_CLASS}>{report.proof.limits.supported}</p>
                {report.proof.supported.length === 0 ? (
                    <Empty>No shared statement cites a page of a shared document yet.</Empty>
                ) : (
                    <ProofTable label="Supported by documents" lines={report.proof.supported} sideLabel={sideLabel} supported />
                )}
            </Section>

            <Section id="report-not-yet-proven" title="Not yet proven">
                <p className={MUTED_TEXT_CLASS}>{report.proof.limits.not_yet_proven}</p>
                {report.proof.not_yet_proven.length === 0 ? (
                    <Empty>Every shared statement cites a page of a shared document and none is disputed.</Empty>
                ) : (
                    <ProofTable label="Not yet proven" lines={report.proof.not_yet_proven} sideLabel={sideLabel} supported={false} />
                )}
            </Section>

            <Section id="report-scores" title="Scores" pageBreak>
                <ScoringView scoring={report.scoring} pack={report.pack} printable />
            </Section>

            <Section id="report-digest" title="Digest">
                <p className={BODY_TEXT_CLASS}>
                    {report.digest.algorithm.toUpperCase()}:{" "}
                    <code className="break-all font-mono text-xs" data-testid="report-digest">
                        {report.digest.value}
                    </code>
                </p>
                <p className={BODY_TEXT_CLASS}>
                    {report.signature
                        ? `Signed by the server with key ${report.signature.key_id}.`
                        : "Unsigned. The server holds no signing key."}
                </p>
            </Section>
        </>
    );
}

/** The printable report of a case as of a date, with sign-off. */
export function CaseReport({ caseId, initialAsOf }: { caseId: string; initialAsOf?: string }) {
    const [view, setView] = useState<CaseReportView | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [asOf, setAsOf] = useState<string | undefined>(initialAsOf || undefined);
    const [draftDate, setDraftDate] = useState(initialAsOf ?? "");
    const [statement, setStatement] = useState("");
    const [busy, setBusy] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            const next = await getCaseReport(caseId, asOf);
            setView(next);
            setDraftDate((current) => current || next.report.as_of);
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this report."));
        }
    }, [caseId, asOf]);

    useEffect(() => {
        void load();
    }, [load]);

    function applyDate(event: FormEvent) {
        event.preventDefault();
        setNotice(null);
        setAsOf(draftDate || undefined);
    }

    async function sign(event: FormEvent) {
        event.preventDefault();
        if (!view) return;
        setBusy("sign");
        setActionError(null);
        setNotice(null);
        const text = statement.trim();
        try {
            await signCaseReport(caseId, {
                as_of: view.report.as_of,
                report_digest: view.report.digest.value,
                ...(text ? { statement: text } : {}),
            });
            setStatement("");
            await load();
        } catch (error) {
            if (error instanceof MikeApiError && error.status === 409) {
                setNotice(CONFLICT_MESSAGE);
                await load();
            } else {
                setActionError(userFacingApiError(error, "Could not sign this report."));
            }
        } finally {
            setBusy(null);
        }
    }

    async function withdraw(entryId: string) {
        setBusy(`withdraw:${entryId}`);
        setActionError(null);
        try {
            await withdrawCaseEntry(caseId, entryId);
            await load();
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not withdraw that sign-off."));
        } finally {
            setBusy(null);
        }
    }

    async function exportAs(format: CaseExportFormat) {
        if (!view) return;
        setBusy(`export:${format}`);
        setActionError(null);
        try {
            const file = await exportCaseRecord(caseId, { asOf: view.report.as_of, format });
            downloadBlob(file.blob, file.filename || `case-record-${view.report.as_of}.${format}`);
        } catch (error) {
            setActionError(userFacingApiError(error, "Could not export this record."));
        } finally {
            setBusy(null);
        }
    }

    if (loadError) {
        return (
            <GlassCardUI>
                <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
                    <p className={cn("min-w-0 flex-1", MUTED_TEXT_CLASS)}>{loadError}</p>
                    <PillButtonUI tone="white" size="sm" onClick={() => void load()}>
                        Try again
                    </PillButtonUI>
                </div>
            </GlassCardUI>
        );
    }
    if (!view) {
        return (
            <div className="space-y-2" aria-busy="true">
                <span className="block h-6 w-64 max-w-full animate-pulse rounded bg-gray-200" />
                <span className="block h-4 w-80 max-w-full animate-pulse rounded bg-gray-200" />
            </div>
        );
    }

    const { report, signoffs, signed_side_ids: signedSideIds, reader } = view;
    const readerSigned = signedSideIds.includes(reader.side_id);

    return (
        <article className="space-y-8 print:space-y-6" aria-labelledby="report-title">
            <div className="flex flex-wrap items-end gap-2 print:hidden">
                <form className="flex flex-wrap items-end gap-2" onSubmit={applyDate}>
                    <label htmlFor="case-report-as-of" className="text-sm text-gray-700">
                        As of
                    </label>
                    <FormTextInput
                        id="case-report-as-of"
                        type="date"
                        value={draftDate}
                        onChange={(event) => setDraftDate(event.target.value)}
                        className="w-44"
                    />
                    <PillButtonUI tone="white" size="sm" type="submit">
                        Show
                    </PillButtonUI>
                </form>
                <div className="ml-auto flex flex-wrap gap-2">
                    <PillButtonUI tone="white" size="sm" onClick={() => window.print()}>
                        Print
                    </PillButtonUI>
                    <PillButtonUI
                        tone="white"
                        size="sm"
                        loading={busy === "export:json"}
                        onClick={() => void exportAs("json")}
                    >
                        Export JSON
                    </PillButtonUI>
                    <PillButtonUI
                        tone="white"
                        size="sm"
                        loading={busy === "export:csv"}
                        onClick={() => void exportAs("csv")}
                    >
                        Export CSV
                    </PillButtonUI>
                </div>
            </div>

            {notice ? (
                <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 print:hidden">
                    {notice}
                </p>
            ) : null}
            {actionError ? (
                <p role="alert" className="text-sm text-red-700 print:hidden">
                    {actionError}
                </p>
            ) : null}

            <header className="space-y-1">
                <h1 id="report-title" className="break-words text-xl font-medium text-gray-900">
                    {report.case.title}
                </h1>
                <p className={BODY_TEXT_CLASS}>
                    {report.case.case_number ? `Case number ${report.case.case_number}. ` : "No case number recorded. "}
                    Jurisdiction {report.case.jurisdiction}.{report.case.status === "closed" ? " Closed." : ""}
                </p>
                <p className={BODY_TEXT_CLASS}>As of {report.as_of}.</p>
                <p className={BODY_TEXT_CLASS}>
                    {report.pack
                        ? `Jurisdiction pack ${report.pack.id}@${report.pack.version} (${report.pack.status}).`
                        : "No jurisdiction pack covers this case."}
                </p>
                <p className={MUTED_TEXT_CLASS}>
                    This report is built only from shared statements. Every side that opens it for the same date
                    sees the same report and the same digest.
                </p>
            </header>

            <ReportBody report={report} />

            <Section id="report-signoff" title="Sign-off">
                <ul className="space-y-0.5" aria-label="Sides and this report">
                    {report.sides.map((side) => (
                        <li key={side.id} className={BODY_TEXT_CLASS}>
                            {side.label}: {signedSideIds.includes(side.id) ? "signed this report" : "has not signed this report"}
                        </li>
                    ))}
                </ul>

                {signoffs.length === 0 ? (
                    <Empty>Nobody has signed a report for this case yet.</Empty>
                ) : (
                    <ul className="space-y-2" aria-label="Sign-offs">
                        {signoffs.map((s) => (
                            <li key={s.entry_id} className="break-inside-avoid">
                                <GlassCardUI>
                                    <div className="flex flex-wrap items-start gap-2 px-4 py-3">
                                        <div className="min-w-0 flex-1 space-y-0.5">
                                            <p className="text-sm font-medium text-gray-900">
                                                {s.side_label} signed on {s.signed_at.slice(0, 10)}
                                            </p>
                                            <p className={MUTED_TEXT_CLASS}>
                                                {s.matches
                                                    ? "This report."
                                                    : `Signed an earlier version (as of ${s.as_of}).`}
                                            </p>
                                            {s.statement ? <p className={BODY_TEXT_CLASS}>{s.statement}</p> : null}
                                        </div>
                                        {s.side_id === reader.side_id ? (
                                            <PillButtonUI
                                                tone="white"
                                                size="xs"
                                                className="print:hidden"
                                                loading={busy === `withdraw:${s.entry_id}`}
                                                aria-label={`Withdraw the sign-off of ${s.signed_at.slice(0, 10)}`}
                                                onClick={() => void withdraw(s.entry_id)}
                                            >
                                                Withdraw
                                            </PillButtonUI>
                                        ) : null}
                                    </div>
                                </GlassCardUI>
                            </li>
                        ))}
                    </ul>
                )}

                {reader.can_sign && !readerSigned ? (
                    <form className="space-y-2 print:hidden" onSubmit={sign}>
                        <label htmlFor="case-report-statement" className="block text-sm text-gray-700">
                            Statement (optional)
                        </label>
                        <textarea
                            id="case-report-statement"
                            className={TEXTAREA_CLASS}
                            value={statement}
                            onChange={(event) => setStatement(event.target.value)}
                        />
                        <p className={MUTED_TEXT_CLASS}>
                            Signing records your side&apos;s sign-off on this report, as of {report.as_of}, by its digest.
                        </p>
                        <PillButtonUI type="submit" tone="black" size="sm" loading={busy === "sign"}>
                            Sign this report
                        </PillButtonUI>
                    </form>
                ) : readerSigned ? (
                    <p className={cn(MUTED_TEXT_CLASS, "print:hidden")}>Your side has signed this report.</p>
                ) : null}
            </Section>
        </article>
    );
}
