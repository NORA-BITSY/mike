import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseMember, CaseMembership, CaseParties as View, CaseSide } from "@/app/lib/mikeApi";
import { CaseParties, sideRoleLabel } from "./CaseParties";

const mocks = vi.hoisted(() => ({
    listCaseParties: vi.fn(),
    addCaseParty: vi.fn(),
    removeCaseParty: vi.fn(),
    setCaseSideRole: vi.fn(),
}));

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    ...mocks,
}));

// Made-up eviction case: the tenant's side, the landlord nobody has joined
// for yet, and a court side with a clerk on it.
const SEAT: CaseMembership = {
    case_id: "case-1",
    title: "Sample Holdings v. Doe",
    jurisdiction: "us-wi",
    case_number: null,
    status: "active",
    created_at: "",
    updated_at: "",
    member_id: "m-1",
    side_id: "tenant",
    side_kind: "parent",
    side_label: "Tenant",
    role: "party",
    is_admin: true,
    case_type: "housing_eviction",
};
const SIDES: CaseSide[] = [
    { id: "tenant", kind: "parent", label: "Tenant", party_role: "tenant", created_at: "" },
    { id: "landlord", kind: "agency", label: "Landlord", party_role: null, created_at: "" },
    { id: "court", kind: "court", label: "Court", party_role: "court", created_at: "" },
];
const MEMBERS: CaseMember[] = [
    { id: "m-1", side_id: "tenant", user_id: "me", role: "party", is_admin: true, created_at: "" },
    { id: "m-2", side_id: "court", user_id: "clerk", role: "clerk", is_admin: true, created_at: "" },
];
const VIEW: View = {
    practice_area: "housing",
    suggested_roles: ["tenant", "landlord", "plaintiff", "defendant", "court"],
    parties: [
        { id: "p-1", side_id: "landlord", name: "Sample Holdings LLC", entity: "organization", party_role: null, added_by: "me", created_at: "" },
        { id: "p-2", side_id: "court", name: "Sample County Circuit Court", entity: "government", party_role: null, added_by: "clerk", created_at: "" },
    ],
};

function renderParties(onSidesChanged = vi.fn()) {
    render(<CaseParties caseId="case-1" seat={SEAT} sides={SIDES} members={MEMBERS} onSidesChanged={onSidesChanged} />);
    return onSidesChanged;
}

describe("CaseParties", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.listCaseParties.mockResolvedValue(VIEW);
    });

    it("lists each side's parties and offers changes only where the side is the caller's or empty", async () => {
        renderParties();
        const landlord = await screen.findByRole("list", { name: "Parties of Landlord" });
        expect(landlord).toHaveTextContent("Sample Holdings LLC");
        expect(landlord).toHaveTextContent("Company or organization");
        expect(within(landlord).getByRole("button", { name: "Remove Sample Holdings LLC" })).toBeInTheDocument();

        const court = screen.getByRole("list", { name: "Parties of Court" });
        expect(within(court).queryByRole("button")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Role of Court" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Role of Landlord" })).toBeInTheDocument();
    });

    it("names a party with no account on a side nobody has joined", async () => {
        mocks.addCaseParty.mockResolvedValue({});
        renderParties();
        await screen.findByRole("list", { name: "Parties of Landlord" });
        await userEvent.type(screen.getByLabelText("Name"), "Pat Sample");
        await userEvent.click(screen.getByRole("button", { name: "On the side of" }));
        const menu = screen.getAllByRole("menuitem").map((item) => item.textContent);
        expect(menu).toEqual(["Tenant", "Landlord"]);
        await userEvent.click(screen.getByRole("menuitem", { name: "Landlord" }));
        await userEvent.click(screen.getByRole("button", { name: "Add party" }));
        await waitFor(() =>
            expect(mocks.addCaseParty).toHaveBeenCalledWith("case-1", {
                side_id: "landlord",
                name: "Pat Sample",
                entity: "person",
            }),
        );
        expect(mocks.listCaseParties).toHaveBeenCalledTimes(2);
    });

    it("sets the role of an empty side, offering the practice area's roles first", async () => {
        mocks.setCaseSideRole.mockResolvedValue({ side_id: "landlord", party_role: "landlord" });
        const changed = renderParties();
        await screen.findByRole("list", { name: "Parties of Landlord" });
        await userEvent.click(screen.getByRole("button", { name: "Role of Landlord" }));
        const roles = screen.getAllByRole("menuitem").map((item) => item.textContent);
        expect(roles.slice(0, 2)).toEqual(["Tenant", "Landlord"]);
        await userEvent.click(screen.getByRole("menuitem", { name: "Landlord" }));
        await waitFor(() => expect(mocks.setCaseSideRole).toHaveBeenCalledWith("case-1", "landlord", "landlord"));
        expect(changed).toHaveBeenCalled();
    });

    it("labels a side by its role, or by its kind when it has none", () => {
        expect(sideRoleLabel({ kind: "agency", party_role: "landlord" })).toBe("Landlord");
        expect(sideRoleLabel({ kind: "agency", party_role: null })).toBe("Agency, company or organization");
        expect(sideRoleLabel({ kind: "parent" } as CaseSide)).toBe("Individual party");
    });
});
