import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseScoreItem, CaseScoresView } from "@/app/lib/mikeApi";
import { CaseScores, percent } from "./CaseScores";

vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
    })),
);

const mocks = vi.hoisted(() => ({
    getCaseScores: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseScores: mocks.getCaseScores,
}));

function item(over: Partial<CaseScoreItem> = {}): CaseScoreItem {
    return {
        id: "agency-settled",
        title: "Agency requirements completed",
        description: "Requirements on the agency that are done.",
        measure: "requirements_settled",
        subject: "agency",
        weight: 1,
        reference: {
            source: "CFSR OSRI",
            item: "Item 12B",
            verification: { status: "unverified", method: "search", checkedOn: "2026-01-01", sources: [], note: "" },
        },
        met: 2,
        counted: 3,
        disputed: 1,
        pending: 0,
        score: 0.6667,
        basis: [
            { kind: "requirement", id: "r1", label: "Refer to parenting class", outcome: "met", note: "order; reached completed" },
            { kind: "requirement", id: "r2", label: "Arrange transport", outcome: "unmet", note: "case_plan; reached nothing" },
            { kind: "requirement", id: "r3", label: "Schedule visits", outcome: "disputed", note: null },
        ],
        by_basis: { order: { met: 2, counted: 2 }, case_plan: { met: 0, counted: 1 } },
        ...over,
    };
}

function view(over: Partial<CaseScoresView> = {}): CaseScoresView {
    return {
        case: { id: "case-1", title: "In re A.B." },
        pack: { id: "us-wi-chips", version: "0.1.0", status: "draft" },
        as_of: "2026-12-10",
        scoring: {
            as_of: "2026-12-10",
            title: "Practice scores",
            disclaimer: "These scores count the shared record against published review items.",
            items: [
                item(),
                item({
                    id: "record-docs",
                    title: "Required documents on file",
                    subject: "record",
                    measure: "documents_present",
                    reference: null,
                    met: 0,
                    counted: 0,
                    disputed: 0,
                    pending: 0,
                    score: null,
                    basis: [],
                    by_basis: null,
                }),
            ],
            subjects: [
                { subject: "agency", score: 0.6667, items_scored: 1, items_total: 1 },
                { subject: "record", score: null, items_scored: 0, items_total: 1 },
            ],
        },
        ...over,
    };
}

beforeEach(() => {
    mocks.getCaseScores.mockReset();
});

describe("percent", () => {
    it("rounds to a whole percent and names a null score", () => {
        expect(percent(0.6667)).toBe("67%");
        expect(percent(null)).toBe("Not enough on record");
    });
});

describe("CaseScores", () => {
    it("shows the disclaimer, the subject scores and each item's counts and reference", async () => {
        mocks.getCaseScores.mockResolvedValue(view());
        render(<CaseScores caseId="case-1" />);

        const note = await screen.findByRole("note", { name: "What these scores mean" });
        expect(note).toHaveTextContent("These scores count the shared record against published review items.");
        expect(note).toHaveTextContent("They are not a legal finding.");

        const subjects = screen.getByRole("list", { name: "Scores by subject" });
        expect(within(subjects).getByText("1 of 1 items scored")).toBeInTheDocument();
        expect(within(subjects).getByText("Not enough on record")).toBeInTheDocument();
        expect(within(subjects).getByText("0 of 1 items scored")).toBeInTheDocument();

        expect(screen.getByText("Standard: CFSR OSRI, Item 12B.", { exact: false })).toBeInTheDocument();
        expect(screen.getByText("Unverified.")).toBeInTheDocument();
        expect(screen.getByText("2 of 3 met. 1 disputed, 0 pending.")).toBeInTheDocument();
        const byBasis = screen.getByRole("list", { name: "Agency requirements completed by basis" });
        expect(byBasis).toHaveTextContent("Court order: 2 of 2 met");
        expect(byBasis).toHaveTextContent("Case plan: 0 of 1 met");
        expect(screen.getByText("Nothing on record for this item.")).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Report, sign-offs and downloads" })).toHaveAttribute(
            "href",
            "/cases/case-1/report?as_of=2026-12-10",
        );
        expect(mocks.getCaseScores).toHaveBeenCalledWith("case-1", undefined);
    });

    it("expands an item's basis rows", async () => {
        mocks.getCaseScores.mockResolvedValue(view());
        const user = userEvent.setup();
        render(<CaseScores caseId="case-1" />);

        const toggle = await screen.findByRole("button", { name: "Show what was counted (3)" });
        expect(screen.queryByText("Arrange transport")).not.toBeInTheDocument();
        await user.click(toggle);

        const rows = screen.getByRole("list", { name: "What Agency requirements completed counted" });
        expect(within(rows).getAllByRole("listitem")).toHaveLength(3);
        expect(rows).toHaveTextContent("Arrange transport · Not met · case_plan; reached nothing");
        expect(rows).toHaveTextContent("Schedule visits · Disputed");
        await user.click(screen.getByRole("button", { name: "Hide what was counted" }));
        expect(screen.queryByText("Arrange transport")).not.toBeInTheDocument();
    });

    it("says so when the case has no scoring", async () => {
        mocks.getCaseScores.mockResolvedValue(view({ pack: null, scoring: null }));
        render(<CaseScores caseId="case-1" />);
        expect(
            await screen.findByText("No jurisdiction pack covers this case, so there are no scores."),
        ).toBeInTheDocument();
        expect(screen.queryByRole("note")).not.toBeInTheDocument();
    });

    it("reloads for another date", async () => {
        mocks.getCaseScores.mockResolvedValue(view());
        const user = userEvent.setup();
        render(<CaseScores caseId="case-1" />);
        const input = await screen.findByLabelText("As of");
        await screen.findByRole("note");
        await user.clear(input);
        await user.type(input, "2026-06-30");
        await user.click(screen.getByRole("button", { name: "Show" }));
        expect(mocks.getCaseScores).toHaveBeenLastCalledWith("case-1", "2026-06-30");
    });
});
