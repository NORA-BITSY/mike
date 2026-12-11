import { LIQUID_FLOAT_PANEL_SURFACE_CLASS } from "@/app/components/ui/liquid-surface";
import { cn } from "@/app/lib/utils";

/**
 * The case page's sections, grouped by where a case is in its life: gather the
 * papers, understand what they say and require, check what is missing, act on
 * it. Each id is the wrapper CaseWorkspace puts around that stage's sections.
 */
export const CASE_STAGE_ANCHORS = {
    gather: "case-stage-gather",
    understand: "case-stage-understand",
    check: "case-stage-check",
    act: "case-stage-act",
    people: "case-stage-people",
} as const;

type CaseStage = keyof typeof CASE_STAGE_ANCHORS;

const STAGES: { stage: CaseStage; label: string; holds: string }[] = [
    { stage: "gather", label: "Gather", holds: "Documents, court docket, records requests" },
    { stage: "understand", label: "Understand", holds: "Court orders, to-dos and case tracking" },
    { stage: "check", label: "Check", holds: "What's missing" },
    { stage: "act", label: "Act", holds: "Scores and report" },
    { stage: "people", label: "People", holds: "Who is on this case, invitations" },
];

/** A row of links to each stage of the case page; it stays in view while the page scrolls. */
export function CaseJumpBar() {
    return (
        <nav
            aria-label="Case sections"
            className={cn("sticky top-0 z-10 px-2 py-1.5", LIQUID_FLOAT_PANEL_SURFACE_CLASS)}
        >
            <ul className="flex flex-wrap gap-1">
                {STAGES.map(({ stage, label, holds }) => (
                    <li key={stage}>
                        <a
                            href={`#${CASE_STAGE_ANCHORS[stage]}`}
                            title={holds}
                            className="block rounded-full px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                        >
                            {label}
                        </a>
                    </li>
                ))}
            </ul>
        </nav>
    );
}
