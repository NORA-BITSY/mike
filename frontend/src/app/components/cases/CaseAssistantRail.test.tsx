import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CaseAssistantRail } from "./CaseAssistantRail";

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    searchCaseDocuments: vi.fn(),
    listCaseDocuments: vi.fn(),
    getCaseDocumentFile: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    searchCaseDocuments: mocks.searchCaseDocuments,
    listCaseDocuments: mocks.listCaseDocuments,
    getCaseDocumentFile: mocks.getCaseDocumentFile,
}));

describe("CaseAssistantRail", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("starts by saying what it can do, and that it is not legal advice", () => {
        render(<CaseAssistantRail caseId="case-1" />);
        expect(screen.getByRole("heading", { name: "Case assistant" })).toBeTruthy();
        expect(screen.getByText(/NORA models are not connected yet/)).toBeTruthy();
        expect(screen.getByText(/Not legal advice/)).toBeTruthy();
    });

    it("searches and opens a result at its page from a click", async () => {
        mocks.searchCaseDocuments.mockResolvedValue({
            query: "visit",
            mode: "keyword",
            results: [
                {
                    case_document_id: "d1",
                    title: "Sample Order",
                    filed_on: null,
                    page: 3,
                    page_end: 3,
                    snippet: "<<visit>>",
                    matched: ["words"],
                    score: 1,
                },
            ],
            coverage: { visible: 1, indexed: 1, embedded: 0, no_text: 0, failed: 0 },
        });
        mocks.getCaseDocumentFile.mockResolvedValue({ blob: new Blob(["%PDF"]), filename: "a.pdf" });
        const tab = { location: { href: "" }, close: vi.fn() };
        vi.stubGlobal("open", vi.fn(() => tab));
        URL.createObjectURL = vi.fn(() => "blob:x");

        render(<CaseAssistantRail caseId="case-1" />);
        await userEvent.type(screen.getByLabelText("Ask the case assistant"), "search for visit{Enter}");
        expect(mocks.searchCaseDocuments).toHaveBeenCalledWith("case-1", "visit", 20);

        await userEvent.click(await screen.findByRole("button", { name: /Sample Order, page 3/ }));
        expect(mocks.getCaseDocumentFile).toHaveBeenCalledWith("case-1", "d1", "original");
        expect(tab.location.href).toBe("blob:x#page=3");
    });

    it("routes to pages it cannot scroll to", async () => {
        render(<CaseAssistantRail caseId="case-1" />);
        await userEvent.type(screen.getByLabelText("Ask the case assistant"), "go to report{Enter}");
        expect(mocks.push).toHaveBeenCalledWith("/cases/case-1/report");
    });

    it("scrolls to a section on the case page", async () => {
        const heading = document.createElement("h2");
        heading.id = "case-scores-heading";
        heading.scrollIntoView = vi.fn();
        document.body.appendChild(heading);
        render(<CaseAssistantRail caseId="case-1" />);
        await userEvent.type(screen.getByLabelText("Ask the case assistant"), "scores{Enter}");
        expect(heading.scrollIntoView).toHaveBeenCalled();
        expect(document.activeElement).toBe(heading);
        heading.remove();
    });
});
