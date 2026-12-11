import { describe, expect, it } from "vitest";
import type { CaseBoard, CaseManifest, CaseRequestGapReport } from "@/app/lib/mikeApi";
import { countsFromSummary } from "./caseSummary";
import { nextItems } from "./CaseOverview";
import { citedSentence } from "./CaseWrite";

const requirement = (id: string, due: string | null, reached: string | null = null, status = "live") =>
    ({ id, status, reached, terms: { body: { action: `Do ${id}`, due: due ? { kind: "date", on: due } : undefined } } }) as unknown as CaseBoard["requirements"][number];

const summary = {
    board: { requirements: [requirement("a", "2026-03-14"), requirement("b", "2026-03-01", "verified"), requirement("c", null)] } as CaseBoard,
    manifest: {
        clocks: [
            { clockId: "k1", instanceKey: null, title: "Next hearing", dueOn: "2026-03-18", daysRemaining: 6, satisfied: false },
            { clockId: "k2", instanceKey: null, title: "Done", dueOn: "2026-02-01", daysRemaining: -30, satisfied: true },
        ],
        flags: [
            { key: "f1", state: "open", severity: "medium", title: "Lease copy missing page 4" },
            { key: "f2", state: "open", severity: "critical", title: "Order replaced" },
            { key: "f3", state: "resolved", severity: "high", title: "Old" },
        ],
    } as unknown as CaseManifest,
    gaps: {
        counts: { gaps: 1, no_expected_items: 0, nothing_recorded: 0, all_expected_seen: 0 },
        requests: [{ entry_id: "r1", title: "Repair requests", status: "gaps", missing: [{}] }],
    } as unknown as CaseRequestGapReport,
};

describe("what needs you next", () => {
    it("lists dated items soonest first, then requests and problems by severity, each with its tab", () => {
        const items = nextItems(summary);
        expect(items.map((item) => [item.text, item.tab])).toEqual([
            ["Do a", "todos"],
            ["Next hearing", "todos"],
            ["Repair requests: 1 item not back yet", "requests"],
            ["Order replaced", "missing"],
            ["Lease copy missing page 4", "missing"],
        ]);
    });

    it("counts only what needs action", () => {
        expect(countsFromSummary(summary)).toEqual({ missing: 2, requests: 1, todos: 2 });
        expect(countsFromSummary({ board: null, manifest: null, gaps: null })).toEqual({});
    });
});

describe("citedSentence", () => {
    it("adds the pages a point rests on, leaving out ones the reader cannot open", () => {
        const line = {
            text: "The visit on March 2 was cancelled by the agency.",
            citations: [
                { case_document_id: "d1", title: "Visit log", page: 3, note: null, usable: true },
                { case_document_id: "d2", title: null, page: 1, note: null, usable: false },
            ],
        } as unknown as Parameters<typeof citedSentence>[0];
        expect(citedSentence(line)).toBe("The visit on March 2 was cancelled by the agency. (Visit log, p. 3.)");
    });
});
