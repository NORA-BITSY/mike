import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AlphaBanner } from "./AlphaBanner";
import { ALPHA_BANNER_DISMISS_KEY } from "./alphaNotice";

describe("AlphaBanner", () => {
    beforeEach(() => {
        window.sessionStorage.clear();
    });

    it("says NORA is an alpha, not legal advice, and links feedback and the draft privacy policy", () => {
        render(<AlphaBanner />);
        const region = screen.getByRole("region", { name: "Alpha notice" });
        expect(region).toHaveTextContent("in alpha and may contain errors");
        expect(region).toHaveTextContent("not legal advice and does not replace a lawyer");
        expect(screen.getByRole("link", { name: "Send feedback" }).getAttribute("href")).toMatch(
            /^mailto:patrick@norafoundation\.io\?subject=/,
        );
        expect(screen.getByRole("link", { name: "Privacy policy (draft)" })).toHaveAttribute("href", "/privacy");
    });

    it("hides for the rest of the session when dismissed, and returns in a new session", async () => {
        const { unmount } = render(<AlphaBanner />);
        await userEvent.click(screen.getByRole("button", { name: "Hide alpha notice for this session" }));
        expect(screen.queryByRole("region", { name: "Alpha notice" })).toBeNull();
        expect(window.sessionStorage.getItem(ALPHA_BANNER_DISMISS_KEY)).toBe("1");
        unmount();

        render(<AlphaBanner />);
        expect(screen.queryByRole("region", { name: "Alpha notice" })).toBeNull();

        window.sessionStorage.clear();
        render(<AlphaBanner />);
        expect(screen.getByRole("region", { name: "Alpha notice" })).toBeInTheDocument();
    });
});
