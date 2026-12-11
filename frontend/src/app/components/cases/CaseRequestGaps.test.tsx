import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseMembership, CaseRequestGapReport, CaseSide } from "@/app/lib/mikeApi";
import { CaseRequestGaps } from "./CaseRequestGaps";
import { expectedFromLines } from "./CaseManifest";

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
    getCaseRequestGaps: vi.fn(),
    listCaseDocuments: vi.fn(),
    recordCaseRequest: vi.fn(),
    recordCaseRequestReceipt: vi.fn(),
    respondToCaseEntry: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseRequestGaps: mocks.getCaseRequestGaps,
    listCaseDocuments: mocks.listCaseDocuments,
    recordCaseRequest: mocks.recordCaseRequest,
    recordCaseRequestReceipt: mocks.recordCaseRequestReceipt,
    respondToCaseEntry: mocks.respondToCaseEntry,
}));

// Made-up case and records only.
const seat: CaseMembership = {
    case_id: "case-1",
    title: "Tenant v. Example Housing",
    jurisdiction: "us-wi",
    case_number: null,
    status: "active",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    member_id: "m-1",
    side_id: "tenant",
    side_kind: "parent",
    side_label: "Tenant",
    role: "party",
    is_admin: true,
};

const sides: CaseSide[] = [
    { id: "tenant", kind: "parent", label: "Tenant", created_at: "" },
    { id: "office", kind: "agency", label: "Housing office", created_at: "" },
];

const LIMIT = "A missing category means only that nothing recorded as that category has come back for this request.";

function report(): CaseRequestGapReport {
    return {
        side_id: "tenant",
        inference_limit: LIMIT,
        counts: { no_expected_items: 0, nothing_recorded: 0, gaps: 1, all_expected_seen: 0 },
        requests: [
            {
                entry_id: "r1",
                entry_ids: ["r1"],
                visibility: "shared",
                title: "Records request",
                sent_on: "2026-01-10",
                to_side_id: "office",
                expected: [
                    { category: "rent_ledger", label: "Rent ledger" },
                    { category: "inspection_reports", label: "Inspection reports" },
                ],
                received_categories: ["rent_ledger"],
                missing: [{ category: "inspection_reports", label: "Inspection reports" }],
                unlisted: [],
                receipts: [
                    {
                        entry_id: "c1",
                        side_id: "office",
                        visibility: "shared",
                        received_on: "2026-02-02",
                        completeness: "said_complete",
                        responder_statement: null,
                        items: [{ category: "rent_ledger" }],
                        stances: {},
                        disputed: false,
                        draft: false,
                    },
                ],
                responder_said: "said_complete",
                status: "gaps",
            },
        ],
    };
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getCaseRequestGaps.mockResolvedValue(report());
    mocks.listCaseDocuments.mockResolvedValue([]);
});

describe("expectedFromLines", () => {
    it("keeps one item per non-empty line, once", () => {
        expect(expectedFromLines("Rent ledger\n\n rent ledger \nPhotos")).toEqual([{ label: "Rent ledger" }, { label: "Photos" }]);
    });
});

describe("CaseRequestGaps", () => {
    it("shows what came back against what was asked for, with the limit", async () => {
        render(<CaseRequestGaps caseId="case-1" seat={seat} sides={sides} />);
        const card = await screen.findByLabelText("Request: Records request");
        expect(screen.getByText(LIMIT)).toBeInTheDocument();
        expect(within(card).getByText("Some listed items not received")).toBeInTheDocument();
        expect(within(card).getByText(/Not recorded as received: Inspection reports/)).toBeInTheDocument();
        expect(within(card).getByText(/Received: Rent ledger/)).toBeInTheDocument();
        expect(within(card).getByText("Responder said this was everything")).toBeInTheDocument();
    });

    it("lets the asking side dispute the other side's account of what it sent", async () => {
        mocks.respondToCaseEntry.mockResolvedValue({ id: "x" });
        render(<CaseRequestGaps caseId="case-1" seat={seat} sides={sides} />);
        const card = await screen.findByLabelText("Request: Records request");
        expect(within(card).getByRole("button", { name: "Dispute" })).toBeInTheDocument();
    });

    it("records what came back, item by item", async () => {
        mocks.recordCaseRequestReceipt.mockResolvedValue({ entry_id: "c2" });
        render(<CaseRequestGaps caseId="case-1" seat={seat} sides={sides} />);
        const card = await screen.findByLabelText("Request: Records request");
        await userEvent.click(within(card).getByRole("button", { name: "Record what came back" }));
        const form = within(card).getByRole("form", { name: "Record what came back" });
        await userEvent.type(within(form).getByLabelText("Received on"), "2026-02-05");
        await userEvent.click(within(form).getByLabelText("Inspection reports"));
        await userEvent.type(within(form).getByLabelText(/Anything else that came/), "Photos");
        await userEvent.click(within(form).getByRole("button", { name: "Record" }));
        expect(mocks.recordCaseRequestReceipt).toHaveBeenCalledWith("case-1", "r1", {
            visibility: "shared",
            received_on: "2026-02-05",
            completeness: "not_said",
            items: [{ category: "inspection_reports" }, { category: "Photos" }],
        });
        expect(mocks.getCaseRequestGaps).toHaveBeenCalledTimes(2);
    });

    it("records a request with the items it expects back", async () => {
        mocks.recordCaseRequest.mockResolvedValue({ entry_id: "r2" });
        render(<CaseRequestGaps caseId="case-1" seat={seat} sides={sides} />);
        await screen.findByLabelText("Request: Records request");
        await userEvent.click(screen.getByRole("button", { name: "Record a request" }));
        await userEvent.type(screen.getByLabelText("What was asked for"), "Maintenance records");
        await userEvent.type(screen.getByLabelText(/What should come back/), "Work orders{enter}Invoices");
        await userEvent.click(screen.getByRole("button", { name: "Record request" }));
        expect(mocks.recordCaseRequest).toHaveBeenCalledWith("case-1", {
            visibility: "shared",
            title: "Maintenance records",
            to_side_id: "office",
            expected: [{ label: "Work orders" }, { label: "Invoices" }],
        });
    });

    it("says so when the side has made no request", async () => {
        mocks.getCaseRequestGaps.mockResolvedValue({ ...report(), requests: [] });
        render(<CaseRequestGaps caseId="case-1" seat={seat} sides={sides} />);
        expect(await screen.findByText("Your side has not recorded a request yet.")).toBeInTheDocument();
    });
});
