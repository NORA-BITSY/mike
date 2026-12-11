import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CaseMembership, CaseSide, CaseTracks as CaseTracksData } from "@/app/lib/mikeApi";
import { CaseTracks, bodyFromValues, label, type FieldSpec } from "./CaseTracks";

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
    getCaseTracks: vi.fn(),
    recordCaseTrackEntry: vi.fn(),
    respondToCaseEntry: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getCaseTracks: mocks.getCaseTracks,
    recordCaseTrackEntry: mocks.recordCaseTrackEntry,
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

const totals = (over: Partial<CaseTracksData["tracks"]["visitation"]["totals"]> = {}) => ({
    recorded: 0,
    held: 0,
    partly_held: 0,
    missed_parent: 0,
    missed_agency_side: 0,
    missed_other: 0,
    disputed: 0,
    minutes_held: 0,
    ...over,
});

const statement = (over: Record<string, unknown>) => ({
    entry_id: "e1",
    root_id: "e1",
    side_id: "dept",
    visibility: "shared" as const,
    created_at: "2025-10-01T00:00:00Z",
    stances: {},
    evidence_count: 0,
    detail: null,
    ...over,
});

function data(): CaseTracksData {
    return {
        case: seat,
        sides: sides.map((s) => ({ id: s.id, kind: s.kind, label: s.label, has_members: true })),
        pack: { id: "us-wi-chips", version: "0.1.0", status: "draft" },
        as_of: "2025-10-31",
        requirements: [{ id: "req-1", action: "Complete parenting classes", category: "service", visibility: "shared" }],
        orders: [],
        flags: [
            {
                key: "missing:suspension:c1:order",
                type: "missing",
                severity: "medium",
                ruleId: "us-wi-chips@0.1.0/flags/f015",
                target: { kind: "suspension", id: "c1", instanceKey: "order" },
                owner: "agency",
                title: "No order named for the suspension: visitation suspended since 2025-09-25",
                clearedBy: "Name the order that suspended visitation, or record the court order that did.",
                evidence: {},
                state: "open",
                resolution_entry_ids: [],
            },
        ],
        tracks: {
            as_of: "2025-10-31",
            visitation: {
                status: "suspended",
                window_days: 30,
                visits: [],
                visit_drafts: [],
                totals: totals({ recorded: 3, held: 1, missed_agency_side: 2 }),
                window: totals(),
                changes: [
                    {
                        ...statement({ entry_id: "c1", root_id: "c1" }),
                        change: "suspended",
                        effective_on: "2025-09-25",
                        ends_on: null,
                        reason: "Memo",
                        authority: "agency_decision",
                        order_id: null,
                        notice_given_on: null,
                        disputed: false,
                    },
                ],
                change_drafts: [],
                suspensions: [
                    {
                        id: "c1",
                        entry_id: "c1",
                        started_on: "2025-09-25",
                        ended_on: null,
                        in_effect: true,
                        days: 36,
                        reason: "Memo",
                        authority: "agency_decision",
                        order_id: null,
                        notice_given_on: null,
                    },
                ],
                by_requirement: [],
            },
            permanency: {
                current: null,
                history: [],
                drafts: [],
                conflict: false,
                goal_changed_without_order: false,
                out_of_home: true,
                removed_on: "2024-03-01",
                days_in_care_last_22_months: 609,
                months_in_care_last_22_months: 20,
                fifteen_of_22_on: "2025-06-01",
                conditions_for_return: [],
            },
            barriers: [
                {
                    ...statement({ entry_id: "b1", root_id: "b1", side_id: "father" }),
                    category: "transportation",
                    text: "No car",
                    raised_on: "2025-09-01",
                    status: "open",
                    requirement_ids: ["req-1"],
                    assistance_needed: null,
                    substantiation: "confirmed",
                    assistance_ids: [],
                    addressed: false,
                    days_open: 60,
                },
            ],
            barrier_drafts: [],
            assistance: [],
            assistance_drafts: [],
            communications: [],
            communication_drafts: [],
        },
    };
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getCaseTracks.mockResolvedValue(data());
});

describe("label and bodyFromValues", () => {
    it("reads values as words", () => {
        expect(label("not_provided")).toBe("Not provided");
        expect(label(null)).toBe("");
    });

    it("leaves out empty and hidden fields, and types numbers and lists", () => {
        const fields: FieldSpec[] = [
            { name: "on", label: "Date", kind: "date" },
            { name: "status", label: "Status", kind: "select" },
            { name: "cause", label: "Cause", kind: "select", when: (v) => v.status !== "held" },
            { name: "minutes_held", label: "Minutes", kind: "number" },
            { name: "requirement_ids", label: "Requirements", kind: "multi" },
            { name: "detail", label: "Detail", kind: "textarea" },
        ];
        expect(
            bodyFromValues(fields, { on: "2025-10-08", status: "held", cause: "agency", minutes_held: "60", requirement_ids: [], detail: " " }),
        ).toEqual({ on: "2025-10-08", status: "held", minutes_held: 60 });
    });
});

describe("CaseTracks", () => {
    it("shows only the tracks the case type keeps", async () => {
        mocks.getCaseTracks.mockResolvedValue({
            ...data(),
            case: { ...seat, case_type: "housing_eviction" },
            pack: null,
            track_groups: ["communications"],
        });
        render(<CaseTracks caseId="case-1" seat={seat} sides={sides} />);
        expect(await screen.findByRole("heading", { name: "Messages" })).toBeInTheDocument();
        expect(screen.queryByText("Visitation is suspended.")).not.toBeInTheDocument();
        expect(screen.queryByRole("radio", { name: /Visits/ })).not.toBeInTheDocument();
    });

    it("shows the visitation track with its flags and suspension", async () => {
        render(<CaseTracks caseId="case-1" seat={seat} sides={sides} />);
        expect(await screen.findByText("Visitation is suspended.")).toBeInTheDocument();
        expect(screen.getByText(/No order named for the suspension/)).toBeInTheDocument();
        expect(screen.getByText(/From 2025-09-25, still in effect: 36 days/)).toBeInTheDocument();
        expect(screen.getByText(/3 recorded: 1 held/)).toBeInTheDocument();
    });

    it("lets another side confirm a statement", async () => {
        mocks.respondToCaseEntry.mockResolvedValue({});
        const user = userEvent.setup();
        render(<CaseTracks caseId="case-1" seat={seat} sides={sides} />);
        await screen.findByText("Visitation is suspended.");
        await user.click(screen.getByRole("button", { name: "Confirm" }));
        expect(mocks.respondToCaseEntry).toHaveBeenCalledWith("case-1", "c1", { response: "confirm", text: undefined });
    });

    it("records a barrier as a private draft by default", async () => {
        mocks.recordCaseTrackEntry.mockResolvedValue({ entry_id: "new" });
        const user = userEvent.setup();
        render(<CaseTracks caseId="case-1" seat={seat} sides={sides} />);
        await screen.findByText("Visitation is suspended.");
        await user.click(screen.getByRole("button", { name: "Barriers" }));
        expect(screen.getByText(/Transportation: No car/)).toBeInTheDocument();
        expect(screen.getByText(/Confirmed by another side/)).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Record a barrier" }));
        const submit = screen.getByRole("button", { name: "Record barrier" });
        expect(submit).toBeDisabled();
        await user.click(screen.getByRole("button", { name: "Kind of barrier" }));
        await user.click(await screen.findByRole("menuitem", { name: "Housing" }));
        await user.type(screen.getByLabelText("Raised on"), "2025-10-01");
        await user.type(screen.getByLabelText("What stands in the way"), "Shelter closes at 6");
        await user.click(screen.getByLabelText("Complete parenting classes"));
        await user.click(submit);
        expect(mocks.recordCaseTrackEntry).toHaveBeenCalledWith("case-1", "barriers", {
            category: "housing",
            raised_on: "2025-10-01",
            text: "Shelter closes at 6",
            requirement_ids: ["req-1"],
            visibility: "side",
        });
    });

    it("shows time out of home on the permanency track", async () => {
        const user = userEvent.setup();
        render(<CaseTracks caseId="case-1" seat={seat} sides={sides} />);
        await screen.findByText("Visitation is suspended.");
        await user.click(screen.getByRole("button", { name: "Permanency" }));
        expect(screen.getByText("No permanency goal recorded.")).toBeInTheDocument();
        expect(screen.getByText(/15 of the most recent 22 months reached on 2025-06-01/)).toBeInTheDocument();
    });
});
