import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CasesOverview } from "./CasesOverview";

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
    push: vi.fn(),
    listCases: vi.fn(),
    listMyCaseInvitations: vi.fn(),
    createCase: vi.fn(),
    acceptCaseInvitation: vi.fn(),
    declineCaseInvitation: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/cases",
    useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listCases: mocks.listCases,
    listMyCaseInvitations: mocks.listMyCaseInvitations,
    createCase: mocks.createCase,
    acceptCaseInvitation: mocks.acceptCaseInvitation,
    declineCaseInvitation: mocks.declineCaseInvitation,
}));

const SEAT = {
    case_id: "case-1",
    title: "In re A.B.",
    jurisdiction: "us-wi",
    case_number: "24JC000123",
    status: "active" as const,
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    member_id: "m-1",
    side_id: "side-1",
    side_kind: "parent" as const,
    side_label: "Father",
    role: "party" as const,
    is_admin: true,
};

beforeEach(() => {
    vi.clearAllMocks();
    mocks.listCases.mockResolvedValue([SEAT]);
    mocks.listMyCaseInvitations.mockResolvedValue([]);
});

describe("CasesOverview", () => {
    it("lists the caller's cases with their side and role, and opens one", async () => {
        render(<CasesOverview />);
        const open = await screen.findByRole("button", { name: /In re A\.B\./ });
        expect(open).toHaveTextContent("Father · Party · Admin");
        expect(open).toHaveTextContent("us-wi · No. 24JC000123");
        await userEvent.click(open);
        expect(mocks.push).toHaveBeenCalledWith("/cases/case-1");
    });

    it("says so when the caller is on no case", async () => {
        mocks.listCases.mockResolvedValue([]);
        render(<CasesOverview />);
        expect(await screen.findByText(/not on any case yet/)).toBeInTheDocument();
    });

    it("opens a case with the chosen side and role, then goes to it", async () => {
        mocks.createCase.mockResolvedValue({ ...SEAT, case_id: "case-2" });
        render(<CasesOverview />);
        await screen.findByRole("button", { name: /In re A\.B\./ });
        await userEvent.click(screen.getByRole("button", { name: "New case" }));
        await userEvent.type(screen.getByLabelText("Title"), "In re C.D.");
        await userEvent.clear(screen.getByLabelText("Side name"));
        await userEvent.type(screen.getByLabelText("Side name"), "Mother");
        await userEvent.click(screen.getByRole("button", { name: "Kind of case" }));
        await userEvent.click(screen.getByRole("menuitem", { name: "Child welfare (CHIPS / dependency)" }));
        await userEvent.click(screen.getByRole("button", { name: "Your part in the case" }));
        await userEvent.click(screen.getByRole("menuitem", { name: "Respondent" }));
        await userEvent.click(screen.getByRole("button", { name: "Open case" }));
        await waitFor(() =>
            expect(mocks.createCase).toHaveBeenCalledWith({
                title: "In re C.D.",
                jurisdiction: "us-wi",
                case_type: "chips",
                case_number: null,
                side_kind: "parent",
                side_label: "Mother",
                role: "party",
                party_role: "respondent",
            }),
        );
        expect(mocks.push).toHaveBeenCalledWith("/cases/case-2");
    });

    it("asks for the kind of case instead of assuming one", async () => {
        mocks.createCase.mockResolvedValue({ ...SEAT, case_id: "case-3" });
        render(<CasesOverview />);
        await screen.findByRole("button", { name: /In re A\.B\./ });
        await userEvent.click(screen.getByRole("button", { name: "New case" }));
        expect(screen.getByRole("button", { name: "Kind of case" })).toHaveTextContent("Choose one");
        await userEvent.type(screen.getByLabelText("Title"), "Smith v. Jones");
        await userEvent.click(screen.getByRole("button", { name: "Open case" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Choose the kind of case first.");
        expect(mocks.createCase).not.toHaveBeenCalled();

        await userEvent.click(screen.getByRole("button", { name: "Kind of case" }));
        await userEvent.click(screen.getByRole("menuitem", { name: "Housing or eviction" }));
        await userEvent.click(screen.getByRole("button", { name: "Open case" }));
        await waitFor(() =>
            expect(mocks.createCase).toHaveBeenCalledWith(expect.objectContaining({ case_type: "housing_eviction" })),
        );
    });

    it("accepts an invitation and reloads the list", async () => {
        mocks.listMyCaseInvitations.mockResolvedValueOnce([
            {
                id: "inv-1",
                case_id: "case-9",
                case_title: "In re E.F.",
                side_label: "Department",
                side_kind: "agency",
                role: "staff",
                expires_at: "2026-12-23T00:00:00Z",
            },
        ]);
        mocks.acceptCaseInvitation.mockResolvedValue(SEAT);
        render(<CasesOverview />);
        expect(await screen.findByText("Join the Department side as staff")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Accept In re E.F." }));
        expect(mocks.acceptCaseInvitation).toHaveBeenCalledWith("inv-1");
        await waitFor(() => expect(mocks.listCases).toHaveBeenCalledTimes(2));
    });

    it("keeps the cases when only the invitations fail to load", async () => {
        mocks.listMyCaseInvitations.mockRejectedValue(new Error("boom"));
        render(<CasesOverview />);
        expect(await screen.findByRole("button", { name: /In re A\.B\./ })).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent(/invitations/i);
    });
});
