"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GlassCardUI, PillButtonUI } from "@mike/ui";
import { PageHeader } from "@/app/components/shared/PageHeader";
import { PageSheet } from "@/app/components/shared/PageSheet";
import { PAGE_HEADER_TITLE_CLASS } from "@/app/components/shared/pageHeaderStyles";
import { FieldLabel, FormTextInput } from "@/app/components/ui/form-field";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import {
    createPackDraft,
    listJurisdictionPacks,
    listPackDrafts,
    type JurisdictionPackSummary,
    type PackDraft,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";

const SECTION_HEADING_CLASS = "mb-3 text-sm font-medium text-gray-900";
const MUTED_TEXT_CLASS = "text-sm text-gray-500";

/** "0.1.0" -> "0.2.0": the usual next version of a pack. */
export function nextMinorVersion(version: string): string {
    const [major, minor] = version.split(".").map(Number);
    if (!Number.isFinite(major) || !Number.isFinite(minor)) return "";
    return `${major}.${minor + 1}.0`;
}

/**
 * The bundled jurisdiction packs and the caller's drafts of their next
 * versions. Bundled versions never change here; a draft is exported and
 * shipped as a new version through a pull request.
 */
export function PacksOverview() {
    const router = useRouter();
    const [packs, setPacks] = useState<JurisdictionPackSummary[] | null>(null);
    const [drafts, setDrafts] = useState<PackDraft[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [createOpen, setCreateOpen] = useState(false);

    const load = useCallback(async () => {
        const [packList, draftList] = await Promise.allSettled([listJurisdictionPacks(), listPackDrafts()]);
        if (packList.status === "fulfilled" && draftList.status === "fulfilled") {
            setPacks(packList.value);
            setDrafts(draftList.value);
            setLoadError(null);
        } else {
            const reason = packList.status === "rejected" ? packList.reason : (draftList as PromiseRejectedResult).reason;
            setPacks([]);
            setLoadError(userFacingApiError(reason, "Could not load the jurisdiction packs."));
        }
    }, []);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the packs and drafts; state is set only after the request settles
        void load();
    }, [load]);

    const loading = packs === null;

    return (
        <PageSheet>
            <PageHeader
                loading={loading}
                actions={packs && packs.length > 0 ? [{ type: "new", onClick: () => setCreateOpen(true), title: "New draft" }] : []}
            >
                <h1 className={`${PAGE_HEADER_TITLE_CLASS} text-gray-900`}>Jurisdiction packs</h1>
            </PageHeader>
            <div className="@container min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-2 md:px-6">
                <div className="mx-auto max-w-3xl space-y-8">
                    <p className={MUTED_TEXT_CLASS}>
                        A case always runs on a bundled pack version. Drafts are yours alone: edit one, preview it on a
                        case you are on, then export it as the next version for review.
                    </p>
                    {loadError ? (
                        <p className="text-sm text-red-700" role="alert">
                            {loadError}{" "}
                            <button type="button" className="underline" onClick={() => void load()}>
                                Retry
                            </button>
                        </p>
                    ) : null}
                    {createOpen && packs ? (
                        <NewDraftForm
                            packs={packs}
                            onCancel={() => setCreateOpen(false)}
                            onCreated={(draft) => router.push(`/jurisdiction-packs/drafts/${draft.id}`)}
                        />
                    ) : null}

                    <section aria-labelledby="packs-drafts-heading">
                        <h2 id="packs-drafts-heading" className={SECTION_HEADING_CLASS}>
                            Your drafts
                        </h2>
                        {loading ? (
                            <div className="h-14 animate-pulse rounded-xl bg-gray-100" />
                        ) : drafts.length === 0 ? (
                            <p className={MUTED_TEXT_CLASS}>No drafts yet.</p>
                        ) : (
                            <ul className="space-y-2">
                                {drafts.map((draft) => (
                                    <li key={draft.id}>
                                        <GlassCardUI>
                                            <Link
                                                href={`/jurisdiction-packs/drafts/${draft.id}`}
                                                className="block rounded-xl px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                                            >
                                                <p className="break-words text-sm font-medium text-gray-900">
                                                    {draft.pack_id} {draft.base_version} → {draft.version}
                                                </p>
                                                {draft.note ? <p className="break-words text-sm text-gray-700">{draft.note}</p> : null}
                                                <p className={MUTED_TEXT_CLASS}>Started {draft.created_at.slice(0, 10)}</p>
                                            </Link>
                                        </GlassCardUI>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>

                    <section aria-labelledby="packs-bundled-heading">
                        <h2 id="packs-bundled-heading" className={SECTION_HEADING_CLASS}>
                            Bundled packs
                        </h2>
                        {loading ? (
                            <div className="h-14 animate-pulse rounded-xl bg-gray-100" />
                        ) : (
                            <ul className="space-y-1">
                                {(packs ?? []).map((pack) => (
                                    <li key={`${pack.id}@${pack.version}`} className="text-sm text-gray-700">
                                        {pack.id} {pack.version} <span className="text-gray-500">({pack.status})</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                </div>
            </div>
        </PageSheet>
    );
}

function NewDraftForm({
    packs,
    onCancel,
    onCreated,
}: {
    packs: JurisdictionPackSummary[];
    onCancel: () => void;
    onCreated: (draft: PackDraft) => void;
}) {
    const options = useMemo(() => packs.map((p) => ({ value: `${p.id}@${p.version}`, label: `${p.id} ${p.version}` })), [packs]);
    const [base, setBase] = useState(options[0]?.value ?? "");
    const baseVersion = base.split("@")[1] ?? "";
    const [version, setVersion] = useState(nextMinorVersion(baseVersion));
    const [note, setNote] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit(event: FormEvent) {
        event.preventDefault();
        const [packId, from] = base.split("@");
        setSaving(true);
        setError(null);
        try {
            onCreated(await createPackDraft({ pack_id: packId, base_version: from, version: version.trim(), note: note.trim() }));
        } catch (err) {
            setError(userFacingApiError(err, "Could not start the draft."));
            setSaving(false);
        }
    }

    return (
        <GlassCardUI>
            <form className="space-y-4 px-4 py-4" onSubmit={(event) => void submit(event)}>
                <div>
                    <FieldLabel as="p">Start from</FieldLabel>
                    <ModalSelect
                        id="pack-draft-base"
                        aria-label="Start from"
                        value={base}
                        options={options}
                        onChange={(value) => {
                            setBase(value);
                            setVersion(nextMinorVersion(value.split("@")[1] ?? ""));
                        }}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="pack-draft-version">New version</FieldLabel>
                    <FormTextInput
                        id="pack-draft-version"
                        value={version}
                        onChange={(event) => setVersion(event.target.value)}
                        placeholder="0.2.0"
                        required
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="pack-draft-note">What this version is for</FieldLabel>
                    <FormTextInput
                        id="pack-draft-note"
                        value={note}
                        maxLength={2000}
                        onChange={(event) => setNote(event.target.value)}
                    />
                </div>
                {error ? (
                    <p className="text-sm text-red-700" role="alert">
                        {error}
                    </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                    <PillButtonUI tone="black" size="sm" type="submit" disabled={saving || !version.trim()}>
                        Start draft
                    </PillButtonUI>
                    <PillButtonUI tone="white" size="sm" type="button" onClick={onCancel}>
                        Cancel
                    </PillButtonUI>
                </div>
            </form>
        </GlassCardUI>
    );
}
