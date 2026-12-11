import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseSearchView } from "@/app/lib/mikeApi";
import { CaseSearch, coverageNote, pageLabel, snippetParts } from "./CaseSearch";

const mocks = vi.hoisted(() => ({
    searchCaseDocuments: vi.fn(),
    getCaseDocumentFile: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    searchCaseDocuments: mocks.searchCaseDocuments,
    getCaseDocumentFile: mocks.getCaseDocumentFile,
}));

function view(over: Partial<CaseSearchView> = {}): CaseSearchView {
    return {
        query: "visits",
        mode: "keyword",
        coverage: { visible: 3, indexed: 3, embedded: 0, no_text: 0, failed: 0 },
        results: [
            {
                case_document_id: "doc-1",
                title: "Visitation order",
                filed_on: "2026-01-05",
                page: 4,
                page_end: 4,
                snippet: "the court ordered supervised <<visits>> weekly",
                matched: ["words"],
                score: 0.016,
            },
        ],
        ...over,
    };
}

afterEach(() => vi.clearAllMocks());

describe("CaseSearch helpers", () => {
    it("splits a snippet into plain text and matched words", () => {
        expect(snippetParts("a <<b>> c <<d>>")).toEqual([
            { text: "a ", match: false },
            { text: "b", match: true },
            { text: " c ", match: false },
            { text: "d", match: true },
        ]);
    });

    it("labels one page or a range", () => {
        expect(pageLabel({ page: 2, page_end: 2 })).toBe("Page 2");
        expect(pageLabel({ page: 2, page_end: 3 })).toBe("Pages 2–3");
    });

    it("says how many documents are not searchable yet", () => {
        expect(coverageNote(view())).toBeNull();
        expect(coverageNote(view({ coverage: { visible: 5, indexed: 3, embedded: 0, no_text: 1, failed: 0 } }))).toMatch(
            /^2 of 5 documents are not searchable yet/,
        );
    });
});

describe("CaseSearch", () => {
    it("searches the case and shows each result with its page", async () => {
        mocks.searchCaseDocuments.mockResolvedValue(view());
        render(<CaseSearch caseId="case-1" />);
        await userEvent.type(screen.getByRole("searchbox", { name: "Search words" }), "visits");
        await userEvent.click(screen.getByRole("button", { name: "Search" }));
        expect(mocks.searchCaseDocuments).toHaveBeenCalledWith("case-1", "visits");
        const result = await screen.findByRole("button", { name: /Visitation order/ });
        expect(within(result).getByText("Page 4")).toBeTruthy();
        expect(within(result).getByText("visits").tagName).toBe("MARK");
        expect(screen.getByText(/Matching your exact words/)).toBeTruthy();
    });

    it("opens the document at the cited page", async () => {
        mocks.searchCaseDocuments.mockResolvedValue(view());
        mocks.getCaseDocumentFile.mockResolvedValue({ blob: new Blob(["%PDF"]), filename: "x.pdf" });
        const tab = { location: { href: "" }, close: vi.fn() };
        vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
        URL.createObjectURL = vi.fn(() => "blob:abc");
        URL.revokeObjectURL = vi.fn();
        render(<CaseSearch caseId="case-1" />);
        await userEvent.type(screen.getByRole("searchbox"), "visits");
        await userEvent.click(screen.getByRole("button", { name: "Search" }));
        await userEvent.click(await screen.findByRole("button", { name: /Visitation order/ }));
        expect(mocks.getCaseDocumentFile).toHaveBeenCalledWith("case-1", "doc-1", "original");
        expect(tab.location.href).toBe("blob:abc#page=4");
    });

    it("says when nothing was found and when the meaning model took part", async () => {
        mocks.searchCaseDocuments.mockResolvedValue(view({ results: [], mode: "hybrid" }));
        render(<CaseSearch caseId="case-1" />);
        await userEvent.type(screen.getByRole("searchbox"), "visits");
        await userEvent.click(screen.getByRole("button", { name: "Search" }));
        expect(await screen.findByText(/Nothing found for “visits”/)).toBeTruthy();
        expect(screen.getByText(/say the same thing differently/)).toBeTruthy();
    });

    it("shows a plain error when search fails", async () => {
        mocks.searchCaseDocuments.mockRejectedValue(new Error("boom"));
        render(<CaseSearch caseId="case-1" />);
        await userEvent.type(screen.getByRole("searchbox"), "visits");
        await userEvent.click(screen.getByRole("button", { name: "Search" }));
        expect((await screen.findByRole("alert")).textContent).not.toContain("boom");
    });
});
