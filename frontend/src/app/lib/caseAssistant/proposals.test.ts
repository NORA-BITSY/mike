import { CASE_ACTIONS } from "@mike/client";
import { describe, expect, it } from "vitest";
import { describeProposal, proposalExecutor, proposalFillView, proposalFormView } from "./proposals";

describe("proposal cards", () => {
    it("has a way forward for every change the assistant may propose", () => {
        for (const action of CASE_ACTIONS.filter((a) => a.effect === "change" || a.effect === "send")) {
            const ways = [proposalExecutor(action.id), proposalFillView(action.id), proposalFormView(action.id)].filter(
                (way) => way !== null,
            );
            expect(ways.length, action.id).toBe(1);
        }
    });

    it("says who will see the change, and names documents by title", () => {
        const card = describeProposal(
            "classify_document",
            { case_document_id: "d1", visibility: "shared", document_type_id: "order" },
            (id) => (id === "d1" ? "Sample Order" : null),
        );
        expect(card.title).toBe("Set a document's type");
        expect(card.audience).toBe("Visible to every side on this case.");
        expect(card.lines).toContainEqual({ label: "The case document, as listed or searched", value: "Sample Order" });
        expect(card.lines.some((line) => line.value === "shared")).toBe(false);
    });

    it("asks for the typed word and names who a send reaches", () => {
        const sign = describeProposal("sign_report", { as_of: "2026-01-02" }, () => null);
        expect(sign.confirmWord).toBe("sign");
        expect(sign.audience).toBe("Every side on this case will see your sign-off.");
        const invite = describeProposal("invite_member", { email: "a@b.org", role: "counsel" }, () => null);
        expect(invite.audience).toMatch(/An email goes to a@b.org. Once they accept, they see everything your side sees./);
        expect(describeProposal("record_fact", { visibility: "side" }, () => null).confirmWord).toBeNull();
    });
});
