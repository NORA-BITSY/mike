"use client";

import { useMemo, useState, type FormEvent } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { FieldLabel, FormTextInput } from "@/app/components/ui/form-field";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import { useAuth } from "@/app/contexts/AuthContext";
import {
    cancelCaseInvitation,
    inviteToCase,
    type CaseDetail,
    type CaseRole,
    type CaseSide,
    type CaseSideKind,
    type InviteToCaseInput,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import {
    CASE_SIDE_KINDS,
    CASE_TYPE_LABELS,
    DEFAULT_SIDE_LABEL,
    ROLES_FOR_SIDE,
    ROLE_LABELS,
    SIDE_KIND_LABELS,
} from "./caseLabels";
import { CaseParties, sideRoleLabel } from "./CaseParties";

const SECTION_HEADING_CLASS = "mb-3 text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";

/**
 * People and settings: the case's sides, who is on each, the invitations the
 * caller's side has out, and a form to invite someone. What the caller sees is
 * what the server sends; nothing here filters another side's information.
 *
 * Members are shown by role, not by name: how much of a person's profile an
 * opposing side may see is an open decision (docs/cases.md, Known limits).
 */
export function CasePeople({ caseId, detail, onChanged }: { caseId: string; detail: CaseDetail; onChanged: () => void }) {
    const { user } = useAuth();
    const [cancellingId, setCancellingId] = useState<string | null>(null);
    const [cancelError, setCancelError] = useState<string | null>(null);
    const seat = detail.case;

    const sides = useMemo(
        // The caller's own side first, the rest in the order they joined.
        () => [...detail.sides].sort((a, b) => Number(b.id === seat.side_id) - Number(a.id === seat.side_id)),
        [detail.sides, seat.side_id],
    );

    async function cancel(invitationId: string) {
        setCancellingId(invitationId);
        setCancelError(null);
        try {
            await cancelCaseInvitation(caseId, invitationId);
        } catch (error) {
            setCancelError(userFacingApiError(error, "Could not cancel that invitation."));
        } finally {
            setCancellingId(null);
        }
        onChanged();
    }

    return (
        <div className="space-y-8">
            <CaseParties
                caseId={caseId}
                seat={seat}
                sides={detail.sides}
                members={detail.members}
                onSidesChanged={onChanged}
            />
            <section aria-labelledby="case-sides-heading">
                <h2 id="case-sides-heading" className={SECTION_HEADING_CLASS}>
                    People on this case
                </h2>
                <ul className="grid grid-cols-1 gap-3 @min-[36rem]:grid-cols-2">
                    {sides.map((side) => {
                        const own = side.id === seat.side_id;
                        const members = detail.members.filter((m) => m.side_id === side.id);
                        const pending = detail.invitations.filter((i) => i.side_id === side.id);
                        return (
                            <li key={side.id}>
                                <GlassCardUI>
                                    <div className="space-y-2 px-4 py-3">
                                        <div>
                                            <p className="break-words text-sm font-medium text-gray-900">
                                                {side.label}
                                                {own ? " (your side)" : ""}
                                            </p>
                                            <p className={MUTED_TEXT_CLASS}>
                                                {sideRoleLabel(side)}
                                            </p>
                                        </div>
                                        {members.length === 0 ? (
                                            <p className={MUTED_TEXT_CLASS}>Nobody has joined yet.</p>
                                        ) : (
                                            <ul className="space-y-1" aria-label={`Members of ${side.label}`}>
                                                {members.map((member) => (
                                                    <li key={member.id} className="text-sm text-gray-700">
                                                        {member.user_id === user?.id ? "You" : "Member"}
                                                        {" · "}
                                                        {ROLE_LABELS[member.role]}
                                                        {member.is_admin ? " · Admin" : ""}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                        {pending.length > 0 ? (
                                            <ul className="space-y-1.5" aria-label={`Invitations to ${side.label}`}>
                                                {pending.map((invitation) => (
                                                    <li
                                                        key={invitation.id}
                                                        className="flex flex-wrap items-center gap-2 text-sm text-gray-700"
                                                    >
                                                        <span className="min-w-0 flex-1 basis-40 break-all">
                                                            {invitation.email}
                                                            <span className="block text-gray-500">
                                                                Invited as {ROLE_LABELS[invitation.role].toLowerCase()}
                                                            </span>
                                                        </span>
                                                        {seat.is_admin ? (
                                                            <PillButtonUI
                                                                tone="white"
                                                                size="xs"
                                                                loading={cancellingId === invitation.id}
                                                                aria-label={`Cancel the invitation to ${invitation.email}`}
                                                                onClick={() => void cancel(invitation.id)}
                                                            >
                                                                Cancel
                                                            </PillButtonUI>
                                                        ) : null}
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : null}
                                    </div>
                                </GlassCardUI>
                            </li>
                        );
                    })}
                </ul>
                {cancelError ? (
                    <p role="alert" className="mt-2 text-sm text-red-600">
                        {cancelError}
                    </p>
                ) : null}
            </section>

            {seat.is_admin && seat.status === "active" ? (
                <InviteForm
                    caseId={caseId}
                    detail={detail}
                    onInvited={onChanged}
                />
            ) : (
                <p className={MUTED_TEXT_CLASS}>
                    Only an admin of your side can invite people.
                </p>
            )}
            <section aria-labelledby="case-settings-heading">
                <h2 id="case-settings-heading" className={SECTION_HEADING_CLASS}>
                    Case settings
                </h2>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                    <dt className="text-gray-500">Kind of case</dt>
                    <dd className="break-words text-gray-900">{CASE_TYPE_LABELS[seat.case_type ?? "chips"]}</dd>
                    <dt className="text-gray-500">Where</dt>
                    <dd className="break-words text-gray-900">{seat.jurisdiction}</dd>
                    <dt className="text-gray-500">Case number</dt>
                    <dd className="break-words text-gray-900">{seat.case_number ?? "Not given"}</dd>
                    <dt className="text-gray-500">Status</dt>
                    <dd className="text-gray-900">{seat.status === "closed" ? "Closed" : "Open"}</dd>
                </dl>
            </section>
        </div>
    );
}

const OWN_SIDE = "own";
const NEW_SIDE = "new";

/** Which sides an invitation may go to: the caller's own, an empty one, or a new one. */
function inviteTargets(detail: CaseDetail): CaseSide[] {
    const occupied = new Set(detail.members.map((member) => member.side_id));
    return detail.sides.filter((side) => side.id !== detail.case.side_id && !occupied.has(side.id));
}

export function InviteForm({
    caseId,
    detail,
    onInvited,
}: {
    caseId: string;
    detail: CaseDetail;
    onInvited: () => void;
}) {
    const emptySides = useMemo(() => inviteTargets(detail), [detail]);
    const [target, setTarget] = useState<string>(OWN_SIDE);
    const [newKind, setNewKind] = useState<CaseSideKind>("agency");
    const [newLabel, setNewLabel] = useState(DEFAULT_SIDE_LABEL.agency);
    const [email, setEmail] = useState("");
    const [role, setRole] = useState<CaseRole>(ROLES_FOR_SIDE[detail.case.side_kind][0]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [sent, setSent] = useState<string | null>(null);

    const targetKind: CaseSideKind =
        target === OWN_SIDE
            ? detail.case.side_kind
            : target === NEW_SIDE
              ? newKind
              : (emptySides.find((side) => side.id === target)?.kind ?? detail.case.side_kind);
    const roles = ROLES_FOR_SIDE[targetKind];
    const effectiveRole = roles.includes(role) ? role : roles[0];

    function changeNewKind(next: CaseSideKind) {
        if (newLabel === DEFAULT_SIDE_LABEL[newKind]) setNewLabel(DEFAULT_SIDE_LABEL[next]);
        setNewKind(next);
    }

    async function submit(event: FormEvent) {
        event.preventDefault();
        setSaving(true);
        setError(null);
        setSent(null);
        const input: InviteToCaseInput = { email: email.trim(), role: effectiveRole };
        if (target === NEW_SIDE) input.new_side = { kind: newKind, label: newLabel.trim() };
        else if (target !== OWN_SIDE) input.side_id = target;
        try {
            await inviteToCase(caseId, input);
            setSent(input.email);
            setEmail("");
            onInvited();
        } catch (failure) {
            setError(userFacingApiError(failure, "Could not create the invitation."));
        } finally {
            setSaving(false);
        }
    }

    const targetOptions = [
        { value: OWN_SIDE, label: `Your side (${detail.case.side_label})` },
        ...emptySides.map((side) => ({ value: side.id, label: side.label })),
        { value: NEW_SIDE, label: "A new side" },
    ];

    return (
        <section aria-labelledby="case-invite-heading">
            <GlassCardUI>
                <form onSubmit={(event) => void submit(event)} className="space-y-4 p-4">
                    <h2 id="case-invite-heading" className="text-sm font-medium text-gray-900">
                        Invite someone
                    </h2>
                    <div className="grid grid-cols-1 gap-4 @min-[32rem]:grid-cols-2">
                        <div>
                            <FieldLabel htmlFor="invite-email">Email</FieldLabel>
                            <FormTextInput
                                id="invite-email"
                                type="email"
                                value={email}
                                onChange={(event) => setEmail(event.target.value)}
                                placeholder="name@example.com"
                                maxLength={320}
                                required
                            />
                        </div>
                        <div>
                            <FieldLabel as="p">To</FieldLabel>
                            <ModalSelect
                                id="invite-target"
                                aria-label="Invite to"
                                value={target}
                                options={targetOptions}
                                onChange={setTarget}
                            />
                        </div>
                    </div>
                    {target === NEW_SIDE ? (
                        <div className="grid grid-cols-1 gap-4 @min-[32rem]:grid-cols-2">
                            <div>
                                <FieldLabel as="p">Kind of side</FieldLabel>
                                <ModalSelect
                                    id="invite-new-kind"
                                    aria-label="Kind of side"
                                    value={newKind}
                                    options={CASE_SIDE_KINDS.map((kind) => ({
                                        value: kind,
                                        label: SIDE_KIND_LABELS[kind],
                                    }))}
                                    onChange={(value) => changeNewKind(value as CaseSideKind)}
                                />
                            </div>
                            <div>
                                <FieldLabel htmlFor="invite-new-label">Side name</FieldLabel>
                                <FormTextInput
                                    id="invite-new-label"
                                    value={newLabel}
                                    onChange={(event) => setNewLabel(event.target.value)}
                                    maxLength={80}
                                    required
                                />
                            </div>
                        </div>
                    ) : null}
                    <div className="@min-[32rem]:w-1/2 @min-[32rem]:pr-2">
                        <FieldLabel as="p">Role</FieldLabel>
                        <ModalSelect
                            id="invite-role"
                            aria-label="Role"
                            value={effectiveRole}
                            options={roles.map((value) => ({ value, label: ROLE_LABELS[value] }))}
                            onChange={(value) => setRole(value as CaseRole)}
                        />
                    </div>
                    <p className={MUTED_TEXT_CLASS}>
                        {target === OWN_SIDE
                            ? "They will see everything your side sees, including its private entries."
                            : "The first person to join a new or empty side becomes its admin."}
                    </p>
                    {error ? (
                        <p role="alert" className="text-sm text-red-600">
                            {error}
                        </p>
                    ) : null}
                    {sent ? (
                        <p role="status" className="break-all text-sm text-gray-700">
                            Invitation created for {sent}. No email is sent yet: they will
                            find it under Cases once they sign in with that address.
                        </p>
                    ) : null}
                    <div className="flex justify-end">
                        <PillButtonUI
                            tone="blue"
                            size="sm"
                            type="submit"
                            loading={saving}
                            disabled={!email.trim() || (target === NEW_SIDE && !newLabel.trim())}
                        >
                            Invite
                        </PillButtonUI>
                    </div>
                </form>
            </GlassCardUI>
        </section>
    );
}
