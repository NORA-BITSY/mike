"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { PageHeader } from "@/app/components/shared/PageHeader";
import { PageSheet } from "@/app/components/shared/PageSheet";
import { PAGE_HEADER_TITLE_CLASS } from "@/app/components/shared/pageHeaderStyles";
import { FieldLabel, FormTextInput } from "@/app/components/ui/form-field";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import {
    acceptCaseInvitation,
    createCase,
    declineCaseInvitation,
    listCases,
    listMyCaseInvitations,
    type CaseMembership,
    type CaseRole,
    type CaseSideKind,
    type CaseType,
    type PartyRole,
    type MyCaseInvitation,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import {
    CASE_SIDE_KINDS,
    CASE_TYPE_LABELS,
    CASE_TYPES,
    DEFAULT_SIDE_LABEL,
    ROLES_FOR_SIDE,
    ROLE_LABELS,
    SIDE_KIND_LABELS,
    PARTY_ROLE_LABELS,
    partyRoleOptions,
} from "./caseLabels";

const SECTION_HEADING_CLASS = "mb-3 text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";

/**
 * The cases a person is on, the invitations waiting for them, and a form to
 * open a new case. Each case opens its own page, where its sides are shown
 * and people are invited (CaseWorkspace).
 */
export function CasesOverview() {
    const router = useRouter();
    const [cases, setCases] = useState<CaseMembership[] | null>(null);
    const [invitations, setInvitations] = useState<MyCaseInvitation[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [invitationsError, setInvitationsError] = useState<string | null>(null);
    const [answeringId, setAnsweringId] = useState<string | null>(null);
    const [answerError, setAnswerError] = useState<string | null>(null);
    const [createOpen, setCreateOpen] = useState(false);

    // The two lists fail independently, so a broken invitations fetch
    // neither blanks the cases nor reads as "no invitations".
    const load = useCallback(async () => {
        const [casesResult, invitationsResult] = await Promise.allSettled([
            listCases(),
            listMyCaseInvitations(),
        ]);
        if (casesResult.status === "fulfilled") {
            setCases(casesResult.value);
            setLoadError(null);
        } else {
            setCases([]);
            setLoadError(userFacingApiError(casesResult.reason, "Could not load your cases."));
        }
        if (invitationsResult.status === "fulfilled") {
            setInvitations(invitationsResult.value);
            setInvitationsError(null);
        } else {
            setInvitations([]);
            setInvitationsError(
                userFacingApiError(invitationsResult.reason, "Could not load your invitations."),
            );
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    async function answer(invitation: MyCaseInvitation, accept: boolean) {
        setAnsweringId(invitation.id);
        setAnswerError(null);
        try {
            if (accept) await acceptCaseInvitation(invitation.id);
            else await declineCaseInvitation(invitation.id);
        } catch (error) {
            setAnswerError(userFacingApiError(error, "Could not answer that invitation."));
        } finally {
            setAnsweringId(null);
        }
        // On both paths: a refusal often means it was answered elsewhere.
        await load();
    }

    const loading = cases === null;

    return (
        <PageSheet>
            <PageHeader
                loading={loading}
                actions={[
                    {
                        type: "new",
                        onClick: () => setCreateOpen(true),
                        title: "New case",
                    },
                ]}
            >
                <h1 className={`${PAGE_HEADER_TITLE_CLASS} text-gray-900`}>Cases</h1>
            </PageHeader>

            <div className="@container min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-2 md:px-6">
                <div className="mx-auto max-w-3xl space-y-8">
                    {createOpen ? (
                        <NewCaseForm
                            onCancel={() => setCreateOpen(false)}
                            onCreated={(created) => {
                                setCreateOpen(false);
                                router.push(`/cases/${created.case_id}`);
                            }}
                        />
                    ) : null}

                    {invitationsError || invitations.length > 0 ? (
                        <section aria-labelledby="case-invitations-heading">
                            <h2 id="case-invitations-heading" className={SECTION_HEADING_CLASS}>
                                Invitations
                            </h2>
                            {invitationsError ? (
                                <ErrorCard message={invitationsError} onRetry={() => void load()} />
                            ) : (
                                <ul className="space-y-2">
                                    {invitations.map((invitation) => {
                                        const answering = answeringId === invitation.id;
                                        return (
                                            <li key={invitation.id}>
                                                <GlassCardUI>
                                                    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                                                        <div className="min-w-0 flex-1 basis-56">
                                                            <p className="break-words text-sm font-medium text-gray-900">
                                                                {invitation.case_title}
                                                            </p>
                                                            <p className={MUTED_TEXT_CLASS}>
                                                                Join the {invitation.side_label} side as{" "}
                                                                {ROLE_LABELS[invitation.role].toLowerCase()}
                                                            </p>
                                                        </div>
                                                        <span className="flex items-center gap-2">
                                                            <PillButtonUI
                                                                tone="white"
                                                                size="sm"
                                                                disabled={answering}
                                                                aria-label={`Decline ${invitation.case_title}`}
                                                                onClick={() => void answer(invitation, false)}
                                                            >
                                                                Decline
                                                            </PillButtonUI>
                                                            <PillButtonUI
                                                                tone="blue"
                                                                size="sm"
                                                                disabled={answering}
                                                                loading={answering}
                                                                aria-label={`Accept ${invitation.case_title}`}
                                                                onClick={() => void answer(invitation, true)}
                                                            >
                                                                Accept
                                                            </PillButtonUI>
                                                        </span>
                                                    </div>
                                                </GlassCardUI>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                            {answerError ? (
                                <p role="alert" className="mt-2 text-sm text-red-600">
                                    {answerError}
                                </p>
                            ) : null}
                        </section>
                    ) : null}

                    <section aria-labelledby="my-cases-heading">
                        <h2 id="my-cases-heading" className={SECTION_HEADING_CLASS}>
                            Your cases
                        </h2>
                        {loading ? (
                            <ul className="space-y-2" aria-busy="true">
                                {[1, 2].map((placeholder) => (
                                    <li key={placeholder}>
                                        <GlassCardUI>
                                            <div className="space-y-1.5 px-4 py-3">
                                                <span className="block h-4 w-48 max-w-full animate-pulse rounded bg-gray-200" />
                                                <span className="block h-3 w-32 max-w-full animate-pulse rounded bg-gray-200" />
                                            </div>
                                        </GlassCardUI>
                                    </li>
                                ))}
                            </ul>
                        ) : loadError ? (
                            <ErrorCard message={loadError} onRetry={() => void load()} />
                        ) : cases.length === 0 ? (
                            <p className={MUTED_TEXT_CLASS}>
                                You are not on any case yet. Open one, or accept an invitation.
                            </p>
                        ) : (
                            <ul className="space-y-2">
                                {cases.map((seat) => (
                                    <li key={seat.case_id}>
                                        <GlassCardUI>
                                            <button
                                                type="button"
                                                onClick={() => router.push(`/cases/${seat.case_id}`)}
                                                className="block w-full rounded-xl px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                                            >
                                                <span className="block break-words text-sm font-medium text-gray-900">
                                                    {seat.title}
                                                </span>
                                                <span className={`block ${MUTED_TEXT_CLASS}`}>
                                                    {seat.side_label} · {ROLE_LABELS[seat.role]}
                                                    {seat.is_admin ? " · Admin" : ""}
                                                </span>
                                                <span className={`block ${MUTED_TEXT_CLASS}`}>
                                                    {CASE_TYPE_LABELS[seat.case_type ?? "chips"]} · {seat.jurisdiction}
                                                    {seat.case_number ? ` · No. ${seat.case_number}` : ""}
                                                    {seat.status === "closed" ? " · Closed" : ""}
                                                </span>
                                            </button>
                                        </GlassCardUI>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>

                    <p className={MUTED_TEXT_CLASS}>
                        <Link href="/jurisdiction-packs" className="underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
                            Jurisdiction packs
                        </Link>{" "}
                        hold the rules each case is checked against.
                    </p>
                </div>
            </div>
        </PageSheet>
    );
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
    return (
        <GlassCardUI>
            <div className="flex flex-wrap items-center gap-3 p-4" role="alert">
                <p className={`min-w-0 flex-1 ${MUTED_TEXT_CLASS}`}>{message}</p>
                <PillButtonUI tone="white" size="sm" onClick={onRetry}>
                    Try again
                </PillButtonUI>
            </div>
        </GlassCardUI>
    );
}

/** Open a case. The creator becomes the admin of the side they choose. */
export function NewCaseForm({
    onCancel,
    onCreated,
}: {
    onCancel: () => void;
    onCreated: (created: CaseMembership) => void;
}) {
    const [title, setTitle] = useState("");
    // No default: each person says what kind of case it is (docs/nora-case-types.md, decision 1).
    const [caseType, setCaseType] = useState<CaseType | "">("");
    const [jurisdiction, setJurisdiction] = useState("us-wi");
    const [caseNumber, setCaseNumber] = useState("");
    const [sideKind, setSideKind] = useState<CaseSideKind>("parent");
    const [sideLabel, setSideLabel] = useState(DEFAULT_SIDE_LABEL.parent);
    const [role, setRole] = useState<CaseRole>("party");
    const [partyRole, setPartyRole] = useState<PartyRole | "">("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function changeSideKind(next: CaseSideKind) {
        // Keep a label the person typed; replace only the suggestion.
        if (sideLabel === DEFAULT_SIDE_LABEL[sideKind]) setSideLabel(DEFAULT_SIDE_LABEL[next]);
        setSideKind(next);
        if (!ROLES_FOR_SIDE[next].includes(role)) setRole(ROLES_FOR_SIDE[next][0]);
    }

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!caseType) {
            setError("Choose the kind of case first.");
            return;
        }
        setSaving(true);
        setError(null);
        try {
            const created = await createCase({
                title: title.trim(),
                jurisdiction: jurisdiction.trim() || undefined,
                case_type: caseType,
                case_number: caseNumber.trim() || null,
                side_kind: sideKind,
                side_label: sideLabel.trim(),
                role,
                party_role: partyRole || null,
            });
            onCreated(created);
        } catch (failure) {
            setError(userFacingApiError(failure, "Could not open the case."));
        } finally {
            setSaving(false);
        }
    }

    return (
        <GlassCardUI>
            <form onSubmit={(event) => void submit(event)} className="space-y-4 p-4" aria-labelledby="new-case-heading">
                <h2 id="new-case-heading" className="text-sm font-medium text-gray-900">
                    New case
                </h2>
                <div>
                    <FieldLabel htmlFor="case-title">Title</FieldLabel>
                    <FormTextInput
                        id="case-title"
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        placeholder="Smith v. Jones"
                        maxLength={200}
                        required
                    />
                </div>
                <div>
                    <FieldLabel as="p" id="case-type-label">Kind of case</FieldLabel>
                    <ModalSelect
                        id="case-type"
                        aria-label="Kind of case"
                        value={caseType}
                        placeholder="Choose one"
                        options={CASE_TYPES.map((value) => ({ value, label: CASE_TYPE_LABELS[value] }))}
                        onChange={(value) => {
                            setCaseType(value as CaseType);
                            setError(null);
                        }}
                    />
                    <p className={`mt-1 ${MUTED_TEXT_CLASS}`}>
                        This sets which checklists and tracks the case offers. It cannot be changed later.
                    </p>
                </div>
                <div>
                    <FieldLabel as="p" id="case-party-role-label">Your part in the case (optional)</FieldLabel>
                    <ModalSelect
                        id="case-party-role"
                        aria-label="Your part in the case"
                        value={partyRole}
                        placeholder="Not sure yet"
                        options={partyRoleOptions(caseType || "general_civil").map((value) => ({
                            value,
                            label: PARTY_ROLE_LABELS[value],
                        }))}
                        onChange={(value) => setPartyRole(value as PartyRole)}
                    />
                </div>
                <div className="grid grid-cols-1 gap-4 @min-[32rem]:grid-cols-2">
                    <div>
                        <FieldLabel htmlFor="case-jurisdiction">Jurisdiction</FieldLabel>
                        <FormTextInput
                            id="case-jurisdiction"
                            value={jurisdiction}
                            onChange={(event) => setJurisdiction(event.target.value)}
                            placeholder="us-wi"
                            maxLength={40}
                        />
                    </div>
                    <div>
                        <FieldLabel htmlFor="case-number">Case number (optional)</FieldLabel>
                        <FormTextInput
                            id="case-number"
                            value={caseNumber}
                            onChange={(event) => setCaseNumber(event.target.value)}
                            maxLength={80}
                        />
                    </div>
                </div>
                <div className="grid grid-cols-1 gap-4 @min-[32rem]:grid-cols-3">
                    <div>
                        <FieldLabel as="p" id="case-side-kind-label">Your side is</FieldLabel>
                        <ModalSelect
                            id="case-side-kind"
                            aria-label="Your side is"
                            value={sideKind}
                            options={CASE_SIDE_KINDS.map((kind) => ({
                                value: kind,
                                label: SIDE_KIND_LABELS[kind],
                            }))}
                            onChange={(value) => changeSideKind(value as CaseSideKind)}
                        />
                    </div>
                    <div>
                        <FieldLabel htmlFor="case-side-label">Side name</FieldLabel>
                        <FormTextInput
                            id="case-side-label"
                            value={sideLabel}
                            onChange={(event) => setSideLabel(event.target.value)}
                            placeholder="Tenant, plaintiff, parent…"
                            maxLength={80}
                            required
                        />
                    </div>
                    <div>
                        <FieldLabel as="p" id="case-role-label">Your role</FieldLabel>
                        <ModalSelect
                            id="case-role"
                            aria-label="Your role"
                            value={role}
                            options={ROLES_FOR_SIDE[sideKind].map((value) => ({
                                value,
                                label: ROLE_LABELS[value],
                            }))}
                            onChange={(value) => setRole(value as CaseRole)}
                        />
                    </div>
                </div>
                <p className={MUTED_TEXT_CLASS}>
                    You become the admin of your side. Each person can only ever be on one side of
                    a case.
                </p>
                {error ? (
                    <p role="alert" className="text-sm text-red-600">
                        {error}
                    </p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                    <PillButtonUI tone="white" size="sm" onClick={onCancel} disabled={saving}>
                        Cancel
                    </PillButtonUI>
                    <PillButtonUI
                        tone="blue"
                        size="sm"
                        type="submit"
                        loading={saving}
                        disabled={!title.trim() || !sideLabel.trim()}
                    >
                        Open case
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}
