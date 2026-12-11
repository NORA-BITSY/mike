import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AlphaAcknowledgementGate } from "./AlphaAcknowledgementGate";

const mocks = vi.hoisted(() => ({
    getNoticeAcknowledgement: vi.fn(),
    acknowledgeNotice: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getNoticeAcknowledgement: mocks.getNoticeAcknowledgement,
    acknowledgeNotice: mocks.acknowledgeNotice,
}));

function renderGate() {
    return render(
        <AlphaAcknowledgementGate>
            <p>Case workspace</p>
        </AlphaAcknowledgementGate>,
    );
}

describe("AlphaAcknowledgementGate", () => {
    beforeEach(() => {
        mocks.getNoticeAcknowledgement.mockReset();
        mocks.acknowledgeNotice.mockReset();
    });

    it("opens the workspace straight away for a user who already acknowledged", async () => {
        mocks.getNoticeAcknowledgement.mockResolvedValue({
            notice_key: "nora-alpha-v1",
            acknowledged_at: "2026-12-11T10:00:00Z",
        });
        renderGate();
        expect(await screen.findByText("Case workspace")).toBeInTheDocument();
        expect(mocks.getNoticeAcknowledgement).toHaveBeenCalledWith("nora-alpha-v1");
        expect(screen.queryByRole("checkbox")).toBeNull();
    });

    it("asks first-time users to confirm before showing the workspace", async () => {
        mocks.getNoticeAcknowledgement.mockResolvedValue({ notice_key: "nora-alpha-v1", acknowledged_at: null });
        mocks.acknowledgeNotice.mockResolvedValue({
            notice_key: "nora-alpha-v1",
            acknowledged_at: "2026-12-11T10:00:00Z",
        });
        renderGate();
        const heading = await screen.findByRole("heading", { name: "Before you open a case" });
        expect(heading).toBeInTheDocument();
        expect(screen.queryByText("Case workspace")).toBeNull();
        expect(screen.getByText(/research tool, not legal advice/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "privacy policy (draft)" })).toHaveAttribute("href", "/privacy");

        const continueButton = screen.getByRole("button", { name: "Continue" });
        expect(continueButton).toBeDisabled();
        await userEvent.click(screen.getByRole("checkbox"));
        await userEvent.click(continueButton);

        expect(mocks.acknowledgeNotice).toHaveBeenCalledWith("nora-alpha-v1");
        expect(await screen.findByText("Case workspace")).toBeInTheDocument();
    });

    it("keeps the workspace closed and says so when saving fails", async () => {
        mocks.getNoticeAcknowledgement.mockRejectedValue(new Error("offline"));
        mocks.acknowledgeNotice.mockRejectedValue(new Error("offline"));
        renderGate();
        await userEvent.click(await screen.findByRole("checkbox"));
        await userEvent.click(screen.getByRole("button", { name: "Continue" }));
        await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
        expect(screen.queryByText("Case workspace")).toBeNull();
    });
});
