"use client";

import { useParams } from "next/navigation";
import { CaseWorkspace } from "@/app/components/cases/CaseWorkspace";

export default function CasePage() {
    const { caseId } = useParams<{ caseId: string }>();
    return <CaseWorkspace key={caseId} caseId={caseId} />;
}
