import { renderHook } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const decide = vi.hoisted(() => vi.fn());
vi.mock("@/app/lib/mikeApi", () => ({ decideCaseAssistantProposal: decide }));

import {
    PREFILL_SAVED_EVENT,
    notePrefillSaved,
    offerCasePrefill,
    prefillChoice,
    prefillDate,
    takeCasePrefill,
    useCasePrefill,
} from "./prefill";

describe("filling forms from chat", () => {
    beforeEach(() => {
        decide.mockReset();
        takeCasePrefill("c1", ["record_order", "record_request"]);
    });

    it("hands a prefill offered before the form mounted to that form, once", () => {
        offerCasePrefill("c1", "p1", "record_order", { title: "T" });
        const apply = vi.fn();
        renderHook(() => useCasePrefill("c1", ["record_order"], apply));
        expect(apply).toHaveBeenCalledTimes(1);
        expect(apply.mock.calls[0][0]).toMatchObject({ proposalId: "p1", params: { title: "T" } });
        expect(takeCasePrefill("c1", ["record_order"])).toBeNull();
    });

    it("leaves a prefill for another form or another case alone", () => {
        const apply = vi.fn();
        renderHook(() => useCasePrefill("c1", ["record_order"], apply));
        act(() => offerCasePrefill("c2", "p2", "record_order", {}));
        act(() => offerCasePrefill("c1", "p3", "record_request", {}));
        expect(apply).not.toHaveBeenCalled();
        expect(takeCasePrefill("c1", ["record_request"])?.proposalId).toBe("p3");
    });

    it("keeps only values that fit the field", () => {
        expect(prefillDate({ d: "2026-01-02" }, "d")).toBe("2026-01-02");
        expect(prefillDate({ d: "tomorrow" }, "d")).toBe("");
        expect(prefillChoice({ k: "b" }, "k", ["a", "b"] as const, "a")).toBe("b");
        expect(prefillChoice({ k: 3 }, "k", ["a", "b"] as const, "a")).toBe("a");
    });

    it("notes a saved form as confirmed and tells the rail; a failed note stays quiet", async () => {
        const heard = vi.fn();
        window.addEventListener(PREFILL_SAVED_EVENT, heard);
        decide.mockResolvedValueOnce({});
        await notePrefillSaved({ caseId: "c1", proposalId: "p1" });
        expect(decide).toHaveBeenCalledWith("c1", "p1", "confirmed");
        expect(heard).toHaveBeenCalledTimes(1);
        decide.mockRejectedValueOnce(new Error("x"));
        await notePrefillSaved({ caseId: "c1", proposalId: "p2" });
        expect(heard).toHaveBeenCalledTimes(1);
        window.removeEventListener(PREFILL_SAVED_EVENT, heard);
    });
});
