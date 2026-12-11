"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import { FieldLabel, FORM_CONTROL_GLASS_CLASS, FormTextInput } from "@/app/components/ui/form-field";
import {
    CASE_REQUIREMENT_CONTROLS,
    addCaseStageClaim,
    getCaseBoard,
    recordCaseOrder,
    recordCaseRequirement,
    respondToCaseEntry,
    type CaseBoard,
    type CaseClaimStage,
    type CaseClaimValue,
    type CaseMembership,
    type CaseOrderKind,
    type CaseRecordStatement,
    type CaseRequirement,
    type CaseRequirementBasis,
    type CaseRequirementCategory,
    type CaseSideKind,
    type CaseStage,
    type CaseStageState,
    type CaseStanding,
    type CaseVisibility,
    type CaseRequirementControl,
} from "@/app/lib/mikeApi";
import {
    notePrefillSaved,
    prefillChoice,
    prefillDate,
    prefillText,
    useCasePrefill,
    type CasePrefill,
} from "@/app/lib/caseAssistant/prefill";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const TEXTAREA_CLASS = cn(FORM_CONTROL_GLASS_CLASS, "min-h-24 w-full resize-y py-2");

export const CONTROL_LABELS: Record<CaseRequirementControl, string> = {
    obligor: "The side that must do it",
    other_side: "Another side",
    shared: "More than one side",
    third_party: "Someone outside the case",
    unknown: "Not known",
};

export const STAGE_LABELS: Record<CaseStage, string> = {
    required: "Required",
    communicated: "Communicated",
    enabled: "Enabled",
    attempted: "Attempted",
    completed: "Completed",
    verified: "Verified",
};
const STAGES = Object.keys(STAGE_LABELS) as CaseStage[];
const CLAIM_STAGES = STAGES.filter((stage) => stage !== "required") as CaseClaimStage[];

export const STATE_LABELS: Record<CaseStageState, string> = {
    open: "Open",
    claimed: "Claimed",
    confirmed: "Confirmed",
    verified: "Verified",
    partly_met: "Partly met",
    not_met: "Not met",
    not_applicable: "Not applicable",
    disputed: "Disputed",
};

export const STANDING_LABELS: Record<CaseStanding, string> = {
    draft: "Private draft",
    proposed: "Proposed",
    agreed: "Agreed by all sides",
    entered: "Entered by the court",
    contested: "Contested",
    withdrawn: "Withdrawn",
    superseded: "Replaced",
};

const CLAIM_LABELS: Record<CaseClaimValue, string> = {
    met: "Met",
    partly_met: "Partly met",
    not_met: "Not met",
    not_applicable: "Does not apply",
};

const ORDER_KIND_LABELS: Record<CaseOrderKind, string> = {
    temporary_custody: "Temporary custody",
    dispositional: "Dispositional",
    permanency: "Permanency",
    revision: "Revision",
    change_of_placement: "Change of placement",
    visitation: "Visitation",
    other: "Other",
};

const CATEGORY_LABELS: Record<CaseRequirementCategory, string> = {
    condition_for_return: "Condition for return",
    service: "Service",
    visitation: "Visitation",
    testing: "Testing",
    assessment: "Assessment",
    communication: "Communication",
    court_action: "Court action",
    other: "Other",
};

const BASIS_LABELS: Record<Exclude<CaseRequirementBasis, "order">, string> = {
    case_plan: "Case plan",
    statute: "Statute",
    agreement: "Agreement",
    other: "Other",
};

const KIND_LABELS: Record<CaseSideKind, string> = {
    parent: "Parent",
    agency: "Agency",
    child: "Child",
    court: "Court",
};

const STATUS_LABELS: Record<CaseRequirement["status"], string> = {
    live: "In force",
    pending_order: "Order not yet in force",
    removed_by_order: "Removed by a later order",
    withdrawn: "Withdrawn",
};

const VISIBILITY_OPTIONS: { value: CaseVisibility; label: string }[] = [
    { value: "side", label: "My side only" },
    { value: "shared", label: "All sides" },
];

/**
 * Split pasted order text into numbered clauses. A line that starts with a
 * key ("1.", "C-3:", "(b)") begins a clause; other lines continue the one
 * before. Lines with no key at all are numbered in order.
 */
/** The actions whose forms here the case assistant can fill in. */
const PREFILL_ACTIONS = ["record_order", "record_requirement", "add_stage_claim"] as const;
const VISIBILITIES = ["side", "shared"] as const satisfies readonly CaseVisibility[];
const ORDER_KINDS = [
    "temporary_custody",
    "dispositional",
    "permanency",
    "revision",
    "change_of_placement",
    "visitation",
    "other",
] as const satisfies readonly CaseOrderKind[];
const REQUIREMENT_BASES = ["case_plan", "statute", "agreement", "other"] as const satisfies readonly CaseRequirementBasis[];
const REQUIREMENT_CATEGORIES = [
    "condition_for_return",
    "service",
    "visitation",
    "testing",
    "assessment",
    "communication",
    "court_action",
    "other",
] as const satisfies readonly CaseRequirementCategory[];
const SIDE_KINDS = ["parent", "agency", "child", "court"] as const satisfies readonly CaseSideKind[];
const CLAIM_VALUES = ["met", "partly_met", "not_met", "not_applicable"] as const satisfies readonly CaseClaimValue[];

export function parseClauses(text: string): Array<{ clause_key: string; text: string }> {
    const clauses: Array<{ clause_key: string; text: string }> = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const keyed = line.match(/^\(?([A-Za-z0-9][A-Za-z0-9.-]{0,15}?)[.):]\s+(.+)$/);
        if (keyed) {
            clauses.push({ clause_key: keyed[1], text: keyed[2] });
        } else if (clauses.length > 0 && /^[a-z]/.test(line)) {
            clauses[clauses.length - 1].text += ` ${line}`;
        } else {
            clauses.push({ clause_key: String(clauses.length + 1), text: line });
        }
    }
    const seen = new Set<string>();
    return clauses.map((clause, index) => {
        const key = seen.has(clause.clause_key) ? `${clause.clause_key}-${index + 1}` : clause.clause_key;
        seen.add(key);
        return { ...clause, clause_key: key };
    });
}

/**
 * Orders on a case, the requirements drawn from them, and how far each
 * requirement has got through six stages, as every side has claimed,
 * confirmed or disputed it. Nothing here decides a state: the server
 * derives it from the record, and this view shows it.
 */
export function CaseRequirements({ caseId, seat }: { caseId: string; seat: CaseMembership }) {
    const [board, setBoard] = useState<CaseBoard | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [panel, setPanel] = useState<"order" | "requirement" | null>(null);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    // Values the case assistant filled in; the person checks and saves them.
    const [prefill, setPrefill] = useState<CasePrefill | null>(null);
    const canWrite = seat.status === "active";

    useCasePrefill(caseId, PREFILL_ACTIONS, (next) => {
        if (!canWrite) return;
        setPrefill(next);
        if (next.actionId === "record_order") setPanel("order");
        else if (next.actionId === "record_requirement") setPanel("requirement");
        else setSelectedId(prefillText(next.params, "requirement_id") || null);
    });
    const prefillFor = (actionId: string) => (prefill?.actionId === actionId ? prefill : null);
    const savedPrefill = (actionId: string) => {
        const done = prefillFor(actionId);
        if (done) void notePrefillSaved(done);
        setPrefill(null);
    };

    const load = useCallback(async () => {
        try {
            const next = await getCaseBoard(caseId);
            setBoard(next);
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this case's court orders and to-dos."));
        }
    }, [caseId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the board for this case; state is set only after the request settles
        void load();
    }, [load]);

    const sideLabel = useCallback(
        (sideId: string) => board?.sides.find((side) => side.id === sideId)?.label ?? "Another side",
        [board],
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

    const selected = board?.requirements.find((requirement) => requirement.id === selectedId) ?? null;

    return (
        <section aria-labelledby="case-requirements-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-requirements-heading" className={cn("min-w-0 flex-1", SECTION_HEADING_CLASS)}>
                    Court orders and to-dos
                </h2>
                {canWrite ? (
                    <>
                        <PillButtonUI tone="white" size="sm" onClick={() => setPanel(panel === "order" ? null : "order")}>
                            Record an order
                        </PillButtonUI>
                        <PillButtonUI
                            tone="white"
                            size="sm"
                            onClick={() => setPanel(panel === "requirement" ? null : "requirement")}
                        >
                            Add a requirement
                        </PillButtonUI>
                    </>
                ) : null}
            </div>

            {actionError ? (
                <p role="alert" className="text-sm text-red-700">
                    {actionError}
                </p>
            ) : null}

            {panel === "order" ? (
                <OrderForm
                    key={prefillFor("record_order")?.seq ?? 0}
                    initial={prefillFor("record_order")?.params}
                    onCancel={() => {
                        setPanel(null);
                        setPrefill(null);
                    }}
                    onSubmit={async (input) => {
                        const done = await act(() => recordCaseOrder(caseId, input), "Could not record the order.");
                        if (done) {
                            setPanel(null);
                            savedPrefill("record_order");
                        }
                    }}
                />
            ) : null}
            {panel === "requirement" && board ? (
                <RequirementForm
                    key={prefillFor("record_requirement")?.seq ?? 0}
                    board={board}
                    initial={prefillFor("record_requirement")?.params}
                    onCancel={() => {
                        setPanel(null);
                        setPrefill(null);
                    }}
                    onSubmit={async (input) => {
                        const done = await act(
                            () => recordCaseRequirement(caseId, input),
                            "Could not record the requirement.",
                        );
                        if (done) {
                            setPanel(null);
                            savedPrefill("record_requirement");
                        }
                    }}
                />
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
            ) : board === null ? (
                <div className="space-y-2" aria-busy="true">
                    {[1, 2].map((placeholder) => (
                        <GlassCardUI key={placeholder}>
                            <div className="space-y-1.5 px-4 py-3">
                                <span className="block h-4 w-56 max-w-full animate-pulse rounded bg-gray-200" />
                                <span className="block h-3 w-72 max-w-full animate-pulse rounded bg-gray-200" />
                            </div>
                        </GlassCardUI>
                    ))}
                </div>
            ) : (
                <>
                    <OrdersList
                        board={board}
                        seat={seat}
                        sideLabel={sideLabel}
                        onRespond={(entryId, response, text) =>
                            act(
                                () => respondToCaseEntry(caseId, entryId, { response, text }),
                                "Could not record your response.",
                            )
                        }
                    />
                    <RequirementsTable
                        board={board}
                        selectedId={selectedId}
                        onSelect={(id) => setSelectedId(id === selectedId ? null : id)}
                    />
                    {selected ? (
                        <RequirementDetail
                            requirement={selected}
                            seat={seat}
                            canWrite={canWrite}
                            sideLabel={sideLabel}
                            onRespond={(entryId, response, text) =>
                                act(
                                    () => respondToCaseEntry(caseId, entryId, { response, text }),
                                    "Could not record your response.",
                                )
                            }
                            claimPrefill={
                                prefillText(prefillFor("add_stage_claim")?.params ?? {}, "requirement_id") === selected.id
                                    ? prefillFor("add_stage_claim")
                                    : null
                            }
                            onClaim={async (input) => {
                                const done = await act(
                                    () => addCaseStageClaim(caseId, selected.id, input),
                                    "Could not record the claim.",
                                );
                                if (done) savedPrefill("add_stage_claim");
                                return done;
                            }}
                        />
                    ) : null}
                </>
            )}
        </section>
    );
}

function standingText(statement: CaseRecordStatement, sideLabel: (id: string) => string): string {
    const parts = [`Recorded by ${sideLabel(statement.side_id)}`, STANDING_LABELS[statement.standing]];
    const disputes = Object.entries(statement.stances)
        .filter(([, stance]) => stance === "dispute")
        .map(([sideId]) => sideLabel(sideId));
    if (disputes.length) parts.push(`disputed by ${disputes.join(", ")}`);
    return parts.join(" · ");
}

/** Confirm or dispute a statement another side made. A dispute needs a reason. */
function RespondControls({
    statement,
    seat,
    onRespond,
}: {
    statement: CaseRecordStatement;
    seat: CaseMembership;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
}) {
    const [disputing, setDisputing] = useState(false);
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    if (
        seat.status !== "active" ||
        statement.visibility !== "shared" ||
        statement.side_id === seat.side_id ||
        statement.withdrawn_at ||
        statement.standing === "superseded"
    ) {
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
                    <span className={MUTED_TEXT_CLASS}>
                        Your side {mine === "confirm" ? "confirmed" : "disputed"} this.
                    </span>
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
                    <FieldLabel htmlFor={`dispute-${statement.entry_id}`}>Why your side disputes this</FieldLabel>
                    <textarea
                        id={`dispute-${statement.entry_id}`}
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

function OrdersList({
    board,
    seat,
    sideLabel,
    onRespond,
}: {
    board: CaseBoard;
    seat: CaseMembership;
    sideLabel: (id: string) => string;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
}) {
    if (board.orders.length === 0) {
        return <p className={MUTED_TEXT_CLASS}>No orders recorded yet.</p>;
    }
    return (
        <ul className="space-y-2" aria-label="Orders">
            {board.orders.map((order) => {
                const operative = order.versions.find((version) => version.id === order.operative_version_id);
                return (
                    <li key={order.id}>
                        <GlassCardUI>
                            <div className="space-y-3 px-4 py-3">
                                <div className="space-y-0.5">
                                    <p className="break-words text-sm font-medium text-gray-900">{order.title}</p>
                                    <p className={MUTED_TEXT_CLASS}>
                                        {ORDER_KIND_LABELS[order.order_kind]} order ·{" "}
                                        {operative ? `Version ${operative.version_no} in force` : "No version in force yet"}
                                    </p>
                                </div>
                                {order.versions.map((version) => (
                                    <div key={version.id} className="space-y-2 border-t border-gray-100 pt-2">
                                        <p className="text-sm text-gray-700">
                                            Version {version.version_no}
                                            {version.signed_on ? ` · signed ${version.signed_on}` : ""}
                                        </p>
                                        <p className={cn("break-words", MUTED_TEXT_CLASS)}>
                                            {standingText(version, sideLabel)}
                                        </p>
                                        <ol className="space-y-1">
                                            {version.clauses.map((clause) => (
                                                <li key={clause.id} className="break-words text-sm text-gray-800">
                                                    <span className="font-medium">{clause.clause_key}</span>{" "}
                                                    <span className={cn(clause.change === "removed" && "line-through")}>
                                                        {clause.text}
                                                    </span>
                                                    {version.version_no > 1 && clause.change !== "unchanged" ? (
                                                        <span className="text-gray-500"> ({clause.change})</span>
                                                    ) : null}
                                                </li>
                                            ))}
                                        </ol>
                                        <RespondControls statement={version} seat={seat} onRespond={onRespond} />
                                    </div>
                                ))}
                            </div>
                        </GlassCardUI>
                    </li>
                );
            })}
        </ul>
    );
}

function RequirementsTable({
    board,
    selectedId,
    onSelect,
}: {
    board: CaseBoard;
    selectedId: string | null;
    onSelect: (id: string) => void;
}) {
    if (board.requirements.length === 0) {
        return <p className={MUTED_TEXT_CLASS}>No requirements recorded yet.</p>;
    }
    return (
        <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm">
                <caption className="sr-only">Requirements and the state of each stage</caption>
                <thead>
                    <tr className="text-gray-500">
                        <th scope="col" className="py-2 pr-3 font-medium">Requirement</th>
                        {STAGES.map((stage) => (
                            <th key={stage} scope="col" className="px-2 py-2 font-medium">
                                {STAGE_LABELS[stage]}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {board.requirements.map((requirement) => (
                        <tr key={requirement.id} className={cn("border-t border-gray-100", requirement.id === selectedId && "bg-gray-50")}>
                            <th scope="row" className="py-2 pr-3 align-top font-normal">
                                <button
                                    type="button"
                                    aria-expanded={requirement.id === selectedId}
                                    className="w-full rounded text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900"
                                    onClick={() => onSelect(requirement.id)}
                                >
                                    <span className="block break-words text-gray-900">{requirement.terms.body.action}</span>
                                    <span className="block text-gray-500">
                                        {KIND_LABELS[requirement.terms.body.obligor_kind] ?? "Someone"} ·{" "}
                                        {STATUS_LABELS[requirement.status]}
                                        {requirement.clause_changed ? " · clause changed" : ""}
                                        {requirement.gaps.length ? " · gaps" : ""}
                                    </span>
                                </button>
                            </th>
                            {STAGES.map((stage) => {
                                const cell = requirement.stages.find((c) => c.stage === stage);
                                const state = cell?.state ?? "open";
                                return (
                                    <td
                                        key={stage}
                                        className={cn(
                                            "px-2 py-2 align-top",
                                            state === "disputed" && "text-red-700",
                                            (state === "confirmed" || state === "verified") && "text-gray-900",
                                            state === "open" && "text-gray-400",
                                        )}
                                    >
                                        {STATE_LABELS[state]}
                                        {cell?.draft_entry_ids.length ? (
                                            <span className="block text-xs text-gray-500">your draft</span>
                                        ) : null}
                                    </td>
                                );
                            })}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function RequirementDetail({
    requirement,
    seat,
    canWrite,
    sideLabel,
    onRespond,
    onClaim,
    claimPrefill = null,
}: {
    claimPrefill?: CasePrefill | null;
    requirement: CaseRequirement;
    seat: CaseMembership;
    canWrite: boolean;
    sideLabel: (id: string) => string;
    onRespond: (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
    onClaim: (input: {
        visibility: CaseVisibility;
        stage: CaseClaimStage;
        claim: CaseClaimValue;
        as_of?: string | null;
        detail?: string | null;
    }) => Promise<boolean>;
}) {
    const terms = requirement.terms.body;
    const rows: Array<[string, string]> = [
        ["Who must do it", KIND_LABELS[terms.obligor_kind] ?? "Not named"],
        ["Measured by", terms.standard ?? "Not stated"],
        ["Checked by", terms.verifier_side_kind ? KIND_LABELS[terms.verifier_side_kind] : "Not named"],
        [
            "Due",
            terms.due?.kind === "date"
                ? terms.due.on
                : terms.due?.kind === "relative"
                  ? `${terms.due.days} days after ${terms.due.after}`
                  : terms.due?.kind === "ongoing"
                    ? "Ongoing"
                    : "Not stated",
        ],
        ["Category", CATEGORY_LABELS[requirement.category]],
        ["Status", STATUS_LABELS[requirement.status]],
        ["Comes from", terms.authority_ref ?? (requirement.clause_id ? "An order clause" : "Not stated")],
        ["Depends on", terms.control ? CONTROL_LABELS[terms.control] : "Not stated"],
        ["Carried out by", terms.implementation_owner ?? "Not stated"],
        ["Paid for by", terms.funding ?? "Not stated"],
        ["Proof it was done", terms.completion_proof ?? "Not stated"],
    ];
    return (
        <GlassCardUI>
            <div className="space-y-4 px-4 py-3" aria-label="Requirement details">
                <div className="space-y-1">
                    <p className="break-words text-sm font-medium text-gray-900">{terms.action}</p>
                    <p className={cn("break-words", MUTED_TEXT_CLASS)}>{standingText(requirement.terms, sideLabel)}</p>
                    <RespondControls statement={requirement.terms} seat={seat} onRespond={onRespond} />
                </div>
                <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 @min-[32rem]:grid-cols-2">
                    {rows.map(([label, value]) => (
                        <div key={label}>
                            <dt className="text-xs text-gray-500">{label}</dt>
                            <dd className="break-words text-sm text-gray-900">{value}</dd>
                        </div>
                    ))}
                </dl>
                {requirement.detail_gaps?.length ? (
                    <div className="space-y-1" aria-label="Details not yet on the record">
                        <h3 className={SECTION_HEADING_CLASS}>Not yet on the record</h3>
                        <ul className="list-disc space-y-0.5 pl-5 text-sm text-gray-700">
                            {requirement.detail_gaps.map((gap) => (
                                <li key={gap.code}>{gap.message}</li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                {requirement.gaps.length ? (
                    <p className="text-sm text-gray-700">
                        Later stages are settled while these are not: {requirement.gaps.map((stage) => STAGE_LABELS[stage]).join(", ")}.
                    </p>
                ) : null}
                <div className="space-y-2">
                    <h3 className={SECTION_HEADING_CLASS}>Claims</h3>
                    {requirement.claims.length === 0 ? (
                        <p className={MUTED_TEXT_CLASS}>No side has claimed a stage yet.</p>
                    ) : (
                        <ul className="space-y-2">
                            {requirement.claims.map((claim) => (
                                <li key={claim.id} className="space-y-1 border-t border-gray-100 pt-2">
                                    <p className="text-sm text-gray-900">
                                        {STAGE_LABELS[claim.stage]}: {CLAIM_LABELS[claim.claim]}
                                        {claim.occurrence ? ` (${claim.occurrence})` : ""}
                                        {claim.as_of ? ` · as of ${claim.as_of}` : ""}
                                    </p>
                                    {claim.detail ? (
                                        <p className="whitespace-pre-wrap break-words text-sm text-gray-700">{claim.detail}</p>
                                    ) : null}
                                    <p className={cn("break-words", MUTED_TEXT_CLASS)}>
                                        {claim.visibility === "side" ? "Your side's private draft · " : ""}
                                        {claim.withdrawn_at ? "Withdrawn · " : ""}
                                        {claim.standing === "superseded" ? "Corrected later · " : ""}
                                        Claimed by {sideLabel(claim.side_id)}
                                    </p>
                                    {claim.responses
                                        .filter((response) => response.body.text)
                                        .map((response) => (
                                            <p key={response.id} className="break-words text-sm text-gray-600">
                                                {sideLabel(response.side_id)} {response.response === "dispute" ? "disputes" : response.response === "confirm" ? "confirms" : "comments"}:{" "}
                                                {response.body.text}
                                            </p>
                                        ))}
                                    <RespondControls statement={claim} seat={seat} onRespond={onRespond} />
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {canWrite && requirement.status !== "withdrawn" ? <ClaimForm key={claimPrefill?.seq ?? 0} initial={claimPrefill?.params} onSubmit={onClaim} /> : null}
            </div>
        </GlassCardUI>
    );
}

function ClaimForm({
    onSubmit,
    initial = {},
}: {
    initial?: Record<string, unknown>;
    onSubmit: (input: {
        visibility: CaseVisibility;
        stage: CaseClaimStage;
        claim: CaseClaimValue;
        as_of?: string | null;
        detail?: string | null;
    }) => Promise<boolean>;
}) {
    const [stage, setStage] = useState<CaseClaimStage>(() => prefillChoice(initial, "stage", CLAIM_STAGES, "communicated"));
    const [claim, setClaim] = useState<CaseClaimValue>(() => prefillChoice(initial, "claim", CLAIM_VALUES, "met"));
    const [asOf, setAsOf] = useState(() => prefillDate(initial, "as_of"));
    const [detail, setDetail] = useState(() => prefillText(initial, "detail"));
    const [visibility, setVisibility] = useState<CaseVisibility>(() => prefillChoice(initial, "visibility", VISIBILITIES, "side"));
    const [busy, setBusy] = useState(false);
    const needsDetail = claim === "not_applicable";
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        const done = await onSubmit({
            visibility,
            stage,
            claim,
            as_of: asOf || null,
            detail: detail.trim() || null,
        });
        setBusy(false);
        if (done) {
            setDetail("");
            setAsOf("");
        }
    };
    return (
        <form onSubmit={(event) => void submit(event)} className="space-y-3 border-t border-gray-100 pt-3" aria-labelledby="claim-heading">
            <h3 id="claim-heading" className={SECTION_HEADING_CLASS}>
                Claim a stage for your side
            </h3>
            <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-3">
                <div>
                    <FieldLabel as="p" id="claim-stage-label">Stage</FieldLabel>
                    <ModalSelect
                        id="claim-stage"
                        aria-label="Stage"
                        value={stage}
                        options={CLAIM_STAGES.map((value) => ({ value, label: STAGE_LABELS[value] }))}
                        onChange={(value) => setStage(value as CaseClaimStage)}
                    />
                </div>
                <div>
                    <FieldLabel as="p" id="claim-value-label">Your side says</FieldLabel>
                    <ModalSelect
                        id="claim-value"
                        aria-label="Your side says"
                        value={claim}
                        options={(Object.keys(CLAIM_LABELS) as CaseClaimValue[]).map((value) => ({
                            value,
                            label: CLAIM_LABELS[value],
                        }))}
                        onChange={(value) => setClaim(value as CaseClaimValue)}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="claim-as-of">As of</FieldLabel>
                    <FormTextInput id="claim-as-of" type="date" value={asOf} onChange={(event) => setAsOf(event.target.value)} />
                </div>
            </div>
            <div>
                <FieldLabel htmlFor="claim-detail">{needsDetail ? "Why it does not apply" : "What happened (optional)"}</FieldLabel>
                <textarea
                    id="claim-detail"
                    className={TEXTAREA_CLASS}
                    value={detail}
                    maxLength={10_000}
                    required={needsDetail}
                    onChange={(event) => setDetail(event.target.value)}
                />
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <ModalSegmentedToggle size="sm" value={visibility} onChange={setVisibility} options={VISIBILITY_OPTIONS} />
                <PillButtonUI type="submit" tone="black" size="sm" loading={busy} disabled={needsDetail && !detail.trim()}>
                    Record claim
                </PillButtonUI>
            </div>
        </form>
    );
}

function OrderForm({
    onSubmit,
    onCancel,
    initial = {},
}: {
    initial?: Record<string, unknown>;
    onSubmit: (input: {
        visibility: CaseVisibility;
        order_kind: CaseOrderKind;
        title: string;
        signed_on: string | null;
        clauses: Array<{ clause_key: string; text: string }>;
    }) => Promise<void>;
    onCancel: () => void;
}) {
    const [kind, setKind] = useState<CaseOrderKind>(() => prefillChoice(initial, "order_kind", ORDER_KINDS, "dispositional"));
    const [title, setTitle] = useState(() => prefillText(initial, "title"));
    const [signedOn, setSignedOn] = useState(() => prefillDate(initial, "signed_on"));
    const [text, setText] = useState(() => prefillText(initial, "clauses"));
    const [visibility, setVisibility] = useState<CaseVisibility>(() => prefillChoice(initial, "visibility", VISIBILITIES, "side"));
    const [busy, setBusy] = useState(false);
    const clauses = useMemo(() => parseClauses(text), [text]);
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        await onSubmit({ visibility, order_kind: kind, title: title.trim(), signed_on: signedOn || null, clauses });
        setBusy(false);
    };
    return (
        <GlassCardUI>
            <form onSubmit={(event) => void submit(event)} className="space-y-3 p-4" aria-labelledby="order-form-heading">
                <h3 id="order-form-heading" className={SECTION_HEADING_CLASS}>
                    Record a court order
                </h3>
                <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-3">
                    <div className="@min-[32rem]:col-span-2">
                        <FieldLabel htmlFor="order-title">Title</FieldLabel>
                        <FormTextInput
                            id="order-title"
                            value={title}
                            maxLength={200}
                            required
                            onChange={(event) => setTitle(event.target.value)}
                        />
                    </div>
                    <div>
                        <FieldLabel htmlFor="order-signed">Signed on</FieldLabel>
                        <FormTextInput id="order-signed" type="date" value={signedOn} onChange={(event) => setSignedOn(event.target.value)} />
                    </div>
                </div>
                <div>
                    <FieldLabel as="p" id="order-kind-label">Kind of order</FieldLabel>
                    <ModalSelect
                        id="order-kind"
                        aria-label="Kind of order"
                        value={kind}
                        options={(Object.keys(ORDER_KIND_LABELS) as CaseOrderKind[]).map((value) => ({
                            value,
                            label: ORDER_KIND_LABELS[value],
                        }))}
                        onChange={(value) => setKind(value as CaseOrderKind)}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="order-clauses">Conditions, one per line, with their numbers</FieldLabel>
                    <textarea
                        id="order-clauses"
                        className={TEXTAREA_CLASS}
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        placeholder={"1. Complete an AODA assessment and follow its recommendations.\n2. Maintain a safe and stable home."}
                        required
                    />
                    <p className={MUTED_TEXT_CLASS}>
                        {clauses.length === 1 ? "1 clause" : `${clauses.length} clauses`} will be recorded.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <ModalSegmentedToggle size="sm" value={visibility} onChange={setVisibility} options={VISIBILITY_OPTIONS} />
                    <PillButtonUI type="submit" tone="black" size="sm" loading={busy} disabled={!title.trim() || clauses.length === 0}>
                        Record order
                    </PillButtonUI>
                    <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                        Cancel
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}

const NOT_FROM_ORDER = "none";

function RequirementForm({
    board,
    onSubmit,
    onCancel,
    initial,
}: {
    board: CaseBoard;
    /** Values the case assistant filled in. A requirement it proposes is never tied to a clause. */
    initial?: Record<string, unknown>;
    onSubmit: (input: {
        visibility: CaseVisibility;
        basis: CaseRequirementBasis;
        category: CaseRequirementCategory;
        clause_id: string | null;
        terms: {
            action: string;
            obligor_kind: CaseSideKind;
            verifier_side_kind?: CaseSideKind;
            standard?: string;
            due?: { kind: "date"; on: string };
            authority_ref?: string;
            control?: CaseRequirementControl;
            implementation_owner?: string;
            funding?: string;
            completion_proof?: string;
        };
    }) => Promise<void>;
    onCancel: () => void;
}) {
    // Clauses of each order's newest version the caller can see.
    const clauseOptions = useMemo(
        () =>
            board.orders.flatMap((order) => {
                const newest = order.versions[order.versions.length - 1];
                if (!newest || newest.withdrawn_at) return [];
                return newest.clauses
                    .filter((clause) => clause.change !== "removed")
                    .map((clause) => ({
                        id: clause.id,
                        text: clause.text,
                        visibility: newest.visibility,
                        label: `${order.title} · ${clause.clause_key} · ${clause.text.slice(0, 80)}`,
                    }));
            }),
        [board.orders],
    );
    const filled = initial ?? null;
    const [clauseId, setClauseId] = useState<string>(filled ? NOT_FROM_ORDER : (clauseOptions[0]?.id ?? NOT_FROM_ORDER));
    const [basis, setBasis] = useState<Exclude<CaseRequirementBasis, "order">>(() =>
        prefillChoice(filled ?? {}, "basis", REQUIREMENT_BASES, "case_plan"),
    );
    const [category, setCategory] = useState<CaseRequirementCategory>(() =>
        prefillChoice(filled ?? {}, "category", REQUIREMENT_CATEGORIES, "condition_for_return"),
    );
    const [action, setAction] = useState(filled ? prefillText(filled, "action") : (clauseOptions[0]?.text ?? ""));
    const [obligor, setObligor] = useState<CaseSideKind>(() => prefillChoice(filled ?? {}, "obligor_kind", SIDE_KINDS, "parent"));
    const [verifier, setVerifier] = useState<CaseSideKind | "">("agency");
    const [standard, setStandard] = useState(() => prefillText(filled ?? {}, "standard"));
    const [due, setDue] = useState(() => prefillDate(filled ?? {}, "due_on"));
    const [authorityRef, setAuthorityRef] = useState("");
    const [control, setControl] = useState<CaseRequirementControl | "">("");
    const [owner, setOwner] = useState("");
    const [funding, setFunding] = useState("");
    const [proof, setProof] = useState("");
    const [visibility, setVisibility] = useState<CaseVisibility>(() => prefillChoice(filled ?? {}, "visibility", VISIBILITIES, "side"));
    const [busy, setBusy] = useState(false);
    const fromOrder = clauseId !== NOT_FROM_ORDER;

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        await onSubmit({
            visibility,
            basis: fromOrder ? "order" : basis,
            category,
            clause_id: fromOrder ? clauseId : null,
            terms: {
                action: action.trim(),
                obligor_kind: obligor,
                ...(verifier ? { verifier_side_kind: verifier } : {}),
                ...(standard.trim() ? { standard: standard.trim() } : {}),
                ...(due ? { due: { kind: "date" as const, on: due } } : {}),
                ...(!fromOrder && authorityRef.trim() ? { authority_ref: authorityRef.trim() } : {}),
                ...(control ? { control } : {}),
                ...(owner.trim() ? { implementation_owner: owner.trim() } : {}),
                ...(funding.trim() ? { funding: funding.trim() } : {}),
                ...(proof.trim() ? { completion_proof: proof.trim() } : {}),
            },
        });
        setBusy(false);
    };
    const kinds = Object.keys(KIND_LABELS) as CaseSideKind[];
    return (
        <GlassCardUI>
            <form onSubmit={(event) => void submit(event)} className="space-y-3 p-4" aria-labelledby="requirement-form-heading">
                <h3 id="requirement-form-heading" className={SECTION_HEADING_CLASS}>
                    Add a requirement
                </h3>
                <div>
                    <FieldLabel as="p" id="requirement-source-label">Comes from</FieldLabel>
                    <ModalSelect
                        id="requirement-source"
                        aria-label="Comes from"
                        wrapLabels
                        value={clauseId}
                        options={[
                            ...clauseOptions.map((option) => ({ value: option.id, label: option.label })),
                            { value: NOT_FROM_ORDER, label: "Not from an order" },
                        ]}
                        onChange={(value) => {
                            setClauseId(value);
                            const option = clauseOptions.find((o) => o.id === value);
                            if (option) {
                                setAction(option.text);
                                if (option.visibility === "side") setVisibility("side");
                            }
                        }}
                    />
                </div>
                {!fromOrder ? (
                    <div>
                        <FieldLabel as="p" id="requirement-basis-label">Rests on</FieldLabel>
                        <ModalSelect
                            id="requirement-basis"
                            aria-label="Rests on"
                            value={basis}
                            options={(Object.keys(BASIS_LABELS) as Array<keyof typeof BASIS_LABELS>).map((value) => ({
                                value,
                                label: BASIS_LABELS[value],
                            }))}
                            onChange={(value) => setBasis(value as keyof typeof BASIS_LABELS)}
                        />
                    </div>
                ) : null}
                <div>
                    <FieldLabel htmlFor="requirement-action">What must be done</FieldLabel>
                    <textarea
                        id="requirement-action"
                        className={TEXTAREA_CLASS}
                        value={action}
                        maxLength={2000}
                        required
                        onChange={(event) => setAction(event.target.value)}
                    />
                </div>
                <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-3">
                    <div>
                        <FieldLabel as="p" id="requirement-obligor-label">Who must do it</FieldLabel>
                        <ModalSelect
                            id="requirement-obligor"
                            aria-label="Who must do it"
                            value={obligor}
                            options={kinds.map((value) => ({ value, label: KIND_LABELS[value] }))}
                            onChange={(value) => setObligor(value as CaseSideKind)}
                        />
                    </div>
                    <div>
                        <FieldLabel as="p" id="requirement-verifier-label">Checked by</FieldLabel>
                        <ModalSelect
                            id="requirement-verifier"
                            aria-label="Checked by"
                            value={verifier}
                            options={[
                                ...kinds.map((value) => ({ value, label: KIND_LABELS[value] })),
                                { value: "", label: "Not named" },
                            ]}
                            onChange={(value) => setVerifier(value as CaseSideKind | "")}
                        />
                    </div>
                    <div>
                        <FieldLabel as="p" id="requirement-category-label">Category</FieldLabel>
                        <ModalSelect
                            id="requirement-category"
                            aria-label="Category"
                            value={category}
                            options={(Object.keys(CATEGORY_LABELS) as CaseRequirementCategory[]).map((value) => ({
                                value,
                                label: CATEGORY_LABELS[value],
                            }))}
                            onChange={(value) => setCategory(value as CaseRequirementCategory)}
                        />
                    </div>
                </div>
                <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-3">
                    <div className="@min-[32rem]:col-span-2">
                        <FieldLabel htmlFor="requirement-standard">How it is measured (optional)</FieldLabel>
                        <FormTextInput
                            id="requirement-standard"
                            value={standard}
                            maxLength={2000}
                            onChange={(event) => setStandard(event.target.value)}
                        />
                    </div>
                    <div>
                        <FieldLabel htmlFor="requirement-due">Due (optional)</FieldLabel>
                        <FormTextInput id="requirement-due" type="date" value={due} onChange={(event) => setDue(event.target.value)} />
                    </div>
                </div>
                <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-2">
                    {!fromOrder ? (
                        <div>
                            <FieldLabel htmlFor="requirement-authority">Where it comes from (optional)</FieldLabel>
                            <FormTextInput
                                id="requirement-authority"
                                value={authorityRef}
                                maxLength={2000}
                                placeholder="For example: case plan of 5 January, section 3"
                                onChange={(event) => setAuthorityRef(event.target.value)}
                            />
                        </div>
                    ) : null}
                    <div>
                        <FieldLabel as="p" id="requirement-control-label">Finishing it depends on (optional)</FieldLabel>
                        <ModalSelect
                            id="requirement-control"
                            aria-label="Finishing it depends on"
                            value={control}
                            options={[
                                { value: "", label: "Not stated" },
                                ...CASE_REQUIREMENT_CONTROLS.map((value) => ({ value, label: CONTROL_LABELS[value] })),
                            ]}
                            onChange={(value) => setControl(value as CaseRequirementControl | "")}
                        />
                    </div>
                    <div>
                        <FieldLabel htmlFor="requirement-owner">Who arranges or carries it out (optional)</FieldLabel>
                        <FormTextInput id="requirement-owner" value={owner} maxLength={300} onChange={(event) => setOwner(event.target.value)} />
                    </div>
                    <div>
                        <FieldLabel htmlFor="requirement-funding">How it is paid for (optional)</FieldLabel>
                        <FormTextInput id="requirement-funding" value={funding} maxLength={2000} onChange={(event) => setFunding(event.target.value)} />
                    </div>
                    <div className="@min-[32rem]:col-span-2">
                        <FieldLabel htmlFor="requirement-proof">What counts as proof it was done (optional)</FieldLabel>
                        <FormTextInput id="requirement-proof" value={proof} maxLength={2000} onChange={(event) => setProof(event.target.value)} />
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <ModalSegmentedToggle size="sm" value={visibility} onChange={setVisibility} options={VISIBILITY_OPTIONS} />
                    <PillButtonUI type="submit" tone="black" size="sm" loading={busy} disabled={!action.trim()}>
                        Add requirement
                    </PillButtonUI>
                    <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                        Cancel
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}
