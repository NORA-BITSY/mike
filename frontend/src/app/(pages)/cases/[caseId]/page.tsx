"use client";

import { useParams } from "next/navigation";
import { CaseWorkspace } from "@/app/components/cases/CaseWorkspace";
import { AlphaAcknowledgementGate } from "@/app/components/alpha/AlphaAcknowledgementGate";

export default function CasePage() {
    const { caseId } = useParams<{ caseId: string }>();
    return (
        <AlphaAcknowledgementGate>
            <CaseWorkspace key={caseId} caseId={caseId} />
        </AlphaAcknowledgementGate>
    );
}
