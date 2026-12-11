import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PackDraftEditor } from "./PackDraftEditor";

vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })),
);

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    getPackDraft: vi.fn(),
    addPackDraftEdit: vi.fn(),
    revertPackDraftEdit: vi.fn(),
    listCases: vi.fn(),
    previewPackDraft: vi.fn(),
    exportPackDraft: vi.fn(),
    discardPackDraft: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/jurisdiction-packs/drafts/d1",
    useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    ...mocks,
}));

const verification = { status: "partial", method: "official-listing-via-search", checkedOn: "2026-12-09", sources: ["https://wicourts.gov/forms"], note: "Listed." };
const VIEW = {
    draft: { id: "d1", pack_id: "us-wi-chips", base_version: "0.1.0", version: "0.2.0", note: "", discarded_at: null, created_at: "2026-12-10T00:00:00Z" },
    edits: [
        { id: "e1", file: "pack", op: "set", path: "/settings/clockWarningDays", value: 45, reverts_id: null, reason: "Longer warning", created_at: "2026-12-10T01:00:00Z", state: "applied" },
    ],
    rejected: [],
    files: {
        pack: {
            settings: { clockWarningDays: 45 },
            documents: [{ id: "chips_petition", title: "Petition", level: "required", requirement: verification }],
            clocks: [],
        },
        manifest: { nodes: [] },
        flags: { nodes: [] },
    },
    problems: [{ check: "verification", message: "chips_petition requirement: needs a source." }],
    base_problems: 0,
};

describe("PackDraftEditor", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getPackDraft.mockResolvedValue(VIEW);
        mocks.listCases.mockResolvedValue([{ case_id: "c1", title: "In re A.B." }]);
        mocks.addPackDraftEdit.mockResolvedValue({ edit_id: "e2", problems: [] });
    });

    it("shows problems and history, and saves a verification change with its reason", async () => {
        render(<PackDraftEditor draftId="d1" />);
        expect(await screen.findByText("1 problem")).toBeInTheDocument();
        expect(screen.getByText("Longer warning")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: /chips_petition/ }));
        await userEvent.type(screen.getByLabelText("What was checked"), " Read again.");
        await userEvent.click(screen.getByRole("button", { name: "Save verification" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Say why the change is made.");
        expect(mocks.addPackDraftEdit).not.toHaveBeenCalled();
        await userEvent.type(screen.getByLabelText("Why"), "Re-checked the listing");
        await userEvent.click(screen.getByRole("button", { name: "Save verification" }));
        expect(mocks.addPackDraftEdit).toHaveBeenCalledWith("d1", {
            file: "pack",
            op: "set",
            path: "/documents/0/requirement",
            value: { ...verification, note: "Listed. Read again." },
            reason: "Re-checked the listing",
        });
    });

    it("refuses invalid JSON before sending, and reverts an applied change", async () => {
        mocks.revertPackDraftEdit.mockResolvedValue({ edit_id: "e3" });
        render(<PackDraftEditor draftId="d1" />);
        await userEvent.click(await screen.findByRole("button", { name: "Settings" }));
        await userEvent.click(within(screen.getByRole("list", { name: "Settings entries" })).getByRole("button"));
        const json = screen.getByLabelText("Entry (JSON)");
        await userEvent.clear(json);
        await userEvent.type(json, "not json");
        await userEvent.type(screen.getByLabelText("Why"), "x");
        await userEvent.click(screen.getByRole("button", { name: "Save entry" }));
        expect(await screen.findByRole("alert")).toHaveTextContent(/not valid JSON/);
        expect(mocks.addPackDraftEdit).not.toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Revert" }));
        expect(mocks.revertPackDraftEdit).toHaveBeenCalledWith("d1", "e1");
    });

    it("previews the draft on a case and lists what changes", async () => {
        mocks.previewPackDraft.mockResolvedValue({
            case_id: "c1",
            as_of: "2026-12-10",
            diff: {
                flags: { added: [], removed: [], unchanged: 3, changed: [{ before: { key: "k", type: "missing", severity: "high", title: "Petition missing", state: "open" }, after: { key: "k", type: "missing", severity: "medium", title: "Petition missing", state: "open" } }] },
                documents: { added: [], removed: [], changed: [], unchanged: 2 },
                clocks: { added: [], removed: [], changed: [], unchanged: 1 },
            },
        });
        render(<PackDraftEditor draftId="d1" />);
        await userEvent.click(await screen.findByRole("button", { name: "Preview" }));
        expect(mocks.previewPackDraft).toHaveBeenCalledWith("d1", { case_id: "c1" });
        expect(await screen.findByText("Changed: Petition missing: high → medium")).toBeInTheDocument();
        expect(screen.getByText("No change (2 the same).")).toBeInTheDocument();
    });
});
