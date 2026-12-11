"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import { TABLE_CHECKBOX_CLASS } from "@/app/components/shared/TablePrimitive";
import { FieldLabel, FORM_CONTROL_GLASS_CLASS, FormTextInput } from "@/app/components/ui/form-field";
import {
    getCaseTracks,
    recordCaseTrackEntry,
    respondToCaseEntry,
    type CaseManifestFlag,
    type CaseMembership,
    type CaseSide,
    type CaseTrackRoute,
    type CaseTrackStatement,
    type CaseTracks as CaseTracksResponse,
    type CaseVisibility,
    type CaseVisitTotals,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";
import { Answer, FLAG_TYPE_LABELS, sortFlags, statedBy } from "./CaseManifest";

const SECTION_HEADING_CLASS = "text-sm font-medium text-gray-900";
const SUBHEADING_CLASS = "text-xs font-medium uppercase tracking-wide text-gray-500";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const BODY_TEXT_CLASS = "break-words text-sm text-gray-700";
const TEXTAREA_CLASS = cn(FORM_CONTROL_GLASS_CLASS, "min-h-20 w-full resize-y py-2");

export type Track = "visitation" | "permanency" | "barriers" | "assistance" | "communications";

const TRACKS: { value: Track; label: string }[] = [
    { value: "visitation", label: "Visits" },
    { value: "permanency", label: "Permanency" },
    { value: "barriers", label: "Barriers" },
    { value: "assistance", label: "Help" },
    { value: "communications", label: "Messages" },
];

/** Which flags belong to which track, by their target. */
const TRACK_OF_TARGET: Record<string, Track> = {
    suspension: "visitation",
    visitation: "visitation",
    visit: "visitation",
    visitation_change: "visitation",
    permanency: "permanency",
    permanency_goal: "permanency",
    barrier: "barriers",
    feasibility: "barriers",
    assistance: "assistance",
    communication: "communications",
    request: "communications",
};

const OWNER_LABELS: Record<string, string> = {
    parent: "Parent",
    agency: "Agency",
    attorney: "Attorney",
    court: "Court",
    any: "Any side",
};

/** "not_provided" -> "Not provided". */
export function label(value: string | null | undefined): string {
    if (!value) return "";
    const words = value.replace(/_/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
}

const options = (values: readonly string[]) => values.map((value) => ({ value, label: label(value) }));

const VISIT_STATUSES = ["held", "partly_held", "cancelled", "no_show"] as const;
const VISIT_CAUSES = ["parent", "agency", "provider", "placement", "child", "suspension", "court", "other"] as const;
const SUPERVISION = ["supervised", "semi_supervised", "unsupervised", "therapeutic"] as const;
const CHANGES = ["suspended", "restricted", "expanded", "reinstated"] as const;
const AUTHORITIES = ["court_order", "agency_decision", "agreement", "other"] as const;
const GOALS = ["reunification", "adoption", "guardianship", "relative_placement", "sustaining_care", "appla", "other"] as const;
const GOAL_SOURCES = ["court_order", "permanency_plan", "case_plan", "staffing", "other"] as const;
const BARRIER_CATEGORIES = [
    "transportation",
    "housing",
    "employment",
    "cost",
    "health",
    "schedule",
    "distance",
    "language",
    "provider_availability",
    "communication",
    "documentation",
    "childcare",
    "other",
] as const;
const ASSISTANCE_CATEGORIES = [
    "referral",
    "transportation",
    "payment",
    "voucher",
    "housing",
    "scheduling",
    "interpreter",
    "childcare",
    "documentation",
    "other",
] as const;
const OUTCOMES = ["accepted", "declined", "provided", "not_provided", "unusable"] as const;
const CHANNELS = ["email", "phone", "text", "letter", "in_person", "portal", "voicemail", "filing", "other"] as const;

const GOAL_LABELS: Record<string, string> = {
    appla: "Another planned permanent living arrangement",
    relative_placement: "Placement with a fit and willing relative",
};
const goalLabel = (goal: string | null) => (goal ? (GOAL_LABELS[goal] ?? label(goal)) : "");

// ---------------------------------------------------------------------------
// A form described by its fields
// ---------------------------------------------------------------------------

type FieldValue = string | boolean | string[];
type Values = Record<string, FieldValue>;

export type FieldSpec = {
    name: string;
    label: string;
    kind: "date" | "text" | "textarea" | "select" | "number" | "checkbox" | "multi";
    required?: boolean;
    options?: { value: string; label: string }[];
    max?: number;
    /** Only shown, and only sent, when this holds. */
    when?: (values: Values) => boolean;
};

/** The request body a form's values make: empty fields are left out. */
export function bodyFromValues(fields: FieldSpec[], values: Values): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    for (const field of fields) {
        if (field.when && !field.when(values)) continue;
        const value = values[field.name];
        if (field.kind === "checkbox") {
            if (value === true) body[field.name] = true;
        } else if (field.kind === "multi") {
            if (Array.isArray(value) && value.length) body[field.name] = value;
        } else if (field.kind === "number") {
            if (typeof value === "string" && value.trim() !== "") body[field.name] = Number(value);
        } else if (typeof value === "string" && value.trim() !== "") {
            body[field.name] = value.trim();
        }
    }
    return body;
}

function TrackForm({
    id,
    title,
    fields,
    initial,
    fixed,
    submitLabel,
    note,
    onCancel,
    onSubmit,
}: {
    id: string;
    title: string;
    fields: FieldSpec[];
    initial?: Values;
    /** Sent with the body, not shown (for example the offer an outcome is about). */
    fixed?: Record<string, unknown>;
    submitLabel: string;
    note?: string;
    onCancel: () => void;
    onSubmit: (body: Record<string, unknown> & { visibility: CaseVisibility }) => Promise<boolean>;
}) {
    const [values, setValues] = useState<Values>(initial ?? {});
    const [visibility, setVisibility] = useState<CaseVisibility>("side");
    const [busy, setBusy] = useState(false);
    const set = (name: string, value: FieldValue) => setValues((current) => ({ ...current, [name]: value }));
    const shown = fields.filter((field) => !field.when || field.when(values));
    const missing = shown.some((field) => {
        if (!field.required) return false;
        const value = values[field.name];
        return typeof value === "string" ? value.trim() === "" : value === undefined;
    });

    return (
        <GlassCardUI>
            <form
                className="space-y-3 p-4"
                aria-label={title}
                onSubmit={async (event: FormEvent) => {
                    event.preventDefault();
                    if (missing) return;
                    setBusy(true);
                    await onSubmit({ ...bodyFromValues(fields, values), ...fixed, visibility });
                    setBusy(false);
                }}
            >
                <p className={SECTION_HEADING_CLASS}>{title}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                    {shown.map((field) => {
                        const fieldId = `${id}-${field.name}`;
                        const value = values[field.name];
                        const wide = field.kind === "textarea" || field.kind === "multi";
                        return (
                            <div key={field.name} className={wide ? "sm:col-span-2" : undefined}>
                                {field.kind === "checkbox" ? (
                                    <label className="flex items-center gap-2 text-sm text-gray-700" htmlFor={fieldId}>
                                        <input
                                            id={fieldId}
                                            type="checkbox"
                                            className={TABLE_CHECKBOX_CLASS}
                                            checked={value === true}
                                            onChange={(event) => set(field.name, event.target.checked)}
                                        />
                                        {field.label}
                                    </label>
                                ) : field.kind === "multi" ? (
                                    <fieldset>
                                        <legend className="mb-2 block text-sm font-medium text-gray-700">{field.label}</legend>
                                        {field.options?.length ? (
                                            <div className="space-y-1">
                                                {field.options.map((option) => {
                                                    const list = Array.isArray(value) ? value : [];
                                                    const optionId = `${fieldId}-${option.value}`;
                                                    return (
                                                        <label key={option.value} htmlFor={optionId} className="flex items-start gap-2 text-sm text-gray-700">
                                                            <input
                                                                id={optionId}
                                                                type="checkbox"
                                                                className={cn(TABLE_CHECKBOX_CLASS, "mt-0.5")}
                                                                checked={list.includes(option.value)}
                                                                onChange={(event) =>
                                                                    set(
                                                                        field.name,
                                                                        event.target.checked
                                                                            ? [...list, option.value]
                                                                            : list.filter((v) => v !== option.value),
                                                                    )
                                                                }
                                                            />
                                                            <span className="min-w-0 break-words">{option.label}</span>
                                                        </label>
                                                    );
                                                })}
                                            </div>
                                        ) : (
                                            <p className={MUTED_TEXT_CLASS}>Nothing on the record to choose yet.</p>
                                        )}
                                    </fieldset>
                                ) : (
                                    <>
                                        <FieldLabel htmlFor={fieldId}>
                                            {field.label}
                                            {field.required ? "" : " (optional)"}
                                        </FieldLabel>
                                        {field.kind === "select" ? (
                                            <ModalSelect
                                                id={fieldId}
                                                aria-label={field.label}
                                                value={typeof value === "string" ? value : ""}
                                                placeholder="Choose"
                                                options={[
                                                    ...(field.required ? [] : [{ value: "", label: "None" }]),
                                                    ...(field.options ?? []),
                                                ]}
                                                onChange={(next) => set(field.name, next)}
                                                wrapLabels
                                            />
                                        ) : field.kind === "textarea" ? (
                                            <textarea
                                                id={fieldId}
                                                className={TEXTAREA_CLASS}
                                                value={typeof value === "string" ? value : ""}
                                                maxLength={field.max ?? 10_000}
                                                required={field.required}
                                                onChange={(event) => set(field.name, event.target.value)}
                                            />
                                        ) : (
                                            <FormTextInput
                                                id={fieldId}
                                                type={field.kind === "date" ? "date" : field.kind === "number" ? "number" : "text"}
                                                min={field.kind === "number" ? 0 : undefined}
                                                value={typeof value === "string" ? value : ""}
                                                maxLength={field.kind === "text" ? (field.max ?? 300) : undefined}
                                                required={field.required}
                                                onChange={(event) => set(field.name, event.target.value)}
                                            />
                                        )}
                                    </>
                                )}
                            </div>
                        );
                    })}
                    <div>
                        <FieldLabel htmlFor={`${id}-visibility`}>Who sees it</FieldLabel>
                        <ModalSelect
                            id={`${id}-visibility`}
                            aria-label="Who sees it"
                            value={visibility}
                            options={[
                                { value: "side", label: "My side only" },
                                { value: "shared", label: "All sides" },
                            ]}
                            onChange={(next) => setVisibility(next as CaseVisibility)}
                        />
                    </div>
                </div>
                {note ? <p className={MUTED_TEXT_CLASS}>{note}</p> : null}
                <div className="flex flex-wrap items-center gap-2">
                    <PillButtonUI type="submit" tone="black" size="sm" loading={busy} disabled={missing}>
                        {submitLabel}
                    </PillButtonUI>
                    <PillButtonUI type="button" tone="white" size="sm" onClick={onCancel}>
                        Cancel
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

type Respond = (entryId: string, response: "confirm" | "dispute", text?: string) => Promise<boolean>;
type Panel =
    | { route: Exclude<CaseTrackRoute, "assistance-outcomes">; inReplyTo?: string; subject?: string }
    | { route: "assistance-outcomes"; assistanceId: string };

/**
 * The five tracks of a case: visits and suspensions, the permanency goal,
 * barriers, help offered, and messages between sides. Every line is a
 * statement one side made; the server derives the state of each track and the
 * flags it raises from what the reader may see.
 */
export function CaseTracks({
    caseId,
    seat,
    sides,
    groups,
    heading,
}: {
    caseId: string;
    seat: CaseMembership;
    sides: CaseSide[];
    /** Only these tracks, for a tab that holds some of them; every track the case offers when left out. */
    groups?: readonly Track[];
    heading?: string;
}) {
    const [data, setData] = useState<CaseTracksResponse | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [track, setTrack] = useState<Track>("visitation");
    const [panel, setPanel] = useState<Panel | null>(null);
    const canWrite = seat.status === "active";

    const load = useCallback(async () => {
        try {
            setData(await getCaseTracks(caseId));
            setLoadError(null);
        } catch (error) {
            setLoadError(userFacingApiError(error, "Could not load this case's tracks."));
        }
    }, [caseId]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the tracks for this case; state is set only after the request settles
        void load();
    }, [load]);

    const sideLabel = useCallback(
        (sideId: string | null) => (sideId ? (sides.find((side) => side.id === sideId)?.label ?? "Another side") : ""),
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
    const respond: Respond = useCallback(
        (entryId, response, text) =>
            act(() => respondToCaseEntry(caseId, entryId, { response, text }), "Could not record your response."),
        [act, caseId],
    );
    const submit = useCallback(
        async (route: CaseTrackRoute, body: Record<string, unknown> & { visibility: CaseVisibility }) => {
            const done = await act(() => recordCaseTrackEntry(caseId, route, body), "Could not record the statement.");
            if (done) setPanel(null);
            return done;
        },
        [act, caseId],
    );

    // A case keeps only the tracks its case type offers (docs/nora-case-types.md);
    // an older backend sends no list, and then every track shows as before.
    const visibleTracks = useMemo(() => {
        const offered = data?.track_groups;
        return TRACKS.filter(
            (t) => (!offered || offered.includes(t.value)) && (!groups || groups.includes(t.value)),
        );
    }, [data, groups]);
    const shownTrack: Track = visibleTracks.some((t) => t.value === track)
        ? track
        : (visibleTracks[0]?.value ?? "communications");

    const flagsByTrack = useMemo(() => {
        const out: Record<Track, CaseManifestFlag[]> = {
            visitation: [],
            permanency: [],
            barriers: [],
            assistance: [],
            communications: [],
        };
        for (const flag of sortFlags(data?.flags ?? [])) {
            const owner = TRACK_OF_TARGET[flag.target.kind];
            if (owner) out[owner].push(flag);
        }
        return out;
    }, [data]);

    return (
        <section aria-labelledby="case-tracks-heading" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 id="case-tracks-heading" className={cn("min-w-0 flex-1", SECTION_HEADING_CLASS)}>
                    {heading ?? (visibleTracks.length === TRACKS.length
                        ? "Visits, permanency, barriers, help and messages"
                        : visibleTracks.map((t) => t.label).join(", "))}
                </h2>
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
            ) : data === null ? (
                <div className="space-y-2" aria-busy="true">
                    <span className="block h-8 w-80 max-w-full animate-pulse rounded-full bg-gray-200" />
                    {[1, 2].map((placeholder) => (
                        <GlassCardUI key={placeholder}>
                            <div className="space-y-1.5 px-4 py-3">
                                <span className="block h-4 w-64 max-w-full animate-pulse rounded bg-gray-200" />
                                <span className="block h-3 w-80 max-w-full animate-pulse rounded bg-gray-200" />
                            </div>
                        </GlassCardUI>
                    ))}
                </div>
            ) : (
                <>
                    {visibleTracks.length > 1 ? (
                        <ModalSegmentedToggle
                            value={shownTrack}
                            onChange={(next) => {
                                setTrack(next);
                                setPanel(null);
                            }}
                            options={visibleTracks.map((t) => ({
                                value: t.value,
                                label: flagsByTrack[t.value].some((f) => f.state === "open") ? `${t.label} •` : t.label,
                            }))}
                            size="sm"
                            surface="flat"
                            className="w-full max-w-xl"
                        />
                    ) : null}
                    <p className={MUTED_TEXT_CLASS}>
                        As of {data.as_of}.{" "}
                        {data.pack
                            ? "Flags come from the case's jurisdiction pack; resolve them under What's missing."
                            : "No jurisdiction pack covers this case, so the tracks raise no flags."}
                    </p>
                    <TrackFlags flags={flagsByTrack[shownTrack]} />

                    {shownTrack === "visitation" ? (
                        <VisitationTrack
                            data={data}
                            seat={seat}
                            canWrite={canWrite}
                            panel={panel}
                            setPanel={setPanel}
                            submit={submit}
                            sideLabel={sideLabel}
                            onRespond={respond}
                        />
                    ) : null}
                    {shownTrack === "permanency" ? (
                        <PermanencyTrack
                            data={data}
                            seat={seat}
                            canWrite={canWrite}
                            panel={panel}
                            setPanel={setPanel}
                            submit={submit}
                            sideLabel={sideLabel}
                            onRespond={respond}
                        />
                    ) : null}
                    {shownTrack === "barriers" ? (
                        <BarrierTrack
                            data={data}
                            seat={seat}
                            canWrite={canWrite}
                            panel={panel}
                            setPanel={setPanel}
                            submit={submit}
                            sideLabel={sideLabel}
                            onRespond={respond}
                        />
                    ) : null}
                    {shownTrack === "assistance" ? (
                        <AssistanceTrack
                            data={data}
                            seat={seat}
                            canWrite={canWrite}
                            panel={panel}
                            setPanel={setPanel}
                            submit={submit}
                            sideLabel={sideLabel}
                            onRespond={respond}
                        />
                    ) : null}
                    {shownTrack === "communications" ? (
                        <CommunicationTrack
                            data={data}
                            seat={seat}
                            canWrite={canWrite}
                            panel={panel}
                            setPanel={setPanel}
                            submit={submit}
                            sideLabel={sideLabel}
                            onRespond={respond}
                        />
                    ) : null}
                </>
            )}
        </section>
    );
}

type TrackProps = {
    data: CaseTracksResponse;
    seat: CaseMembership;
    canWrite: boolean;
    panel: Panel | null;
    setPanel: (panel: Panel | null) => void;
    submit: (route: CaseTrackRoute, body: Record<string, unknown> & { visibility: CaseVisibility }) => Promise<boolean>;
    sideLabel: (sideId: string | null) => string;
    onRespond: Respond;
};

function TrackFlags({ flags }: { flags: CaseManifestFlag[] }) {
    const open = flags.filter((flag) => flag.state === "open");
    if (open.length === 0) return null;
    return (
        <ul className="space-y-1" aria-label="Flags on this track">
            {open.map((flag) => (
                <li key={flag.key} className="border-l-2 border-amber-400 pl-3">
                    <p className="break-words text-sm font-medium text-gray-900">{flag.title}</p>
                    <p className={MUTED_TEXT_CLASS}>
                        {FLAG_TYPE_LABELS[flag.type] ?? flag.type} · {label(flag.severity)} · For{" "}
                        {OWNER_LABELS[flag.owner] ?? flag.owner}. To clear: {flag.clearedBy}
                    </p>
                </li>
            ))}
        </ul>
    );
}

/** One statement on a track: what it says, who said it, and the answer controls. */
function StatementCard({
    statement,
    seat,
    sideLabel,
    onRespond,
    heading,
    children,
}: {
    statement: CaseTrackStatement;
    seat: CaseMembership;
    sideLabel: (sideId: string) => string;
    onRespond: Respond;
    heading: string;
    children?: ReactNode;
}) {
    return (
        <GlassCardUI>
            <div className="space-y-1.5 px-4 py-3">
                <p className="break-words text-sm font-medium text-gray-900">{heading}</p>
                {children}
                {statement.detail ? <p className={BODY_TEXT_CLASS}>{statement.detail}</p> : null}
                <p className={MUTED_TEXT_CLASS}>
                    {statement.visibility === "side" ? "My side only (draft) · " : ""}
                    {statedBy(statement, sideLabel)}
                    {statement.evidence_count
                        ? ` · ${statement.evidence_count} document${statement.evidence_count === 1 ? "" : "s"} cited`
                        : ""}
                </p>
                <Answer statement={statement} seat={seat} onRespond={onRespond} />
            </div>
        </GlassCardUI>
    );
}

function Totals({ totals }: { totals: CaseVisitTotals }) {
    if (totals.recorded === 0) return <p className={MUTED_TEXT_CLASS}>No visits recorded.</p>;
    const parts = [
        `${totals.held} held`,
        totals.partly_held ? `${totals.partly_held} partly held` : null,
        `${totals.missed_agency_side} missed for the agency's, a provider's or the placement's reasons`,
        `${totals.missed_parent} missed for the parent's reasons`,
        totals.missed_other ? `${totals.missed_other} missed for other reasons` : null,
        totals.disputed ? `${totals.disputed} in dispute` : null,
    ].filter(Boolean);
    return (
        <p className={BODY_TEXT_CLASS}>
            {totals.recorded} recorded: {parts.join(", ")}.
        </p>
    );
}

function RecordButton({ show, onClick, children }: { show: boolean; onClick: () => void; children: string }) {
    if (!show) return null;
    return (
        <PillButtonUI tone="white" size="sm" onClick={onClick}>
            {children}
        </PillButtonUI>
    );
}

// ---- Visitation --------------------------------------------------------------

function VisitationTrack({ data, seat, canWrite, panel, setPanel, submit, sideLabel, onRespond }: TrackProps) {
    const v = data.tracks.visitation;
    const visitRequirements = data.requirements.filter((r) => r.category === "visitation");
    const status =
        v.status === "suspended"
            ? "Visitation is suspended."
            : v.status === "restricted"
              ? "Visitation is restricted."
              : v.status === "active"
                ? "Visitation is going ahead."
                : "Nothing recorded about visitation yet.";
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className={cn("min-w-0 flex-1", BODY_TEXT_CLASS)}>{status}</p>
                <RecordButton show={canWrite} onClick={() => setPanel({ route: "visits" })}>
                    Record a visit
                </RecordButton>
                <RecordButton show={canWrite} onClick={() => setPanel({ route: "visitation-changes" })}>
                    Record a change to visitation
                </RecordButton>
            </div>
            {panel?.route === "visits" ? (
                <TrackForm
                    id="visit"
                    title="Record a visit"
                    submitLabel="Record visit"
                    note="Record one visit at a time. If another side has recorded the same day, both statements are kept and compared."
                    fields={[
                        { name: "on", label: "Date", kind: "date", required: true },
                        { name: "status", label: "What happened", kind: "select", required: true, options: options(VISIT_STATUSES) },
                        {
                            name: "cause",
                            label: "Whose doing it was",
                            kind: "select",
                            required: true,
                            options: options(VISIT_CAUSES),
                            when: (values) => typeof values.status === "string" && values.status !== "" && values.status !== "held",
                        },
                        { name: "minutes_scheduled", label: "Minutes scheduled", kind: "number" },
                        { name: "minutes_held", label: "Minutes held", kind: "number" },
                        { name: "supervision", label: "Supervision", kind: "select", options: options(SUPERVISION) },
                        {
                            name: "requirement_id",
                            label: "Under the requirement",
                            kind: "select",
                            options: visitRequirements.map((r) => ({ value: r.id, label: r.action })),
                        },
                        { name: "detail", label: "What else happened", kind: "textarea" },
                    ]}
                    onCancel={() => setPanel(null)}
                    onSubmit={(body) => submit("visits", body)}
                />
            ) : null}
            {panel?.route === "visitation-changes" ? (
                <TrackForm
                    id="visitation-change"
                    title="Record a change to visitation"
                    submitLabel="Record change"
                    fields={[
                        { name: "change", label: "Change", kind: "select", required: true, options: options(CHANGES) },
                        { name: "effective_on", label: "From", kind: "date", required: true },
                        { name: "ends_on", label: "Until", kind: "date" },
                        { name: "authority", label: "On whose authority", kind: "select", required: true, options: options(AUTHORITIES) },
                        {
                            name: "order_id",
                            label: "The order",
                            kind: "select",
                            options: data.orders.map((o) => ({ value: o.id, label: o.title })),
                        },
                        { name: "notice_given_on", label: "Written notice given on", kind: "date" },
                        {
                            name: "reason",
                            label: "Reason given",
                            kind: "textarea",
                            required: true,
                            when: (values) => values.change === "suspended" || values.change === "restricted",
                        },
                        { name: "detail", label: "Detail", kind: "textarea" },
                    ]}
                    onCancel={() => setPanel(null)}
                    onSubmit={(body) => submit("visitation-changes", body)}
                />
            ) : null}

            <div className="space-y-1">
                <p className={SUBHEADING_CLASS}>Last {v.window_days} days</p>
                <Totals totals={v.window} />
                <p className={SUBHEADING_CLASS}>All recorded visits</p>
                <Totals totals={v.totals} />
            </div>

            {v.suspensions.length ? (
                <div className="space-y-1">
                    <p className={SUBHEADING_CLASS}>Suspensions</p>
                    <ul className="space-y-1">
                        {v.suspensions.map((s) => (
                            <li key={s.id} className={BODY_TEXT_CLASS}>
                                From {s.started_on}
                                {s.ended_on ? ` to ${s.ended_on}` : ", still in effect"}: {s.days} day{s.days === 1 ? "" : "s"},{" "}
                                {label(s.authority).toLowerCase()}
                                {s.order_id ? "" : ", no order named"}
                                {s.notice_given_on ? `, notice given ${s.notice_given_on}` : ", no written notice recorded"}.
                                {s.reason ? ` Reason: ${s.reason}` : ""}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            {v.changes.length || v.change_drafts.length ? (
                <div className="space-y-2">
                    <p className={SUBHEADING_CLASS}>Changes</p>
                    {[...v.changes, ...v.change_drafts].map((c) => (
                        <StatementCard
                            key={c.entry_id}
                            statement={c}
                            seat={seat}
                            sideLabel={sideLabel}
                            onRespond={onRespond}
                            heading={`${label(c.change)} from ${c.effective_on}${c.ends_on ? ` until ${c.ends_on}` : ""}`}
                        >
                            <p className={MUTED_TEXT_CLASS}>
                                {label(c.authority)}
                                {c.reason ? ` · ${c.reason}` : ""}
                            </p>
                        </StatementCard>
                    ))}
                </div>
            ) : null}

            {v.visits.length || v.visit_drafts.length ? (
                <div className="space-y-2">
                    <p className={SUBHEADING_CLASS}>Visits</p>
                    {[...v.visits]
                        .reverse()
                        .flatMap((visit) =>
                            visit.statements.map((s) => (
                                <StatementCard
                                    key={s.entry_id}
                                    statement={s}
                                    seat={seat}
                                    sideLabel={sideLabel}
                                    onRespond={onRespond}
                                    heading={`${visit.on}: ${label(s.status)}${s.cause ? `, ${label(s.cause).toLowerCase()}` : ""}${
                                        visit.conflict ? " (sides disagree)" : ""
                                    }`}
                                />
                            )),
                        )}
                    {v.visit_drafts.map((s) => (
                        <StatementCard
                            key={s.entry_id}
                            statement={s}
                            seat={seat}
                            sideLabel={sideLabel}
                            onRespond={onRespond}
                            heading={`${s.root_id === s.entry_id ? "" : "Correction: "}${label(s.status)}${
                                s.cause ? `, ${label(s.cause).toLowerCase()}` : ""
                            }`}
                        />
                    ))}
                </div>
            ) : null}
        </div>
    );
}

// ---- Permanency --------------------------------------------------------------

function PermanencyTrack({ data, seat, canWrite, panel, setPanel, submit, sideLabel, onRespond }: TrackProps) {
    const p = data.tracks.permanency;
    const done = p.conditions_for_return.filter((c) => c.done).length;
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className={cn("min-w-0 flex-1", BODY_TEXT_CLASS)}>
                    {p.current
                        ? `Goal: ${goalLabel(p.current.goal)}${
                              p.current.concurrent_goal ? `; concurrent goal: ${goalLabel(p.current.concurrent_goal)}` : ""
                          } (set ${p.current.set_on}).`
                        : "No permanency goal recorded."}
                    {p.conflict ? " The sides do not agree on the goal." : ""}
                </p>
                <RecordButton show={canWrite} onClick={() => setPanel({ route: "permanency-goals" })}>
                    Record the goal
                </RecordButton>
            </div>
            {panel?.route === "permanency-goals" ? (
                <TrackForm
                    id="permanency-goal"
                    title="Record the permanency goal"
                    submitLabel="Record goal"
                    fields={[
                        { name: "goal", label: "Goal", kind: "select", required: true, options: GOALS.map((g) => ({ value: g, label: goalLabel(g) })) },
                        {
                            name: "concurrent_goal",
                            label: "Concurrent goal",
                            kind: "select",
                            options: GOALS.map((g) => ({ value: g, label: goalLabel(g) })),
                        },
                        { name: "set_on", label: "Set on", kind: "date", required: true },
                        { name: "source", label: "Set by", kind: "select", required: true, options: options(GOAL_SOURCES) },
                        {
                            name: "order_id",
                            label: "The order",
                            kind: "select",
                            options: data.orders.map((o) => ({ value: o.id, label: o.title })),
                        },
                        { name: "detail", label: "Detail", kind: "textarea" },
                    ]}
                    onCancel={() => setPanel(null)}
                    onSubmit={(body) => submit("permanency-goals", body)}
                />
            ) : null}

            <div className="space-y-1">
                <p className={SUBHEADING_CLASS}>Time out of home</p>
                {p.removed_on ? (
                    <p className={BODY_TEXT_CLASS}>
                        Removed {p.removed_on}. {p.out_of_home ? "Out of home now. " : p.out_of_home === false ? "Home now. " : ""}
                        {p.months_in_care_last_22_months !== null
                            ? `${p.months_in_care_last_22_months} months out of home in the last 22.`
                            : ""}
                        {p.fifteen_of_22_on
                            ? ` 15 of the most recent 22 months ${p.fifteen_of_22_on <= data.as_of ? "reached" : "would be reached"} on ${
                                  p.fifteen_of_22_on
                              } (42 U.S.C. § 675(5)(E)).`
                            : ""}
                    </p>
                ) : (
                    <p className={MUTED_TEXT_CLASS}>State the removal date under What&apos;s missing to count time out of home.</p>
                )}
            </div>

            <div className="space-y-1">
                <p className={SUBHEADING_CLASS}>Conditions for return</p>
                {p.conditions_for_return.length ? (
                    <>
                        <p className={BODY_TEXT_CLASS}>
                            {done} of {p.conditions_for_return.length} completed or verified.
                        </p>
                        <ul className="space-y-1">
                            {p.conditions_for_return.map((c) => (
                                <li key={c.requirement_id} className={BODY_TEXT_CLASS}>
                                    {c.action}: {c.done ? "done" : c.reached ? `reached ${c.reached}` : "not started"}
                                </li>
                            ))}
                        </ul>
                    </>
                ) : (
                    <p className={MUTED_TEXT_CLASS}>No conditions for return recorded under Court orders and to-dos.</p>
                )}
            </div>

            {p.history.length || p.drafts.length ? (
                <div className="space-y-2">
                    <p className={SUBHEADING_CLASS}>Goal history</p>
                    {[...p.history].reverse().concat(p.drafts).map((g) => (
                        <StatementCard
                            key={g.entry_id}
                            statement={g}
                            seat={seat}
                            sideLabel={sideLabel}
                            onRespond={onRespond}
                            heading={`${goalLabel(g.goal)}${g.concurrent_goal ? `, concurrent ${goalLabel(g.concurrent_goal)}` : ""}`}
                        >
                            <p className={MUTED_TEXT_CLASS}>
                                Set {g.set_on} by {label(g.source).toLowerCase()}
                            </p>
                        </StatementCard>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

// ---- Barriers ----------------------------------------------------------------

const SUBSTANTIATION_LABELS: Record<string, string> = {
    confirmed: "Confirmed by another side",
    evidenced: "Backed by a document, not disputed",
    asserted: "Stated, not yet answered",
    disputed: "Disputed",
};

function BarrierTrack({ data, seat, canWrite, panel, setPanel, submit, sideLabel, onRespond }: TrackProps) {
    const t = data.tracks;
    const action = (id: string) => data.requirements.find((r) => r.id === id)?.action ?? "A requirement";
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className={cn("min-w-0 flex-1", BODY_TEXT_CLASS)}>
                    {t.barriers.filter((b) => b.status === "open").length} open barrier
                    {t.barriers.filter((b) => b.status === "open").length === 1 ? "" : "s"}.
                </p>
                <RecordButton show={canWrite} onClick={() => setPanel({ route: "barriers" })}>
                    Record a barrier
                </RecordButton>
            </div>
            {panel?.route === "barriers" ? (
                <TrackForm
                    id="barrier"
                    title="Record a barrier"
                    submitLabel="Record barrier"
                    note="Cite a document, or ask another side to confirm, so the barrier counts as substantiated."
                    fields={[
                        { name: "category", label: "Kind of barrier", kind: "select", required: true, options: options(BARRIER_CATEGORIES) },
                        { name: "raised_on", label: "Raised on", kind: "date", required: true },
                        { name: "text", label: "What stands in the way", kind: "textarea", required: true },
                        {
                            name: "requirement_ids",
                            label: "Requirements it gets in the way of",
                            kind: "multi",
                            options: data.requirements.map((r) => ({ value: r.id, label: r.action })),
                        },
                        { name: "assistance_needed", label: "Help that would remove it", kind: "textarea" },
                    ]}
                    onCancel={() => setPanel(null)}
                    onSubmit={(body) => submit("barriers", body)}
                />
            ) : null}
            {t.barriers.length || t.barrier_drafts.length ? (
                <div className="space-y-2">
                    {[...t.barriers, ...t.barrier_drafts].map((b) => (
                        <StatementCard
                            key={b.entry_id}
                            statement={b}
                            seat={seat}
                            sideLabel={sideLabel}
                            onRespond={onRespond}
                            heading={`${label(b.category)}: ${b.text}`}
                        >
                            <p className={MUTED_TEXT_CLASS}>
                                Raised {b.raised_on} · {label(b.status)}
                                {b.status === "open" ? ` ${b.days_open} days` : ""} · {SUBSTANTIATION_LABELS[b.substantiation]} ·{" "}
                                {b.addressed
                                    ? "Addressed"
                                    : b.assistance_ids.length
                                      ? `${b.assistance_ids.length} offer${b.assistance_ids.length === 1 ? "" : "s"} of help, not yet effective`
                                      : "No help offered"}
                            </p>
                            {b.requirement_ids.length ? (
                                <p className={MUTED_TEXT_CLASS}>In the way of: {b.requirement_ids.map(action).join("; ")}</p>
                            ) : null}
                            {b.assistance_needed ? <p className={BODY_TEXT_CLASS}>Help needed: {b.assistance_needed}</p> : null}
                        </StatementCard>
                    ))}
                </div>
            ) : (
                <p className={MUTED_TEXT_CLASS}>No barriers recorded.</p>
            )}
        </div>
    );
}

// ---- Assistance --------------------------------------------------------------

function AssistanceTrack({ data, seat, canWrite, panel, setPanel, submit, sideLabel, onRespond }: TrackProps) {
    const t = data.tracks;
    const others = data.sides.filter((side) => side.id !== seat.side_id);
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className={cn("min-w-0 flex-1", BODY_TEXT_CLASS)}>
                    {t.assistance.length} offer{t.assistance.length === 1 ? "" : "s"} of help on the record.
                </p>
                <RecordButton show={canWrite} onClick={() => setPanel({ route: "assistance" })}>
                    Record help offered
                </RecordButton>
            </div>
            {panel?.route === "assistance" ? (
                <TrackForm
                    id="assistance"
                    title="Record help offered"
                    submitLabel="Record offer"
                    fields={[
                        { name: "category", label: "Kind of help", kind: "select", required: true, options: options(ASSISTANCE_CATEGORIES) },
                        { name: "offered_on", label: "Offered on", kind: "date", required: true },
                        { name: "to_side_id", label: "Offered to", kind: "select", options: others.map((s) => ({ value: s.id, label: s.label })) },
                        { name: "text", label: "What was offered", kind: "textarea", required: true },
                        {
                            name: "barrier_ids",
                            label: "Barriers it answers",
                            kind: "multi",
                            options: t.barriers.map((b) => ({ value: b.root_id, label: `${label(b.category)}: ${b.text}` })),
                        },
                        {
                            name: "requirement_ids",
                            label: "Requirements it supports",
                            kind: "multi",
                            options: data.requirements.map((r) => ({ value: r.id, label: r.action })),
                        },
                    ]}
                    onCancel={() => setPanel(null)}
                    onSubmit={(body) => submit("assistance", body)}
                />
            ) : null}
            {t.assistance.length || t.assistance_drafts.length ? (
                <div className="space-y-2">
                    {[...t.assistance, ...t.assistance_drafts].map((a) => (
                        <StatementCard
                            key={a.entry_id}
                            statement={a}
                            seat={seat}
                            sideLabel={sideLabel}
                            onRespond={onRespond}
                            heading={`${label(a.category)}: ${a.text}`}
                        >
                            <p className={MUTED_TEXT_CLASS}>
                                Offered {a.offered_on}
                                {a.to_side_id ? ` to ${sideLabel(a.to_side_id)}` : ""} ·{" "}
                                {a.response ? label(a.response) : "No answer yet"}
                                {a.delivery ? ` · ${label(a.delivery)}` : ""}
                                {a.conflict ? " · Sides disagree on what became of it" : ""}
                            </p>
                            {[...a.outcomes, ...a.outcome_drafts].map((o) => (
                                <div key={o.entry_id} className="space-y-1 border-l-2 border-gray-200 pl-3">
                                    <p className={BODY_TEXT_CLASS}>
                                        {label(o.outcome)} on {o.on}
                                        {o.reason ? `: ${o.reason}` : ""}
                                    </p>
                                    <p className={MUTED_TEXT_CLASS}>
                                        {o.visibility === "side" ? "My side only (draft) · " : ""}
                                        {statedBy(o, (id) => sideLabel(id))}
                                    </p>
                                    <Answer statement={o} seat={seat} onRespond={onRespond} />
                                </div>
                            ))}
                            {canWrite && a.visibility === "shared" ? (
                                panel?.route === "assistance-outcomes" && panel.assistanceId === a.root_id ? (
                                    <TrackForm
                                        id={`outcome-${a.root_id}`}
                                        title="Record what became of it"
                                        submitLabel="Record outcome"
                                        fixed={{ assistance_id: a.root_id }}
                                        fields={[
                                            { name: "outcome", label: "Outcome", kind: "select", required: true, options: options(OUTCOMES) },
                                            { name: "on", label: "On", kind: "date", required: true },
                                            { name: "reason", label: "Why", kind: "textarea" },
                                        ]}
                                        onCancel={() => setPanel(null)}
                                        onSubmit={(body) => submit("assistance-outcomes", body)}
                                    />
                                ) : (
                                    <PillButtonUI
                                        tone="white"
                                        size="xs"
                                        onClick={() => setPanel({ route: "assistance-outcomes", assistanceId: a.root_id })}
                                    >
                                        Record what became of it
                                    </PillButtonUI>
                                )
                            ) : null}
                        </StatementCard>
                    ))}
                </div>
            ) : (
                <p className={MUTED_TEXT_CLASS}>No help recorded.</p>
            )}
        </div>
    );
}

// ---- Communications ----------------------------------------------------------

function CommunicationTrack({ data, seat, canWrite, panel, setPanel, submit, sideLabel, onRespond }: TrackProps) {
    const t = data.tracks;
    const others = data.sides.filter((side) => side.id !== seat.side_id);
    const awaiting = t.communications.filter((c) => c.reply_requested && !c.replied_on);
    const subjectOf = (rootId: string | null) => t.communications.find((c) => c.root_id === rootId)?.subject ?? "";
    const form = (inReplyTo?: string, subject?: string) => (
        <TrackForm
            id={inReplyTo ? `reply-${inReplyTo}` : "communication"}
            title={inReplyTo ? "Record a reply" : "Record a message"}
            submitLabel="Record message"
            initial={subject ? { subject: `Re: ${subject}` } : undefined}
            fixed={inReplyTo ? { in_reply_to: inReplyTo } : undefined}
            fields={[
                { name: "channel", label: "How it was sent", kind: "select", required: true, options: options(CHANNELS) },
                { name: "sent_on", label: "Sent on", kind: "date", required: true },
                { name: "to_side_id", label: "To", kind: "select", options: others.map((s) => ({ value: s.id, label: s.label })) },
                { name: "subject", label: "Subject", kind: "text", required: true, max: 300 },
                { name: "text", label: "What it said", kind: "textarea" },
                { name: "reply_requested", label: "It asked for a reply", kind: "checkbox" },
                { name: "reply_by", label: "Reply asked for by", kind: "date" },
            ]}
            onCancel={() => setPanel(null)}
            onSubmit={(body) => submit("communications", body)}
        />
    );
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <p className={cn("min-w-0 flex-1", BODY_TEXT_CLASS)}>
                    {awaiting.length
                        ? `${awaiting.length} message${awaiting.length === 1 ? "" : "s"} waiting for a reply.`
                        : "No message is waiting for a reply."}
                </p>
                <RecordButton show={canWrite} onClick={() => setPanel({ route: "communications" })}>
                    Record a message
                </RecordButton>
            </div>
            {panel?.route === "communications" && !panel.inReplyTo ? form() : null}
            {t.communications.length || t.communication_drafts.length ? (
                <div className="space-y-2">
                    {[...t.communications].reverse().concat(t.communication_drafts).map((c) => (
                        <StatementCard
                            key={c.entry_id}
                            statement={c}
                            seat={seat}
                            sideLabel={sideLabel}
                            onRespond={onRespond}
                            heading={c.subject}
                        >
                            <p className={MUTED_TEXT_CLASS}>
                                {label(c.channel)} · {c.sent_on} · From {sideLabel(c.side_id)}
                                {c.to_side_id ? ` to ${sideLabel(c.to_side_id)}` : ""}
                                {c.in_reply_to ? ` · In reply to "${subjectOf(c.in_reply_to)}"` : ""}
                            </p>
                            {c.text && c.text !== c.subject ? <p className={BODY_TEXT_CLASS}>{c.text}</p> : null}
                            {c.reply_requested ? (
                                <p className={MUTED_TEXT_CLASS}>
                                    {c.replied_on
                                        ? `Answered ${c.replied_on}.`
                                        : `Waiting for a reply${c.reply_by ? `, asked for by ${c.reply_by}` : ""}.`}
                                </p>
                            ) : null}
                            {canWrite && c.visibility === "shared" && c.side_id !== seat.side_id ? (
                                panel?.route === "communications" && panel.inReplyTo === c.root_id ? (
                                    form(c.root_id, c.subject)
                                ) : (
                                    <PillButtonUI
                                        tone="white"
                                        size="xs"
                                        onClick={() => setPanel({ route: "communications", inReplyTo: c.root_id, subject: c.subject })}
                                    >
                                        Record a reply
                                    </PillButtonUI>
                                )
                            ) : null}
                        </StatementCard>
                    ))}
                </div>
            ) : (
                <p className={MUTED_TEXT_CLASS}>No messages recorded.</p>
            )}
        </div>
    );
}
