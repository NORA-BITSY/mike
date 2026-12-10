import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseManifest as CaseManifestData, CaseManifestFlag, CaseMembership, CaseSide } from "@/app/lib/mikeApi";
import { CaseManifest, factInputValue, formatFactValue, sortFlags } from "./CaseManifest";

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
    getCaseManifest: vi.fn(),
    listCaseDocuments: vi.fn(),
    resolveCaseFlag: vi.fn(),
    respondToCaseEntry: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseManifest: mocks.getCaseManifest,
    listCaseDocuments: mocks.listCaseDocuments,
    resolveCaseFlag: mocks.resolveCaseFlag,
    respondToCaseEntry: mocks.respondToCaseEntry,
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

const sides: CaseSide[] = [
    { id: "father", kind: "parent", label: "Father", created_at: "" },
    { id: "dept", kind: "agency", label: "Department", created_at: "" },
];

const flag = (over: Partial<CaseManifestFlag>): CaseManifestFlag => ({
    key: "missing:document:tpc_order",
    type: "missing",
    severity: "medium",
    ruleId: "us-wi-chips@0.1.0/flags/f002",
    target: { kind: "document", id: "tpc_order", instanceKey: null },
    owner: "court",
    title: "Missing: Temporary physical custody order (JD-1711)",
    clearedBy: "File the document, or record why the condition is not met.",
    evidence: {},
    state: "open",
    resolution_entry_ids: [],
    ...over,
});

function manifest(over: Partial<CaseManifestData> = {}): CaseManifestData {
    return {
        case: seat,
        pack: { id: "us-wi-chips", version: "0.1.0", status: "draft", title: "WI CHIPS (Wis. Stat. ch. 48)" },
        as_of: "2026-12-10",
        facts: [
            { id: "removedOn", type: "date", title: "Date the child was first removed from the home", stage: "removal", derived_value: null, resolved: {
                key: "removedOn", fact: "removedOn", collection: null, item_key: null, value: "2024-03-04", source: "stated", conflict: true, drafts: [],
                statements: [
                    { entry_id: "f1", side_id: "father", visibility: "shared", created_at: "", stances: {}, value: "2024-03-01", detail: null },
                    { entry_id: "f2", side_id: "dept", visibility: "shared", created_at: "", stances: {}, value: "2024-03-04", detail: "TPC request" },
                ],
            } },
        ],
        collections: [],
        item_facts: [],
        document_types: [],
        documents: [
            { documentTypeId: "chips_petition", instanceKey: null, level: "required", title: "CHIPS petition", stage: "petition", expectedForms: ["JC-1610"], present: true, confirmed: true, ruleId: "m004", case_document_ids: ["d1"] },
            { documentTypeId: "tpc_order", instanceKey: null, level: "conditional", title: "Temporary physical custody order", stage: "removal", expectedForms: ["JD-1711"], present: false, confirmed: false, ruleId: "m002", case_document_ids: [] },
        ],
        classifications: [],
        classification_drafts: [],
        clocks: [],
        flags: [
            flag({ key: "unverified_authority:authority:document:tpc_order", type: "unverified_authority", severity: "low", title: "Pack entry not verified: TPC order" }),
            flag({}),
            flag({ key: "contradictory:fact:removedOn", type: "contradictory", severity: "high", title: "Sides disagree: Date the child was first removed from the home", owner: "any" }),
        ],
        resolutions: [],
        resolution_drafts: [],
        requests: [],
        ...over,
    };
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.listCaseDocuments.mockResolvedValue([{ id: "d1", title: "Petition", withdrawn_at: null }]);
});

describe("CaseManifest", () => {
    it("lists open flags by severity, keeping pack verification flags behind a toggle", async () => {
        mocks.getCaseManifest.mockResolvedValue(manifest());
        render(<CaseManifest caseId="case-1" seat={seat} sides={sides} />);
        const list = await screen.findByRole("list", { name: "Flags" });
        const titles = within(list).getAllByRole("listitem").map((item) => item.querySelector("p")?.textContent);
        expect(titles).toEqual([
            "Sides disagree: Date the child was first removed from the home",
            "Missing: Temporary physical custody order (JD-1711)",
        ]);
        expect(screen.getByText(/2 open flags/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Show 1 pack verification flag" }));
        expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    });

    it("shows which documents are on file and which are missing", async () => {
        mocks.getCaseManifest.mockResolvedValue(manifest());
        render(<CaseManifest caseId="case-1" seat={seat} sides={sides} />);
        const docs = await screen.findByRole("list", { name: "Documents this case should hold" });
        expect(within(docs).getByText(/On file: Petition/)).toBeInTheDocument();
        expect(within(docs).getByText(/Required here · Missing/)).toBeInTheDocument();
    });

    it("shows each side's value for a fact in dispute, with an answer for the other side's", async () => {
        mocks.getCaseManifest.mockResolvedValue(manifest());
        render(<CaseManifest caseId="case-1" seat={seat} sides={sides} />);
        expect(await screen.findByText(/the sides disagree/)).toBeInTheDocument();
        expect(screen.getByText("2024-03-04, stated by Department: TPC request")).toBeInTheDocument();
        expect(screen.getAllByRole("button", { name: "Confirm" })).toHaveLength(1);
    });

    it("records a resolution with its reason", async () => {
        mocks.getCaseManifest.mockResolvedValue(manifest());
        mocks.resolveCaseFlag.mockResolvedValue({ entry_id: "r1" });
        render(<CaseManifest caseId="case-1" seat={seat} sides={sides} />);
        const list = await screen.findByRole("list", { name: "Flags" });
        const missing = within(list).getAllByRole("listitem")[1];
        await userEvent.click(within(missing).getByRole("button", { name: "Resolve" }));
        await userEvent.type(within(missing).getByLabelText("Reason every side will see"), "The child was never removed.");
        await userEvent.click(within(missing).getByRole("button", { name: "Record" }));
        expect(mocks.resolveCaseFlag).toHaveBeenCalledWith("case-1", {
            visibility: "shared",
            flag_key: "missing:document:tpc_order",
            state: "not_applicable",
            reason: "The child was never removed.",
        });
        expect(mocks.getCaseManifest).toHaveBeenCalledTimes(2);
    });

    it("says so when no pack covers the jurisdiction", async () => {
        mocks.getCaseManifest.mockResolvedValue(manifest({ pack: null, case: { ...seat, jurisdiction: "us-mn" } }));
        render(<CaseManifest caseId="case-1" seat={seat} sides={sides} />);
        expect(await screen.findByText(/No jurisdiction pack covers us-mn yet/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "State a fact" })).not.toBeInTheDocument();
    });
});

describe("helpers", () => {
    it("formats and parses fact values", () => {
        expect(formatFactValue(true)).toBe("Yes");
        expect(formatFactValue(null)).toBe("Not stated");
        expect(formatFactValue(["2024-01-01", "2024-07-01"])).toBe("2024-01-01, 2024-07-01");
        expect(factInputValue({ id: "d", type: "dates", title: "" }, "2024-01-01, 2024-07-01")).toEqual(["2024-01-01", "2024-07-01"]);
        expect(factInputValue({ id: "b", type: "boolean", title: "" }, "")).toBe(true);
        expect(factInputValue({ id: "n", type: "number", title: "" }, "31")).toBe(31);
    });

    it("puts resolved flags after open ones", () => {
        const sorted = sortFlags([flag({ key: "a", state: "resolved", severity: "high" }), flag({ key: "b", severity: "low" })]);
        expect(sorted.map((f) => f.key)).toEqual(["b", "a"]);
    });
});
