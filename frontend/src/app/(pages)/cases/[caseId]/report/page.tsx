"use client";

import { Suspense } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { PageHeader } from "@/app/components/shared/PageHeader";
import { PageSheet } from "@/app/components/shared/PageSheet";
import { CaseReport } from "@/app/components/cases/CaseReport";
import { AlphaAcknowledgementGate } from "@/app/components/alpha/AlphaAcknowledgementGate";

function ReportPage() {
    const { caseId } = useParams<{ caseId: string }>();
    const router = useRouter();
    const asOf = useSearchParams().get("as_of") ?? undefined;
    return (
        <PageSheet className="print:m-0 print:overflow-visible print:rounded-none print:shadow-none print:bg-white">
            <div className="shrink-0 print:hidden">
                <PageHeader
                    shrink
                    breadcrumbs={[
                        { label: "My cases", onClick: () => router.push("/cases") },
                        { label: "Case", onClick: () => router.push(`/cases/${encodeURIComponent(caseId)}/export`) },
                        { label: "Report" },
                    ]}
                />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-2 md:px-6 print:overflow-visible print:p-0">
                <div className="mx-auto max-w-4xl print:max-w-none">
                    <CaseReport key={`${caseId}:${asOf ?? ""}`} caseId={caseId} initialAsOf={asOf} />
                </div>
            </div>
        </PageSheet>
    );
}

export default function CaseReportPage() {
    return (
        <Suspense fallback={null}>
            <AlphaAcknowledgementGate>
                <ReportPage />
            </AlphaAcknowledgementGate>
        </Suspense>
    );
}
