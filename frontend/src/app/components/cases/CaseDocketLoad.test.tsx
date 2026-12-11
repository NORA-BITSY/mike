import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseDocketLoad as Job, CaseMembership, CaseProposal } from "@/app/lib/mikeApi";
import { CaseDocketLoad, summarizeLoads } from "./CaseDocketLoad";

const mocks = vi.hoisted(() => ({
    listCaseDocketLoads: vi.fn(),
    listCaseProposals: vi.fn(),
    startCaseDocketLoad: vi.fn(),
    adoptCaseProposal: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    ...mocks,
}));

const seat: CaseMembership = {
    case_id: "case-1",
    title: "In re A.B.",
    jurisdiction: "us-wi",
    case_number: null,
    status: "active",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    member_id: "m-1",
    side_id: "father",
    side_kind: "parent",
    side_label: "Father",
    role: "party",
    is_admin: true,
};

const job = (over: Partial<Job> = {}): Job => ({
    id: "j-1",
    case_document_id: "d-1",
    status: "done",
    outcome: "loaded",
    summary: { parts_filed: 3, types_proposed: 2, facts_proposed: 5, unsigned_orders: 1 },
    error: null,
    created_at: "",
    finished_at: "",
    ...over,
});

const proposal: CaseProposal = {
    entry_id: "e-1",
    kind: "case_fact",
    text: "Date of the decision to hold the child in custody: 2099-03-01",
    case_document_id: "d-2",
    document_title: "Agency packet (pages 2-3)",
    page: 1,
    quote: "was held on [Date] 03/01/2099",
    fact: "custodyDecisionAt",
    collection: null,
    item_key: null,
    value: "2099-03-01",
    document_type_id: null,
    confidence: 0.85,
    method: "wi.jd1711",
    created_at: "",
};

describe("CaseDocketLoad", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.listCaseDocketLoads.mockResolvedValue([job()]);
        mocks.listCaseProposals.mockResolvedValue([proposal]);
        mocks.startCaseDocketLoad.mockResolvedValue({ queued: 1 });
        mocks.adoptCaseProposal.mockResolvedValue({ entry_id: "e-2" });
    });

    it("sums what the loads did", () => {
        expect(summarizeLoads([job(), job({ id: "j-2", status: "running", summary: null }), job({ id: "j-3", status: "failed" })])).toMatchObject({
            running: 1,
            failed: 1,
            done: 1,
            parts: 6,
            proposed: 14,
        });
    });

    it("shows each proposal with where it was read, and adopts it", async () => {
        render(<CaseDocketLoad caseId="case-1" seat={seat} />);
        expect(await screen.findByText(/held the child in custody|hold the child in custody/)).toBeInTheDocument();
        expect(screen.getByText(/Agency packet \(pages 2-3\), page 1/)).toBeInTheDocument();
        expect(screen.getByText(/1 loaded, 3 documents cut from bundles, 1 unsigned orders left untyped/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: /Adopt and share/ }));
        expect(mocks.adoptCaseProposal).toHaveBeenCalledWith("case-1", "e-1");
    });

    it("starts a load of the side's filed PDFs", async () => {
        mocks.listCaseDocketLoads.mockResolvedValue([]);
        mocks.listCaseProposals.mockResolvedValue([]);
        render(<CaseDocketLoad caseId="case-1" seat={seat} />);
        expect(await screen.findByText("No open proposals.")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Load our filed PDFs" }));
        expect(mocks.startCaseDocketLoad).toHaveBeenCalledWith("case-1");
    });

    it("offers no actions on a closed case", async () => {
        render(<CaseDocketLoad caseId="case-1" seat={{ ...seat, status: "closed" }} />);
        await screen.findByText(/Agency packet/);
        expect(screen.queryByRole("button", { name: /Adopt/ })).toBeNull();
        expect(screen.queryByRole("button", { name: "Load our filed PDFs" })).toBeNull();
    });
});
