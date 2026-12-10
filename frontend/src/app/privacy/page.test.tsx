import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PrivacyPage from "./page";
import { ResearchWorkbenchNotice } from "@/app/components/shared/ResearchWorkbenchNotice";

describe("PrivacyPage", () => {
    it("renders without a signed-in user", () => {
        render(<PrivacyPage />);
        expect(
            screen.getByRole("heading", { level: 1, name: "Privacy policy" }),
        ).toBeInTheDocument();
    });

    it("states the Dropbox scopes the app requests", () => {
        render(<PrivacyPage />);
        expect(screen.getByText("files.metadata.read")).toBeInTheDocument();
        expect(screen.getByText("files.content.read")).toBeInTheDocument();
    });

    it("explains shared and side-private visibility", () => {
        render(<PrivacyPage />);
        expect(
            screen.getByRole("heading", { name: "Who can see what in a case" }),
        ).toBeInTheDocument();
        expect(screen.getByText(/Private to your side:/)).toBeInTheDocument();
    });
});

describe("PrivacyPage answers", () => {
    it("leaves no unanswered TODO on the page", () => {
        const { container } = render(<PrivacyPage />);
        expect(container.textContent).not.toMatch(/TODO/);
    });

    it("names the operator and the privacy contact", () => {
        render(<PrivacyPage />);
        expect(
            screen.getByText(/operated by James Patrick White/),
        ).toBeInTheDocument();
        expect(
            screen.getAllByRole("link", { name: "privacy@norafoundation.io" })[0],
        ).toHaveAttribute("href", "mailto:privacy@norafoundation.io");
    });

    it("states the minimum age that sign-up asks for", () => {
        render(<PrivacyPage />);
        expect(screen.getByText(/18 or older to create an/)).toBeInTheDocument();
    });
});

describe("ResearchWorkbenchNotice", () => {
    it("links to the privacy policy", () => {
        render(<ResearchWorkbenchNotice />);
        expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute(
            "href",
            "/privacy",
        );
    });
});
