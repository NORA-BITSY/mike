"use client";

import { useCallback } from "react";
import Link from "next/link";
import { caseHasTab, caseTab, caseTabHref, type CaseTabId } from "@/app/lib/caseTabs";
import { CaseDocketLoad } from "./CaseDocketLoad";
import { CaseDocuments } from "./CaseDocuments";
import { CaseManifest } from "./CaseManifest";
import { CaseOverview } from "./CaseOverview";
import { CasePeople } from "./CasePeople";
import { CaseProof } from "./CaseProof";
import { CaseRequestGaps } from "./CaseRequestGaps";
import { CaseRequirements } from "./CaseRequirements";
import { CaseScores } from "./CaseScores";
import { CaseSearch } from "./CaseSearch";
import { CaseTimelinePanel } from "./CaseTimelinePanel";
import { CaseTracks } from "./CaseTracks";
import { CaseWrite } from "./CaseWrite";
import { useCaseWorkspace } from "./CaseWorkspace";

/** One tab's content inside the case workspace frame; each route under /cases/[caseId] renders one. */
export function CaseTabContent({ tab }: { tab: CaseTabId }) {
    const { caseId, detail, seat, reload, reloadSummary, openAssistant } = useCaseWorkspace();
    const sides = detail.sides;
    const sideLabel = useCallback(
        (sideId: string) => sides.find((side) => side.id === sideId)?.label ?? "Another side",
        [sides],
    );

    if (!caseHasTab(caseTab(tab), seat.case_type)) {
        return (
            <p className="text-sm text-gray-500" role="alert">
                {caseTab(tab).label} is not part of this kind of case.{" "}
                <Link href={caseTabHref(caseId, "overview")} className="text-blue-700 underline">
                    Go to the overview
                </Link>
            </p>
        );
    }

    switch (tab) {
        case "overview":
            return <CaseOverview />;
        case "add":
            return (
                <>
                    <CaseDocuments caseId={caseId} seat={seat} sides={sides} mode="add" />
                    <CaseDocketLoad caseId={caseId} seat={seat} />
                </>
            );
        case "documents":
            return <CaseDocuments caseId={caseId} seat={seat} sides={sides} mode="list" />;
        case "requests":
            return <CaseRequestGaps caseId={caseId} seat={seat} sides={sides} />;
        case "timeline":
            return (
                <>
                    <CaseTimelinePanel caseId={caseId} sideLabel={sideLabel} />
                    <CaseTracks caseId={caseId} seat={seat} sides={sides} groups={["communications"]} heading="Messages between sides" />
                </>
            );
        case "orders":
            return <CaseRequirements caseId={caseId} seat={seat} view="orders" />;
        case "todos":
            return <CaseRequirements caseId={caseId} seat={seat} view="todos" />;
        case "visits":
            return <CaseTracks caseId={caseId} seat={seat} sides={sides} groups={["visitation"]} heading="Visits and family time" />;
        case "plan":
            return (
                <CaseTracks
                    caseId={caseId}
                    seat={seat}
                    sides={sides}
                    groups={["permanency", "barriers", "assistance"]}
                    heading="Plan, barriers and help"
                />
            );
        case "missing":
            return <CaseManifest caseId={caseId} seat={seat} sides={sides} />;
        case "proof":
            return <CaseProof caseId={caseId} sideLabel={sideLabel} />;
        case "search":
            return <CaseSearch caseId={caseId} />;
        case "write":
            return <CaseWrite caseId={caseId} openAssistant={openAssistant} />;
        case "export":
            return <CaseScores caseId={caseId} />;
        case "people":
            return (
                <CasePeople
                    caseId={caseId}
                    detail={detail}
                    onChanged={() => {
                        void reload();
                        void reloadSummary();
                    }}
                />
            );
    }
}
