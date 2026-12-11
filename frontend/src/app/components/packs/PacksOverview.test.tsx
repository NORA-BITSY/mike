import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PacksOverview, nextMinorVersion } from "./PacksOverview";

vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })),
);

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    listJurisdictionPacks: vi.fn(),
    listPackDrafts: vi.fn(),
    createPackDraft: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/jurisdiction-packs",
    useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listJurisdictionPacks: mocks.listJurisdictionPacks,
    listPackDrafts: mocks.listPackDrafts,
    createPackDraft: mocks.createPackDraft,
}));

describe("PacksOverview", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.listJurisdictionPacks.mockResolvedValue([{ id: "us-wi-chips", version: "0.1.0", status: "draft" }]);
        mocks.listPackDrafts.mockResolvedValue([
            { id: "d1", pack_id: "us-wi-chips", base_version: "0.1.0", version: "0.2.0", note: "Severity review", discarded_at: null, created_at: "2026-12-10T00:00:00Z" },
        ]);
    });

    it("suggests the next minor version", () => {
        expect(nextMinorVersion("0.1.0")).toBe("0.2.0");
        expect(nextMinorVersion("x")).toBe("");
    });

    it("lists drafts and bundled packs, and starts a draft of the next version", async () => {
        mocks.createPackDraft.mockResolvedValue({ id: "d2" });
        render(<PacksOverview />);
        expect(await screen.findByText("us-wi-chips 0.1.0 → 0.2.0")).toBeInTheDocument();
        expect(screen.getByText("Severity review")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: /new draft/i }));
        expect(screen.getByLabelText("New version")).toHaveValue("0.2.0");
        await userEvent.type(screen.getByLabelText("What this version is for"), "Forms check");
        await userEvent.click(screen.getByRole("button", { name: "Start draft" }));
        expect(mocks.createPackDraft).toHaveBeenCalledWith({
            pack_id: "us-wi-chips",
            base_version: "0.1.0",
            version: "0.2.0",
            note: "Forms check",
        });
        expect(mocks.push).toHaveBeenCalledWith("/jurisdiction-packs/drafts/d2");
    });
});
