import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseDocument, CaseMembership, CaseSide } from "@/app/lib/mikeApi";
import { CaseDocuments, IMPORT_ERROR_LABELS } from "./CaseDocuments";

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
    listCaseDocuments: vi.fn(),
    listCaseImports: vi.fn(),
    withdrawCaseDocument: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listCaseDocuments: mocks.listCaseDocuments,
    listCaseImports: mocks.listCaseImports,
    withdrawCaseDocument: mocks.withdrawCaseDocument,
}));

const seat: CaseMembership = {
    case_id: "case-1",
    title: "In re A.B.",
    jurisdiction: "us-wi",
    case_number: null,
    status: "active",
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    member_id: "m-1",
    side_id: "father",
    side_kind: "parent",
    side_label: "Father",
    role: "party",
    is_admin: true,
};
const sides: CaseSide[] = [
    { id: "father", kind: "parent", label: "Father", created_at: "2026-12-09T00:00:00Z" },
    { id: "dept", kind: "agency", label: "Department", created_at: "2026-12-09T00:00:01Z" },
];

function doc(over: Partial<CaseDocument> = {}): CaseDocument {
    return {
        id: "cd-1",
        case_id: "case-1",
        side_id: "dept",
        document_id: "d-1",
        added_by: null,
        visibility: "shared",
        title: "Court report",
        filed_on: "2024-05-02",
        source: "dropbox",
        source_ref: "id:abc",
        content_sha256: "f".repeat(64),
        withdrawn_at: null,
        withdrawn_by: null,
        created_at: "2026-12-10T00:00:00Z",
        version_id: "v-1",
        filename: "court-report.pdf",
        file_type: "pdf",
        size_bytes: 204800,
        page_count: 12,
        textless_page_count: 2,
        has_searchable_copy: true,
        case_number_check: null,
        ...over,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.listCaseImports.mockResolvedValue([]);
});

describe("CaseDocuments", () => {
    it("adds new documents for the caller's side only unless they choose otherwise", async () => {
        mocks.listCaseDocuments.mockResolvedValue([]);
        render(<CaseDocuments caseId="case-1" seat={seat} sides={sides} />);
        expect(await screen.findByText("No documents yet.")).toBeInTheDocument();
        expect(screen.getByText(/added for your side only/)).toBeInTheDocument();
    });

    it("lists who filed each document and who can see it, and inspects its source", async () => {
        mocks.listCaseDocuments.mockResolvedValue([doc()]);
        render(<CaseDocuments caseId="case-1" seat={seat} sides={sides} />);
        const row = await screen.findByRole("button", { name: /Court report/ });
        expect(row).toHaveTextContent("Department · All sides");
        expect(row).toHaveTextContent("2 without text");
        await userEvent.click(row);
        expect(row).toHaveAttribute("aria-pressed", "true");
        const inspector = screen.getByLabelText("Source details");
        expect(within(inspector).getByText("f".repeat(64))).toBeInTheDocument();
        expect(within(inspector).getByText("Dropbox (id:abc)")).toBeInTheDocument();
        expect(within(inspector).getByRole("button", { name: "Open searchable copy" })).toBeInTheDocument();
        // Another side's filing cannot be withdrawn from here.
        expect(within(inspector).queryByRole("button", { name: "Withdraw" })).toBeNull();
    });

    it("flags a document whose case number OCR misread, and says what it read", async () => {
        mocks.listCaseDocuments.mockResolvedValue([
            doc({
                case_number_check: {
                    status: "corrected",
                    found: "20243C000051",
                    engine: "text_layer",
                    checked_at: "2026-12-10T01:00:00Z",
                },
            }),
            doc({
                id: "cd-2",
                title: "Petition",
                case_number_check: {
                    status: "matched",
                    found: null,
                    engine: "paddleocr",
                    checked_at: "2026-12-10T01:00:00Z",
                },
            }),
        ]);
        render(<CaseDocuments caseId="case-1" seat={seat} sides={sides} />);
        const misread = await screen.findByRole("button", { name: /Court report/ });
        expect(misread).toHaveTextContent("Case number misread by OCR");
        // A document whose number was found carries no flag.
        expect(screen.getByRole("button", { name: /Petition/ })).not.toHaveTextContent("Case number");
        await userEvent.click(misread);
        expect(
            within(screen.getByLabelText("Source details")).getByText(/Read as 20243C000051/),
        ).toBeInTheDocument();
    });

    it("offers withdrawal on the caller's own side's filing", async () => {
        mocks.listCaseDocuments.mockResolvedValue([doc({ side_id: "father", visibility: "side" })]);
        mocks.withdrawCaseDocument.mockResolvedValue(undefined);
        render(<CaseDocuments caseId="case-1" seat={seat} sides={sides} />);
        await userEvent.click(await screen.findByRole("button", { name: /Court report/ }));
        await userEvent.click(screen.getByRole("button", { name: "Withdraw" }));
        expect(mocks.withdrawCaseDocument).toHaveBeenCalledWith("case-1", "cd-1");
    });

    it("explains a failed import in words", async () => {
        mocks.listCaseDocuments.mockResolvedValue([]);
        mocks.listCaseImports.mockResolvedValue([
            { id: "j", file_id: "id:x", status: "failed", outcome: null, error: "unsupported_type", created_at: "t", finished_at: "t" },
        ]);
        render(<CaseDocuments caseId="case-1" seat={seat} sides={sides} />);
        await userEvent.click(await screen.findByText(/1 Dropbox file was not imported/));
        expect(screen.getByText(`id:x: ${IMPORT_ERROR_LABELS.unsupported_type}`)).toBeInTheDocument();
    });
});
