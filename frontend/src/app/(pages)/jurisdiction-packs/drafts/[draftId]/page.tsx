"use client";

import { useParams } from "next/navigation";
import { PackDraftEditor } from "@/app/components/packs/PackDraftEditor";

export default function PackDraftPage() {
    const { draftId } = useParams<{ draftId: string }>();
    return <PackDraftEditor key={draftId} draftId={draftId} />;
}
