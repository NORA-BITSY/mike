import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MikeApiError, type CaseDetail } from "@/app/lib/mikeApi";
import { CaseWorkspace } from "./CaseWorkspace";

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
    getCaseDetail: vi.fn(),
    inviteToCase: vi.fn(),
    cancelCaseInvitation: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/cases/case-1",
    useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "me" }, isAuthenticated: true, authLoading: false }),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseDetail: mocks.getCaseDetail,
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
    mocks.getCaseDetail.mockResolvedValue(detail());
});

describe("CaseWorkspace", () => {
    it("orders the page by stage and links each stage from the jump bar", async () => {
        render(<CaseWorkspace caseId="case-1" />);
        await screen.findByRole("heading", { name: "People on this case" });
        const nav = screen.getByRole("navigation", { name: "Case sections" });
        const links = within(nav).getAllByRole("link");
        expect(links.map((link) => link.textContent)).toEqual([
            "Gather",
            "Understand",
            "Check",
            "Act",
            "People",
        ]);
        const targets = links.map((link) => {
            const id = link.getAttribute("href")?.slice(1) ?? "";
            const target = document.getElementById(id);
            expect(target).not.toBeNull();
            return target as HTMLElement;
        });
        for (let i = 1; i < targets.length; i++) {
            expect(
                targets[i - 1].compareDocumentPosition(targets[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
            ).toBeTruthy();
        }
    });

    it("shows every side, the caller's first, with members by role only", async () => {
        render(<CaseWorkspace caseId="case-1" />);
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
        render(<CaseWorkspace caseId="case-1" />);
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
        render(<CaseWorkspace caseId="case-1" />);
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
        render(<CaseWorkspace caseId="case-1" />);
        expect(await screen.findByText(/Only an admin of your side/)).toBeInTheDocument();
        expect(screen.queryByLabelText("Email")).toBeNull();
        expect(screen.queryByRole("button", { name: /Cancel the invitation/ })).toBeNull();
    });

    it("answers a case the caller is not on the same as one that does not exist", async () => {
        mocks.getCaseDetail.mockRejectedValue(new MikeApiError({ message: "Case not found", status: 404 }));
        render(<CaseWorkspace caseId="case-x" />);
        expect(await screen.findByRole("alert")).toHaveTextContent("does not exist, or you are not on it");
    });

    it("shows the case assistant only when the build turns it on", async () => {
        render(<CaseWorkspace caseId="case-1" />);
        await screen.findByText("In re A.B.", { selector: "h1" });
        expect(screen.queryByRole("complementary", { name: "Case assistant" })).toBeNull();
    });

    it("puts the case assistant beside the workbench with the flag on", async () => {
        vi.stubEnv("NEXT_PUBLIC_NORA_CASE_ASSISTANT", "true");
        try {
            render(<CaseWorkspace caseId="case-1" />);
            expect(await screen.findByRole("complementary", { name: "Case assistant" })).toBeTruthy();
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
