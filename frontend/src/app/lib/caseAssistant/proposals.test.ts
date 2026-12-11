import { CASE_ACTIONS } from "@mike/client";
import { describe, expect, it } from "vitest";
import { describeProposal, proposalExecutor, proposalFormView } from "./proposals";

describe("proposal cards", () => {
    it("has a way forward for every change the assistant may propose", () => {
        for (const action of CASE_ACTIONS.filter((a) => a.effect === "change" && a.phase <= 3)) {
            expect(proposalExecutor(action.id) !== null || proposalFormView(action.id) !== null, action.id).toBe(true);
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
});
