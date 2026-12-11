import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MikeApiError, type CaseReportView } from "@/app/lib/mikeApi";
import { CaseReport } from "./CaseReport";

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
    getCaseReport: vi.fn(),
    signCaseReport: vi.fn(),
    withdrawCaseEntry: vi.fn(),
    exportCaseRecord: vi.fn(),
    downloadBlob: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseReport: mocks.getCaseReport,
    signCaseReport: mocks.signCaseReport,
    withdrawCaseEntry: mocks.withdrawCaseEntry,
    exportCaseRecord: mocks.exportCaseRecord,
}));
vi.mock("@/app/lib/downloadDocument", () => ({ downloadBlob: mocks.downloadBlob }));

const DIGEST = "a".repeat(64);

function view(over: Partial<CaseReportView> = {}): CaseReportView {
    return {
        report: {
            format: "nora-case-report-v2",
            as_of: "2026-12-10",
            case: { id: "case-1", title: "In re A.B.", case_number: "26JC12", jurisdiction: "us-wi", status: "active" },
            pack: { id: "us-wi-chips", version: "0.1.0", status: "draft" },
            sides: [
                { id: "father", label: "Father", kind: "parent" },
                { id: "dept", label: "Department", kind: "agency" },
            ],
            orders: [{ id: "o1", title: "Dispositional order", order_kind: "dispositional", versions: 1, operative_version_id: "v1" }],
            requirements: [
                {
                    id: "r1",
                    action: "Complete parenting classes",
                    obligor_kind: "parent",
                    basis: "order",
                    category: "condition_for_return",
                    status: "live",
                    standing: "agreed",
                    reached: "attempted",
                    gaps: ["completed"],
                    stages: { required: "confirmed", communicated: "confirmed", attempted: "claimed", completed: "open" },
                },
            ],
            documents: [
                { document_type_id: "petition", instance_key: null, title: "Petition", level: "required", present: true, confirmed: false },
            ],
            clocks: [{ clock_id: "plea", instance_key: null, title: "Plea hearing", due_on: "2026-12-20", days_remaining: 10, satisfied: false }],
            flags: [
                {
                    key: "k-resolved",
                    type: "missing",
                    severity: "low",
                    ruleId: "r",
                    owner: "agency",
                    title: "Old flag",
                    clearedBy: "Done.",
                    state: "resolved",
                    target: { kind: "case", id: "case-1", instanceKey: null },
                    resolution_reason: "Filed",
                },
                {
                    key: "k-open",
                    type: "clock",
                    severity: "high",
                    ruleId: "r",
                    owner: "court",
                    title: "Plea hearing is due",
                    clearedBy: "Hold the hearing.",
                    state: "open",
                    target: { kind: "clock", id: "plea", instanceKey: null },
                    resolution_reason: null,
                },
            ],
            tracks: {
                visitation: { status: "suspended", totals: { recorded: 3, held: 1 }, suspensions: [] },
                permanency: {
                    current_goal: "reunification",
                    concurrent_goal: null,
                    goals_recorded: 1,
                    conflict: false,
                    goal_changed_without_order: false,
                    out_of_home: true,
                    removed_on: "2026-01-02",
                    months_in_care_last_22_months: 11,
                    fifteen_of_22_on: null,
                },
                barriers: [],
                assistance: [],
                communications: { total: 4, awaiting_reply: 1, replied: 2 },
            },
            scoring: null,
            timeline: {
                events: [
                    { key: "document:d1", on: "2026-02-01", source: "document", kind: "filing", title: "Visit log", side_id: "dept", visibility: "shared", standing: null, date_from: "filed_on", entry_id: null, case_document_id: "d1", order_id: null, citations: [] },
                    { key: "entry:e1", on: "2026-02-03", source: "entry", kind: "visit", title: "Visit held", side_id: "father", visibility: "shared", standing: "agreed", date_from: "on", entry_id: "e1", case_document_id: null, order_id: null, citations: [{ case_document_id: "d1", title: "Visit log", page: 2, note: null, usable: true }] },
                ],
                undated: [{ entry_id: "e9", kind: "note", title: "Undated note", side_id: "father", visibility: "shared" }],
                limit: "The timeline lists dated statements and filings in date order.",
            },
            proof: {
                supported: [
                    { entry_id: "e1", kind: "visit", text: "Visit held", side_id: "father", on: "2026-02-03", standing: "agreed", status: "supported", reasons: [], disputed_by: [], citations: [{ case_document_id: "d1", title: "Visit log", page: 2, note: null, usable: true }], safety: [] },
                ],
                not_yet_proven: [
                    { entry_id: "e2", kind: "statement", text: "They fabricated the notes", side_id: "father", on: null, standing: "contested", status: "not_yet_proven", reasons: ["no_document_cited", "disputed"], disputed_by: ["dept"], citations: [], safety: [{ category: "unsupported_accusation", severity: "high", matched: ["fabricated"], note: "Accuses without a page." }] },
                ],
                safety_counts: { unsupported_accusation: 1 },
                limits: { supported: "Supported means a page is cited.", not_yet_proven: "Not yet proven does not mean false." },
            },
            digest: { algorithm: "sha256", value: DIGEST },
            signature: null,
        },
        signoffs: [
            {
                entry_id: "s-dept",
                side_id: "dept",
                side_label: "Department",
                side_kind: "agency",
                as_of: "2026-12-01",
                report_digest: "b".repeat(64),
                statement: null,
                signed_at: "2026-12-01T10:00:00Z",
                matches: false,
            },
        ],
        signed_side_ids: [],
        reader: { side_id: "father", side_kind: "parent", can_sign: true },
        ...over,
    };
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe("CaseReport", () => {
    it("renders the header, sections, open flags first and the digest", async () => {
        mocks.getCaseReport.mockResolvedValue(view());
        render(<CaseReport caseId="case-1" initialAsOf="2026-12-10" />);

        expect(await screen.findByRole("heading", { level: 1, name: "In re A.B." })).toBeInTheDocument();
        expect(mocks.getCaseReport).toHaveBeenCalledWith("case-1", "2026-12-10");
        expect(screen.getByText("Jurisdiction pack us-wi-chips@0.1.0 (draft).")).toBeInTheDocument();
        expect(screen.getByText(/Case number 26JC12/)).toBeInTheDocument();

        const requirements = screen.getByRole("table", { name: "Requirements" });
        const row = within(requirements).getByRole("row", { name: /Complete parenting classes/ });
        expect(row).toHaveTextContent("Claimed");
        expect(row).toHaveTextContent("Attempted");

        const flagRows = within(screen.getByRole("table", { name: "Flags" })).getAllByRole("row");
        expect(flagRows[1]).toHaveTextContent("Plea hearing is due");
        expect(flagRows[2]).toHaveTextContent("Old flag");

        expect(screen.getByText("4 recorded. 1 awaiting a reply. 2 replied.")).toBeInTheDocument();
        expect(screen.getByText("This case's jurisdiction pack does not define scores.")).toBeInTheDocument();
        const timeline = screen.getByRole("table", { name: "Timeline" });
        expect(within(timeline).getAllByRole("row")[1]).toHaveTextContent("Filed: Visit log");
        expect(within(timeline).getAllByRole("row")[2]).toHaveTextContent("Visit log, p. 2");
        expect(screen.getByText("1 shared statement has no date and is not on the timeline.")).toBeInTheDocument();
        const supported = screen.getByRole("table", { name: "Supported by documents" });
        expect(within(supported).getByRole("row", { name: /Visit held/ })).toHaveTextContent("Visit log, p. 2");
        const notYet = within(screen.getByRole("table", { name: "Not yet proven" })).getByRole("row", { name: /fabricated/ });
        expect(notYet).toHaveTextContent("No document cited; Disputed by Department");
        expect(notYet).toHaveTextContent("Accusation with no page cited (high)");
        expect(screen.getByText("Not yet proven does not mean false.")).toBeInTheDocument();
        expect(screen.getByTestId("report-digest")).toHaveTextContent(DIGEST);
        expect(screen.getByText("Unsigned. The server holds no signing key.")).toBeInTheDocument();

        const sides = screen.getByRole("list", { name: "Sides and this report" });
        expect(sides).toHaveTextContent("Department: has not signed this report");
        expect(screen.getByText("Signed an earlier version (as of 2026-12-01).")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Withdraw/ })).not.toBeInTheDocument();
    });

    it("signs with the report's date and digest and an optional statement", async () => {
        mocks.getCaseReport.mockResolvedValue(view());
        mocks.signCaseReport.mockResolvedValue({ entry_id: "s-new" });
        const user = userEvent.setup();
        render(<CaseReport caseId="case-1" />);

        await user.type(await screen.findByLabelText("Statement (optional)"), "Read and agreed.");
        await user.click(screen.getByRole("button", { name: "Sign this report" }));

        await waitFor(() =>
            expect(mocks.signCaseReport).toHaveBeenCalledWith("case-1", {
                as_of: "2026-12-10",
                report_digest: DIGEST,
                statement: "Read and agreed.",
            }),
        );
        await waitFor(() => expect(mocks.getCaseReport).toHaveBeenCalledTimes(2));
    });

    it("reloads and explains when the record changed before signing", async () => {
        mocks.getCaseReport.mockResolvedValue(view());
        mocks.signCaseReport.mockRejectedValue(
            new MikeApiError({ message: "The record changed.", status: 409 }),
        );
        const user = userEvent.setup();
        render(<CaseReport caseId="case-1" />);

        await user.click(await screen.findByRole("button", { name: "Sign this report" }));

        expect(await screen.findByRole("status")).toHaveTextContent(
            "The record changed after this report was loaded, so the report has been reloaded.",
        );
        expect(mocks.signCaseReport.mock.calls[0][1]).toEqual({ as_of: "2026-12-10", report_digest: DIGEST });
        expect(mocks.getCaseReport).toHaveBeenCalledTimes(2);
    });

    it("lets the reader withdraw their own side's sign-off and hides signing once signed", async () => {
        mocks.getCaseReport.mockResolvedValue(
            view({
                signoffs: [
                    {
                        entry_id: "s-father",
                        side_id: "father",
                        side_label: "Father",
                        side_kind: "parent",
                        as_of: "2026-12-10",
                        report_digest: DIGEST,
                        statement: "Agreed.",
                        signed_at: "2026-12-10T09:00:00Z",
                        matches: true,
                    },
                ],
                signed_side_ids: ["father"],
            }),
        );
        mocks.withdrawCaseEntry.mockResolvedValue(undefined);
        const user = userEvent.setup();
        render(<CaseReport caseId="case-1" />);

        expect(await screen.findByText("Your side has signed this report.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Sign this report" })).not.toBeInTheDocument();
        expect(screen.getByRole("list", { name: "Sides and this report" })).toHaveTextContent("Father: signed this report");
        expect(screen.getByText("This report.")).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Withdraw the sign-off of 2026-12-10" }));
        await waitFor(() => expect(mocks.withdrawCaseEntry).toHaveBeenCalledWith("case-1", "s-father"));
    });

    it("hides signing when the reader cannot sign", async () => {
        mocks.getCaseReport.mockResolvedValue(view({ reader: { side_id: "father", side_kind: "parent", can_sign: false } }));
        render(<CaseReport caseId="case-1" />);
        await screen.findByRole("heading", { level: 1 });
        expect(screen.queryByRole("button", { name: "Sign this report" })).not.toBeInTheDocument();
    });

    it("exports JSON and CSV for the report's date and prints", async () => {
        mocks.getCaseReport.mockResolvedValue(view());
        const blob = new Blob(["{}"]);
        mocks.exportCaseRecord.mockResolvedValueOnce({ blob, filename: "case-1-2026-12-10.json" });
        mocks.exportCaseRecord.mockResolvedValueOnce({ blob, filename: null });
        const print = vi.spyOn(window, "print").mockImplementation(() => {});
        const user = userEvent.setup();
        render(<CaseReport caseId="case-1" />);

        await user.click(await screen.findByRole("button", { name: "Export JSON" }));
        await waitFor(() =>
            expect(mocks.downloadBlob).toHaveBeenCalledWith(blob, "case-1-2026-12-10.json"),
        );
        expect(mocks.exportCaseRecord).toHaveBeenCalledWith("case-1", { asOf: "2026-12-10", format: "json" });

        await user.click(screen.getByRole("button", { name: "Export CSV" }));
        await waitFor(() => expect(mocks.downloadBlob).toHaveBeenLastCalledWith(blob, "case-record-2026-12-10.csv"));
        expect(mocks.exportCaseRecord).toHaveBeenLastCalledWith("case-1", { asOf: "2026-12-10", format: "csv" });

        await user.click(screen.getByRole("button", { name: "Print" }));
        expect(print).toHaveBeenCalledTimes(1);
    });
});
