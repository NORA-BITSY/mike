import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CaseAssistantRail } from "./CaseAssistantRail";

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    searchCaseDocuments: vi.fn(),
    listCaseDocuments: vi.fn(),
    getCaseDocumentFile: vi.fn(),
    getCaseAssistant: vi.fn(),
    sendCaseAssistantTurn: vi.fn(),
    decideCaseAssistantProposal: vi.fn(),
    adoptCaseProposal: vi.fn(),
    inviteToCase: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    searchCaseDocuments: mocks.searchCaseDocuments,
    listCaseDocuments: mocks.listCaseDocuments,
    getCaseDocumentFile: mocks.getCaseDocumentFile,
    getCaseAssistant: mocks.getCaseAssistant,
    sendCaseAssistantTurn: mocks.sendCaseAssistantTurn,
    decideCaseAssistantProposal: mocks.decideCaseAssistantProposal,
    adoptCaseProposal: mocks.adoptCaseProposal,
    inviteToCase: mocks.inviteToCase,
}));

describe("CaseAssistantRail", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // A server without the assistant (or without a model) leaves the rail in command mode.
        mocks.getCaseAssistant.mockRejectedValue(new Error("not here"));
        mocks.listCaseDocuments.mockResolvedValue([]);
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

    describe("with a NORA model", () => {
        beforeEach(() => {
            mocks.getCaseAssistant.mockResolvedValue({ mode: "model", model: "nora-quick", turns_left: 40, messages: [] });
            mocks.listCaseDocuments.mockResolvedValue([{ id: "d1", title: "Sample Order" }]);
        });

        it("shows cited answers and confirms a proposal through the ordinary case call", async () => {
            mocks.sendCaseAssistantTurn.mockResolvedValue({
                mode: "model",
                model: "nora-quick",
                turns_left: 39,
                person: { id: "m1", role: "person", created_at: "t", text: "adopt it" },
                assistant: {
                    id: "m2",
                    role: "assistant",
                    created_at: "t",
                    blocks: [
                        { kind: "fact", text: "The order sets a hearing.", cites: [{ case_document_id: "d1", page: 2 }] },
                        { kind: "fact", text: "Something unsourced.", cites: [], unsupported: true },
                    ],
                    effects: [],
                    proposals: [{ id: "p1", action_id: "adopt_proposal", params: { entry_id: "e1" }, status: "proposed" }],
                },
            });
            mocks.adoptCaseProposal.mockResolvedValue({ entry_id: "e2" });
            mocks.decideCaseAssistantProposal.mockResolvedValue({ id: "p1", status: "confirmed" });

            render(<CaseAssistantRail caseId="case-1" />);
            expect(await screen.findByText(/Only you see this conversation. 40 turns left today./)).toBeTruthy();
            await userEvent.type(screen.getByLabelText("Ask the case assistant"), "adopt it{Enter}");

            expect(await screen.findByRole("button", { name: /Sample Order, page 2/ })).toBeTruthy();
            expect(screen.getByText("No source in the record for this.")).toBeTruthy();
            expect(mocks.adoptCaseProposal).not.toHaveBeenCalled();

            await userEvent.click(screen.getByRole("button", { name: "Confirm" }));
            expect(mocks.adoptCaseProposal).toHaveBeenCalledWith("case-1", "e1");
            expect(mocks.decideCaseAssistantProposal).toHaveBeenCalledWith("case-1", "p1", "confirmed");
            expect(await screen.findByText("Done. Recorded on the case.")).toBeTruthy();
        });

        it("does not mark a proposal confirmed when the change fails", async () => {
            mocks.sendCaseAssistantTurn.mockResolvedValue({
                mode: "model",
                model: "nora-quick",
                turns_left: 39,
                person: { id: "m1", role: "person", created_at: "t", text: "x" },
                assistant: {
                    id: "m2",
                    role: "assistant",
                    created_at: "t",
                    blocks: [],
                    effects: [],
                    proposals: [{ id: "p1", action_id: "adopt_proposal", params: { entry_id: "e1" }, status: "proposed" }],
                },
            });
            mocks.adoptCaseProposal.mockRejectedValue(new Error("nope"));
            render(<CaseAssistantRail caseId="case-1" />);
            await screen.findByText(/Only you see this conversation/);
            await userEvent.type(screen.getByLabelText("Ask the case assistant"), "x{Enter}");
            await userEvent.click(await screen.findByRole("button", { name: "Confirm" }));
            expect(mocks.decideCaseAssistantProposal).not.toHaveBeenCalled();
            expect(await screen.findByRole("alert")).toBeTruthy();
        });

        it("sends only after the person types the confirm word, and only once", async () => {
            mocks.sendCaseAssistantTurn.mockResolvedValue({
                mode: "model",
                model: "nora-quick",
                turns_left: 39,
                person: { id: "m1", role: "person", created_at: "t", text: "invite sam@example.org as counsel" },
                assistant: {
                    id: "m2",
                    role: "assistant",
                    created_at: "t",
                    blocks: [],
                    effects: [],
                    proposals: [
                        {
                            id: "p1",
                            action_id: "invite_member",
                            params: { email: "sam@example.org", role: "counsel" },
                            status: "proposed",
                        },
                    ],
                },
            });
            mocks.inviteToCase.mockResolvedValue({ id: "i1" });
            mocks.decideCaseAssistantProposal.mockResolvedValue({ id: "p1", status: "confirmed" });
            render(<CaseAssistantRail caseId="case-1" />);
            await screen.findByText(/Only you see this conversation/);
            await userEvent.type(screen.getByLabelText("Ask the case assistant"), "invite{Enter}");

            expect(await screen.findByText(/An email goes to sam@example.org/)).toBeTruthy();
            const send = screen.getByRole("button", { name: "Confirm and send" });
            expect((send as HTMLButtonElement).disabled).toBe(true);
            await userEvent.type(screen.getByLabelText(/to confirm/), "yes");
            expect((send as HTMLButtonElement).disabled).toBe(true);
            await userEvent.clear(screen.getByLabelText(/to confirm/));
            await userEvent.type(screen.getByLabelText(/to confirm/), "Invite");
            await userEvent.dblClick(send);

            expect(mocks.inviteToCase).toHaveBeenCalledTimes(1);
            expect(mocks.inviteToCase).toHaveBeenCalledWith("case-1", { email: "sam@example.org", role: "counsel" });
            expect(mocks.decideCaseAssistantProposal).toHaveBeenCalledWith("case-1", "p1", "confirmed", "Invite");
            expect(await screen.findByText("Done.")).toBeTruthy();
        });

        it("fills in a bigger form instead of saving it, and shows it done once the person saves", async () => {
            mocks.sendCaseAssistantTurn.mockResolvedValue({
                mode: "model",
                model: "nora-quick",
                turns_left: 39,
                person: { id: "m1", role: "person", created_at: "t", text: "record the order" },
                assistant: {
                    id: "m2",
                    role: "assistant",
                    created_at: "t",
                    blocks: [],
                    effects: [],
                    proposals: [
                        { id: "p1", action_id: "record_order", params: { visibility: "side", title: "Order" }, status: "proposed" },
                    ],
                },
            });
            const offered = vi.fn();
            window.addEventListener("nora:case-prefill", offered);
            render(<CaseAssistantRail caseId="case-1" />);
            await screen.findByText(/Only you see this conversation/);
            await userEvent.type(screen.getByLabelText("Ask the case assistant"), "record{Enter}");
            await userEvent.click(await screen.findByRole("button", { name: "Fill in the form" }));
            expect(offered).toHaveBeenCalledTimes(1);
            expect(mocks.decideCaseAssistantProposal).not.toHaveBeenCalled();
            expect(screen.getByText("Filled in. Check the form and save it there.")).toBeTruthy();

            act(() => {
                window.dispatchEvent(new CustomEvent("nora:case-prefill-saved", { detail: { proposalId: "p1" } }));
            });
            expect(await screen.findByText("Done. Recorded on the case.")).toBeTruthy();
            window.removeEventListener("nora:case-prefill", offered);
        });

        it("answers in command mode, saying why once, when the model cannot", async () => {
            mocks.sendCaseAssistantTurn.mockResolvedValue({ mode: "commands", reason: "daily_limit" });
            render(<CaseAssistantRail caseId="case-1" />);
            await screen.findByText(/Only you see this conversation/);
            await userEvent.type(screen.getByLabelText("Ask the case assistant"), "go to report{Enter}");
            expect(await screen.findByText(/used today's assistant turns/)).toBeTruthy();
            expect(mocks.push).toHaveBeenCalledWith("/cases/case-1/report");
        });
    });
});
