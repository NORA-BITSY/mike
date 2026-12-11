"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { FieldLabel, FormTextInput } from "@/app/components/ui/form-field";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import {
    addCaseParty,
    listCaseParties,
    removeCaseParty,
    setCaseSideRole,
    type CaseMember,
    type CaseMembership,
    type CaseParties as CasePartiesView,
    type CaseSide,
    type PartyEntity,
    type PartyRole,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import {
    PARTY_ENTITY_LABELS,
    PARTY_ROLE_LABELS,
    PARTY_ROLES,
    SIDE_KIND_LABELS,
} from "./caseLabels";

const SECTION_HEADING_CLASS = "mb-3 text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";
const ENTITIES: PartyEntity[] = ["person", "organization", "government"];

/** What the side is in the proceeding, or its kind when no role was set. */
export function sideRoleLabel(side: Pick<CaseSide, "kind" | "party_role">): string {
    return side.party_role ? PARTY_ROLE_LABELS[side.party_role] : SIDE_KIND_LABELS[side.kind];
}

/**
 * The people and organizations in a case, on each side, whether or not they
 * have an account. Everyone on the case reads the list; a side names its own
 * parties, and anyone on the case may name the parties of a side nobody has
 * joined yet (an opponent who is not on NORA). The database holds that rule;
 * this component only avoids offering what it will refuse.
 */
export function CaseParties({
    caseId,
    seat,
    sides,
    members,
    onSidesChanged,
}: {
    caseId: string;
    seat: CaseMembership;
    sides: CaseSide[];
    members: CaseMember[];
    onSidesChanged: () => void;
}) {
    const [view, setView] = useState<CasePartiesView | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [sideId, setSideId] = useState(seat.side_id);
    const [name, setName] = useState("");
    const [entity, setEntity] = useState<PartyEntity>("person");

    const load = useCallback(async () => {
        setLoadError(null);
        try {
            setView(await listCaseParties(caseId));
        } catch (failure) {
            setLoadError(userFacingApiError(failure, "Could not load the parties."));
        }
    }, [caseId]);

    useEffect(() => {
        void load();
    }, [load]);

    const writable = (side: CaseSide) =>
        side.id === seat.side_id || !members.some((member) => member.side_id === side.id);
    const writableSides = sides.filter(writable);
    const roleOptions: PartyRole[] = view
        ? [...view.suggested_roles, ...PARTY_ROLES.filter((role) => !view.suggested_roles.includes(role))]
        : PARTY_ROLES;

    async function add(event: FormEvent) {
        event.preventDefault();
        if (!name.trim()) return;
        setBusy("add");
        setError(null);
        try {
            await addCaseParty(caseId, { side_id: sideId, name: name.trim(), entity });
            setName("");
            await load();
        } catch (failure) {
            setError(userFacingApiError(failure, "Could not add that party."));
        } finally {
            setBusy(null);
        }
    }

    async function remove(partyId: string) {
        setBusy(partyId);
        setError(null);
        try {
            await removeCaseParty(caseId, partyId);
            await load();
        } catch (failure) {
            setError(userFacingApiError(failure, "Could not remove that party."));
        } finally {
            setBusy(null);
        }
    }

    async function setRole(side: CaseSide, role: string) {
        setBusy(`role-${side.id}`);
        setError(null);
        try {
            await setCaseSideRole(caseId, side.id, (role || null) as PartyRole | null);
            onSidesChanged();
        } catch (failure) {
            setError(userFacingApiError(failure, "Could not change that side's role."));
        } finally {
            setBusy(null);
        }
    }

    return (
        <section aria-labelledby="case-parties-heading">
            <h2 id="case-parties-heading" className={SECTION_HEADING_CLASS}>
                Parties
            </h2>
            <p className={`mb-3 ${MUTED_TEXT_CLASS}`}>
                Name everyone in the case, including people and organizations who are not on NORA One.
                Everyone on the case can see these names.
            </p>
            {loadError ? (
                <GlassCardUI>
                    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <p role="alert" className="min-w-0 flex-1 text-sm text-red-600">
                            {loadError}
                        </p>
                        <PillButtonUI tone="white" size="sm" onClick={() => void load()}>
                            Try again
                        </PillButtonUI>
                    </div>
                </GlassCardUI>
            ) : !view ? (
                <div className="space-y-2" aria-busy="true">
                    <span className="block h-4 w-40 max-w-full animate-pulse rounded bg-gray-200" />
                    <span className="block h-4 w-56 max-w-full animate-pulse rounded bg-gray-200" />
                </div>
            ) : (
                <div className="space-y-3">
                    <ul className="grid grid-cols-1 gap-3 @min-[36rem]:grid-cols-2">
                        {sides.map((side) => {
                            const parties = view.parties.filter((party) => party.side_id === side.id);
                            const canWrite = writable(side);
                            return (
                                <li key={side.id}>
                                    <GlassCardUI>
                                        <div className="space-y-2 px-4 py-3">
                                            <p className="break-words text-sm font-medium text-gray-900">
                                                {side.label}
                                            </p>
                                            {canWrite ? (
                                                <ModalSelect
                                                    id={`side-role-${side.id}`}
                                                    aria-label={`Role of ${side.label}`}
                                                    value={side.party_role ?? ""}
                                                    placeholder={`Role: ${SIDE_KIND_LABELS[side.kind]}`}
                                                    disabled={busy === `role-${side.id}`}
                                                    options={roleOptions.map((role) => ({
                                                        value: role,
                                                        label: PARTY_ROLE_LABELS[role],
                                                    }))}
                                                    onChange={(value) => void setRole(side, value)}
                                                />
                                            ) : (
                                                <p className={MUTED_TEXT_CLASS}>{sideRoleLabel(side)}</p>
                                            )}
                                            {parties.length === 0 ? (
                                                <p className={MUTED_TEXT_CLASS}>No parties named yet.</p>
                                            ) : (
                                                <ul className="space-y-1.5" aria-label={`Parties of ${side.label}`}>
                                                    {parties.map((party) => (
                                                        <li
                                                            key={party.id}
                                                            className="flex flex-wrap items-center gap-2 text-sm text-gray-700"
                                                        >
                                                            <span className="min-w-0 flex-1 basis-40 break-words">
                                                                {party.name}
                                                                <span className="block text-gray-500">
                                                                    {PARTY_ENTITY_LABELS[party.entity]}
                                                                    {party.party_role
                                                                        ? ` · ${PARTY_ROLE_LABELS[party.party_role]}`
                                                                        : ""}
                                                                </span>
                                                            </span>
                                                            {canWrite ? (
                                                                <PillButtonUI
                                                                    tone="white"
                                                                    size="xs"
                                                                    loading={busy === party.id}
                                                                    aria-label={`Remove ${party.name}`}
                                                                    onClick={() => void remove(party.id)}
                                                                >
                                                                    Remove
                                                                </PillButtonUI>
                                                            ) : null}
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                                        </div>
                                    </GlassCardUI>
                                </li>
                            );
                        })}
                    </ul>

                    <GlassCardUI>
                        <form
                            onSubmit={(event) => void add(event)}
                            className="grid grid-cols-1 gap-3 p-4 @min-[36rem]:grid-cols-3"
                            aria-labelledby="add-party-heading"
                        >
                            <h3 id="add-party-heading" className="text-sm font-medium text-gray-900 @min-[36rem]:col-span-3">
                                Add a party
                            </h3>
                            <div>
                                <FieldLabel htmlFor="party-name">Name</FieldLabel>
                                <FormTextInput
                                    id="party-name"
                                    value={name}
                                    onChange={(event) => setName(event.target.value)}
                                    placeholder="Sample Holdings LLC"
                                    maxLength={200}
                                    required
                                />
                            </div>
                            <div>
                                <FieldLabel as="p" id="party-side-label">On the side of</FieldLabel>
                                <ModalSelect
                                    id="party-side"
                                    aria-label="On the side of"
                                    value={sideId}
                                    options={writableSides.map((side) => ({ value: side.id, label: side.label }))}
                                    onChange={setSideId}
                                />
                            </div>
                            <div>
                                <FieldLabel as="p" id="party-entity-label">Is a</FieldLabel>
                                <ModalSelect
                                    id="party-entity"
                                    aria-label="Is a"
                                    value={entity}
                                    options={ENTITIES.map((value) => ({ value, label: PARTY_ENTITY_LABELS[value] }))}
                                    onChange={(value) => setEntity(value as PartyEntity)}
                                />
                            </div>
                            {error ? (
                                <p role="alert" className="text-sm text-red-600 @min-[36rem]:col-span-3">
                                    {error}
                                </p>
                            ) : null}
                            <div className="flex justify-end @min-[36rem]:col-span-3">
                                <PillButtonUI type="submit" tone="blue" size="sm" loading={busy === "add"} disabled={!name.trim()}>
                                    Add party
                                </PillButtonUI>
                            </div>
                        </form>
                    </GlassCardUI>
                </div>
            )}
        </section>
    );
}
