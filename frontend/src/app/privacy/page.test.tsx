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

describe("ResearchWorkbenchNotice", () => {
    it("links to the privacy policy", () => {
        render(<ResearchWorkbenchNotice />);
        expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute(
            "href",
            "/privacy",
        );
    });
});
