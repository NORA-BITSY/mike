import type { CaseBoard, CaseManifest, CaseRequestGapReport } from "@/app/lib/mikeApi";
import type { CaseTabId } from "@/app/lib/caseTabs";

/**
 * What needs attention on a case, counted once for the tab rail and the
 * Overview. Each part is a hint: if one call fails the rest still show, and a
 * tab simply shows no number.
 */
export interface CaseSummary {
    board: CaseBoard | null;
    manifest: CaseManifest | null;
    gaps: CaseRequestGapReport | null;
}

export type CaseCounts = Partial<Record<CaseTabId, number>>;

/** A tab shows a number only when something needs action, never a total for its own sake. */
export function countsFromSummary(summary: CaseSummary | null): CaseCounts {
    if (!summary) return {};
    const counts: CaseCounts = {};
    const openFlags = summary.manifest?.flags.filter((flag) => flag.state === "open").length ?? 0;
    if (openFlags) counts.missing = openFlags;
    const gaps = summary.gaps?.counts.gaps ?? 0;
    if (gaps) counts.requests = gaps;
    const todos = openTodos(summary.board).length;
    if (todos) counts.todos = todos;
    return counts;
}

export function openTodos(board: CaseBoard | null): CaseBoard["requirements"] {
    return (board?.requirements ?? []).filter(
        (requirement) =>
            requirement.status === "live" && requirement.reached !== "completed" && requirement.reached !== "verified",
    );
}
