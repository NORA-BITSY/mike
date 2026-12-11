"use client";

import type { ReactNode } from "react";
import { useParams } from "next/navigation";
import { CaseWorkspace } from "@/app/components/cases/CaseWorkspace";
import { AlphaAcknowledgementGate } from "@/app/components/alpha/AlphaAcknowledgementGate";

/** The frame shared by every tab of a case; the printable report under ../report stands outside it. */
export default function CaseWorkspaceLayout({ children }: { children: ReactNode }) {
    const { caseId } = useParams<{ caseId: string }>();
    return (
        <AlphaAcknowledgementGate>
            <CaseWorkspace key={caseId} caseId={caseId}>
                {children}
            </CaseWorkspace>
        </AlphaAcknowledgementGate>
    );
}
