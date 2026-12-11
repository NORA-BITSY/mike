import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MikeApiError, type CaseDetail } from "@/app/lib/mikeApi";
import { CasePeople } from "./CasePeople";
import { CaseTabContent } from "./CaseTabContent";
import { CaseWorkspace, useCaseWorkspace } from "./CaseWorkspace";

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
    pathname: "/cases/case-1/people",
    getCaseDetail: vi.fn(),
    getCaseBoard: vi.fn(),
    getCaseManifest: vi.fn(),
    getCaseRequestGaps: vi.fn(),
    inviteToCase: vi.fn(),
    cancelCaseInvitation: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => mocks.pathname,
    useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "me" }, isAuthenticated: true, authLoading: false }),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseDetail: mocks.getCaseDetail,
    getCaseBoard: mocks.getCaseBoard,
    getCaseManifest: mocks.getCaseManifest,
    getCaseRequestGaps: mocks.getCaseRequestGaps,
    inviteToCase: mocks.inviteToCase,
    cancelCaseInvitation: mocks.cancelCaseInvitation,
}));

function detail(over: Partial<CaseDetail["case"]> = {}): CaseDetail {
    return {
        case: {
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
            ...over,
        },
        sides: [
            { id: "dept", kind: "agency", label: "Department", created_at: "2026-12-09T00:00:00Z" },
            { id: "father", kind: "parent", label: "Father", created_at: "2026-12-09T00:00:01Z" },
            { id: "court", kind: "court", label: "Court", created_at: "2026-12-09T00:00:02Z" },
        ],
        members: [
            { id: "m-1", side_id: "father", user_id: "me", role: "party", is_admin: true, created_at: "" },
            { id: "m-2", side_id: "dept", user_id: "cw", role: "staff", is_admin: true, created_at: "" },
        ],
        invitations: [
            {
                id: "inv-1",
                case_id: "case-1",
                side_id: "father",
                email: "lawyer@example.com",
                role: "counsel",
                is_admin: false,
                invited_by: "me",
                status: "pending",
                expires_at: "2026-12-23T00:00:00Z",
                created_at: "",
            },
        ],
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = "/cases/case-1/people";
    mocks.getCaseDetail.mockResolvedValue(detail());
    mocks.getCaseBoard.mockRejectedValue(new Error("not in this test"));
    mocks.getCaseManifest.mockResolvedValue({
        flags: [
            { key: "f1", state: "open", severity: "high", title: "Lease page 4 missing" },
            { key: "f2", state: "resolved", severity: "high", title: "Old" },
        ],
        clocks: [],
    });
    mocks.getCaseRequestGaps.mockResolvedValue({ counts: { gaps: 2 }, requests: [] });
});

/** The People tab inside the frame, as its route renders it. */
function People() {
    const { caseId, detail: data, reload } = useCaseWorkspace();
    return <CasePeople caseId={caseId} detail={data} onChanged={() => void reload()} />;
}

function Workspace({ caseId = "case-1" }: { caseId?: string }) {
    return (
        <CaseWorkspace caseId={caseId}>
            <People />
        </CaseWorkspace>
    );
}

describe("CaseWorkspace", () => {
    it("groups the case tabs by stage, marks the open one and counts only what needs action", async () => {
        render(<Workspace />);
        await screen.findByRole("heading", { name: "People on this case" });
        const nav = screen.getByRole("navigation", { name: "Case" });
        const links = within(nav).getAllByRole("link");
        expect(links.map((link) => link.textContent?.replace(/\d+$/, ""))).toEqual([
            "Overview",
            "Add documents",
            "Documents",
            "Records requests",
            "Timeline",
            "Court orders",
            "To-dos and deadlines",
            "Visits and family time",
            "Plan, barriers and help",
            "What's missing",
            "Proof",
            "Search",
            "Write",
            "Report and export",
            "People and settings",
        ]);
        expect(within(nav).getByRole("link", { name: "People and settings" })).toHaveAttribute("aria-current", "page");
        expect(within(nav).getByRole("link", { name: "Documents" })).toHaveAttribute("href", "/cases/case-1/documents");
        expect(await within(nav).findByRole("link", { name: "What's missing, 1 open problems" })).toBeInTheDocument();
        expect(within(nav).getByRole("link", { name: "Records requests, 2 requests with gaps" })).toBeInTheDocument();
        // No number on a tab with nothing to act on.
        expect(within(nav).getByRole("link", { name: "Documents" }).textContent).toBe("Documents");
    });

    it("leaves case-type tabs off a case that has none", async () => {
        mocks.getCaseDetail.mockResolvedValue(detail({ case_type: "housing_eviction" }));
        render(<Workspace />);
        await screen.findByRole("heading", { name: "People on this case" });
        const nav = screen.getByRole("navigation", { name: "Case" });
        expect(within(nav).queryByRole("link", { name: "Visits and family time" })).toBeNull();
        expect(within(nav).queryByRole("link", { name: "Plan, barriers and help" })).toBeNull();
        expect(within(nav).getByRole("link", { name: "Timeline" })).toBeInTheDocument();
    });

    it("says so when a case-type tab is opened on a case without it", async () => {
        mocks.pathname = "/cases/case-1/visits";
        mocks.getCaseDetail.mockResolvedValue(detail({ case_type: "family" }));
        render(
            <CaseWorkspace caseId="case-1">
                <CaseTabContent tab="visits" />
            </CaseWorkspace>,
        );
        expect(await screen.findByRole("alert")).toHaveTextContent("Visits and family time is not part of this kind of case");
    });

    it("puts Overview and the four stages in the phone's bottom bar", async () => {
        mocks.pathname = "/cases/case-1/proof";
        render(<Workspace />);
        await screen.findByRole("heading", { name: "People on this case" });
        const bar = screen.getByRole("navigation", { name: "Case stages" });
        const links = within(bar).getAllByRole("link");
        expect(links.map((link) => link.textContent)).toEqual(["Overview", "Gather", "Understand", "Check", "Act"]);
        expect(within(bar).getByRole("link", { name: "Check" })).toHaveAttribute("aria-current", "page");
        expect(within(bar).getByRole("link", { name: "Act" })).toHaveAttribute("href", "/cases/case-1/write");
        const row = screen.getByRole("navigation", { name: "Tabs in this stage" });
        expect(within(row).getAllByRole("link").map((link) => link.textContent)).toEqual(["Missing1", "Proof", "Search"]);
        expect(within(row).getByRole("link", { name: "What's missing, 1 open problems" })).toBeInTheDocument();
    });

    it("shows every side, the caller's first, with members by role only", async () => {
        render(<Workspace />);
        const sides = await screen.findByRole("heading", { name: "People on this case" });
        const list = within(sides.parentElement as HTMLElement).getAllByRole("listitem", {
            name: undefined,
        });
        expect(list[0]).toHaveTextContent("Father (your side)");
        const father = screen.getByRole("list", { name: "Members of Father" });
        expect(father).toHaveTextContent("You · Party · Admin");
        const dept = screen.getByRole("list", { name: "Members of Department" });
        expect(dept).toHaveTextContent("Member · Staff · Admin");
        expect(dept).not.toHaveTextContent("cw");
        expect(screen.getByText("Nobody has joined yet.")).toBeInTheDocument();
        expect(screen.getByRole("list", { name: "Invitations to Father" })).toHaveTextContent(
            "lawyer@example.com",
        );
    });

    it("invites to the caller's own side by default", async () => {
        mocks.inviteToCase.mockResolvedValue({ id: "inv-2" });
        render(<Workspace />);
        await userEvent.type(await screen.findByLabelText("Email"), "aunt@example.com");
        await userEvent.click(screen.getByRole("button", { name: "Invite" }));
        await waitFor(() =>
            expect(mocks.inviteToCase).toHaveBeenCalledWith("case-1", {
                email: "aunt@example.com",
                role: "party",
            }),
        );
        expect(await screen.findByRole("status")).toHaveTextContent("aunt@example.com");
        expect(mocks.getCaseDetail).toHaveBeenCalledTimes(2);
    });

    it("offers an empty side as a target, with roles that fit it", async () => {
        mocks.inviteToCase.mockResolvedValue({ id: "inv-3" });
        render(<Workspace />);
        await userEvent.type(await screen.findByLabelText("Email"), "judge@example.com");
        await userEvent.click(screen.getByRole("button", { name: "Invite to" }));
        // Department has a member, so only the empty Court side is offered.
        expect(screen.queryByRole("menuitem", { name: "Department" })).toBeNull();
        await userEvent.click(screen.getByRole("menuitem", { name: "Court" }));
        await userEvent.click(screen.getByRole("button", { name: "Invite" }));
        await waitFor(() =>
            expect(mocks.inviteToCase).toHaveBeenCalledWith("case-1", {
                email: "judge@example.com",
                role: "judicial_officer",
                side_id: "court",
            }),
        );
    });

    it("lets a non-admin see the sides but not invite", async () => {
        mocks.getCaseDetail.mockResolvedValue(detail({ is_admin: false }));
        render(<Workspace />);
        expect(await screen.findByText(/Only an admin of your side/)).toBeInTheDocument();
        expect(screen.queryByLabelText("Email")).toBeNull();
        expect(screen.queryByRole("button", { name: /Cancel the invitation/ })).toBeNull();
    });

    it("answers a case the caller is not on the same as one that does not exist", async () => {
        mocks.getCaseDetail.mockRejectedValue(new MikeApiError({ message: "Case not found", status: 404 }));
        render(<Workspace caseId="case-x" />);
        expect(await screen.findByRole("alert")).toHaveTextContent("does not exist, or you are not on it");
    });

    it("shows the case assistant only when the build turns it on", async () => {
        render(<Workspace />);
        await screen.findByRole("heading", { name: "People on this case" });
        expect(screen.queryByRole("complementary", { name: "Case assistant" })).toBeNull();
    });

    it("puts the case assistant beside the workbench with the flag on", async () => {
        vi.stubEnv("NEXT_PUBLIC_NORA_CASE_ASSISTANT", "true");
        try {
            render(<Workspace />);
            expect(await screen.findByRole("complementary", { name: "Case assistant" })).toBeTruthy();
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
