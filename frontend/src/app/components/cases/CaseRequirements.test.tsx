import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseBoard, CaseMembership, CaseRecordStatement } from "@/app/lib/mikeApi";
import { CaseRequirements, offeredOptions, parseClauses } from "./CaseRequirements";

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
    getCaseBoard: vi.fn(),
    getCaseVocabulary: vi.fn(),
    respondToCaseEntry: vi.fn(),
    recordCaseOrder: vi.fn(),
    addCaseStageClaim: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseBoard: mocks.getCaseBoard,
    getCaseVocabulary: mocks.getCaseVocabulary,
    respondToCaseEntry: mocks.respondToCaseEntry,
    recordCaseOrder: mocks.recordCaseOrder,
    addCaseStageClaim: mocks.addCaseStageClaim,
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

const statement = (over: Partial<CaseRecordStatement> = {}): CaseRecordStatement => ({
    entry_id: "e",
    side_id: "dept",
    author_user_id: null,
    visibility: "shared",
    created_at: "2026-12-10T00:00:00Z",
    withdrawn_at: null,
    standing: "proposed",
    stances: {},
    responses: [],
    ...over,
});

function board(): CaseBoard {
    return {
        case: seat,
        sides: [
            { id: "father", kind: "parent", label: "Father", has_members: true },
            { id: "dept", kind: "agency", label: "Department", has_members: true },
        ],
        orders: [
            {
                id: "o1",
                order_kind: "dispositional",
                title: "Dispositional order",
                created_at: "x",
                operative_version_id: null,
                versions: [
                    {
                        ...statement({ entry_id: "ev1" }),
                        id: "v1",
                        version_no: 1,
                        prior_version_id: null,
                        signed_on: "2024-06-01",
                        effective_on: null,
                        case_document_id: null,
                        clauses: [
                            {
                                id: "c1",
                                clause_key: "1",
                                position: 1,
                                text: "Complete an AODA assessment.",
                                change: "added",
                                prior_clause_id: null,
                            },
                        ],
                    },
                ],
            },
        ],
        requirements: [
            {
                id: "r1",
                clause_id: "c1",
                order_id: "o1",
                basis: "order",
                category: "assessment",
                created_at: "x",
                status: "pending_order",
                clause_changed: false,
                terms: {
                    ...statement({ entry_id: "et1", side_id: "father" }),
                    body: { action: "Complete an AODA assessment", obligor_kind: "parent", verifier_side_kind: "agency" },
                },
                prior_terms_entry_ids: [],
                stages: [
                    { stage: "required", state: "claimed", entry_ids: ["et1"], draft_entry_ids: [] },
                    { stage: "communicated", state: "disputed", entry_ids: ["ec1"], draft_entry_ids: [] },
                    { stage: "enabled", state: "open", entry_ids: [], draft_entry_ids: [] },
                    { stage: "attempted", state: "open", entry_ids: [], draft_entry_ids: ["ec2"] },
                    { stage: "completed", state: "open", entry_ids: [], draft_entry_ids: [] },
                    { stage: "verified", state: "open", entry_ids: [], draft_entry_ids: [] },
                ],
                reached: null,
                gaps: [],
                occurrences: [],
                claims: [
                    {
                        ...statement({ entry_id: "ec1", stances: { father: "dispute" } }),
                        id: "cl1",
                        stage: "communicated",
                        claim: "met",
                        occurrence: "",
                        as_of: "2024-06-01",
                        detail: "Told him at the hearing",
                        evidence: [],
                        supersedes_id: null,
                    },
                ],
                detail_gaps: [
                    {
                        code: "completion_proof_not_defined",
                        field: "completion_proof",
                        message: "The record does not say what counts as proof that it was done.",
                    },
                ],
            },
        ],
    };
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getCaseBoard.mockResolvedValue(board());
    mocks.getCaseVocabulary.mockResolvedValue({
        practice_area: "child_welfare",
        source: "practice_area",
        order_kinds: ["dispositional", "temporary_custody", "permanency", "revision", "change_of_placement", "visitation", "other"],
        requirement_categories: ["condition_for_return", "service", "visitation", "testing", "assessment", "communication", "court_action", "other"],
        party_roles: [],
    });
});

describe("parseClauses", () => {
    it("keeps the order's own numbering and joins wrapped lines", () => {
        expect(
            parseClauses("1. Complete an assessment\nand follow its advice.\n(b) Keep a safe home\nC-3: Attend visits"),
        ).toEqual([
            { clause_key: "1", text: "Complete an assessment and follow its advice." },
            { clause_key: "b", text: "Keep a safe home" },
            { clause_key: "C-3", text: "Attend visits" },
        ]);
    });

    it("numbers unkeyed lines and never repeats a key", () => {
        expect(parseClauses("Attend visits\nKeep a safe home\n1. Again")).toEqual([
            { clause_key: "1", text: "Attend visits" },
            { clause_key: "2", text: "Keep a safe home" },
            { clause_key: "1-3", text: "Again" },
        ]);
    });
});

describe("CaseRequirements", () => {
    it("shows each order's standing and each requirement's six stages as text", async () => {
        render(<CaseRequirements caseId="case-1" seat={seat} />);
        expect(await screen.findByText("Dispositional order")).toBeInTheDocument();
        expect(screen.getByText(/No version in force yet/)).toBeInTheDocument();
        expect(screen.getByText("Recorded by Department · Proposed")).toBeInTheDocument();
        const row = screen.getByRole("row", { name: /Complete an AODA assessment/ });
        expect(within(row).getByText("Disputed")).toBeInTheDocument();
        expect(within(row).getByText("your draft")).toBeInTheDocument();
    });

    it("confirms another side's order version", async () => {
        mocks.respondToCaseEntry.mockResolvedValue({ id: "r" });
        render(<CaseRequirements caseId="case-1" seat={seat} />);
        const orders = await screen.findByRole("list", { name: "Orders" });
        await userEvent.click(within(orders).getByRole("button", { name: "Confirm" }));
        expect(mocks.respondToCaseEntry).toHaveBeenCalledWith("case-1", "ev1", {
            response: "confirm",
            text: undefined,
        });
        expect(mocks.getCaseBoard).toHaveBeenCalledTimes(2);
    });

    it("offers no confirm or dispute on the caller's own terms, and remembers a dispute", async () => {
        render(<CaseRequirements caseId="case-1" seat={seat} />);
        await userEvent.click(await screen.findByRole("button", { name: /Complete an AODA assessment/ }));
        const detail = screen.getByLabelText("Requirement details");
        expect(within(detail).getByText("Your side disputed this.")).toBeInTheDocument();
        // Own terms: none; the department's claim: confirm only (already disputed).
        expect(within(detail).getAllByRole("button", { name: "Confirm" })).toHaveLength(1);
        expect(within(detail).queryByRole("button", { name: "Dispute" })).toBeNull();
    });

    it("lists the details the record does not yet say, and the ones it does", async () => {
        render(<CaseRequirements caseId="case-1" seat={seat} />);
        await userEvent.click(await screen.findByRole("button", { name: /Complete an AODA assessment/ }));
        const detail = screen.getByLabelText("Requirement details");
        const missing = within(detail).getByLabelText("Details not yet on the record");
        expect(within(missing).getByText("The record does not say what counts as proof that it was done.")).toBeInTheDocument();
        expect(within(detail).getByText("An order clause")).toBeInTheDocument();
    });

    it("records an order from pasted conditions", async () => {
        mocks.recordCaseOrder.mockResolvedValue({ order_id: "o2", version_id: "v2", entry_id: "e2" });
        render(<CaseRequirements caseId="case-1" seat={seat} />);
        await screen.findByText("Dispositional order");
        await userEvent.click(screen.getByRole("button", { name: "Record an order" }));
        await userEvent.type(screen.getByLabelText("Title"), "Revision order");
        await userEvent.type(
            screen.getByLabelText("Conditions, one per line, with their numbers"),
            "1. Attend visits{enter}2. Keep a safe home",
        );
        expect(screen.getByText("2 clauses will be recorded.")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Record order" }));
        expect(mocks.recordCaseOrder).toHaveBeenCalledWith("case-1", {
            visibility: "side",
            order_kind: "dispositional",
            title: "Revision order",
            signed_on: null,
            clauses: [
                { clause_key: "1", text: "Attend visits" },
                { clause_key: "2", text: "Keep a safe home" },
            ],
        });
    });

    it("offers the case's own order kinds, first one chosen", async () => {
        mocks.getCaseVocabulary.mockResolvedValue({
            practice_area: "housing",
            source: "us-wi-eviction@0.1.0",
            order_kinds: ["scheduling", "judgment", "other"],
            requirement_categories: ["payment", "other"],
            party_roles: [],
        });
        mocks.recordCaseOrder.mockResolvedValue({ order_id: "o2", version_id: "v2", entry_id: "e2" });
        render(<CaseRequirements caseId="case-1" seat={seat} />);
        await screen.findByText("Dispositional order");
        await waitFor(() => expect(mocks.getCaseVocabulary).toHaveBeenCalledWith("case-1"));
        await userEvent.click(screen.getByRole("button", { name: "Record an order" }));
        await userEvent.type(screen.getByLabelText("Title"), "Scheduling order");
        await userEvent.type(screen.getByLabelText("Conditions, one per line, with their numbers"), "1. Appear on the date set");
        await userEvent.click(screen.getByRole("button", { name: "Record order" }));
        expect(mocks.recordCaseOrder).toHaveBeenCalledWith(
            "case-1",
            expect.objectContaining({ order_kind: "scheduling" }),
        );
    });
});

describe("offeredOptions", () => {
    it("keeps a current value that is outside the offer", () => {
        expect(offeredOptions(["judgment", "other"], { judgment: "Judgment", other: "Other", permanency: "Permanency" }, "permanency")).toEqual([
            { value: "judgment", label: "Judgment" },
            { value: "other", label: "Other" },
            { value: "permanency", label: "Permanency" },
        ]);
    });
});
