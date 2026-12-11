import { describe, expect, it } from "vitest";
import { parseCaseCommand, resolveDocumentRef, viewFromPhrase } from "./commands";
import { CASE_VIEWS } from "@mike/client";
import { caseViewTarget } from "./views";

describe("parseCaseCommand", () => {
    it.each([
        ["go to the documents tab", "case.documents"],
        ["take me to records requests", "case.requests"],
        ["open the report", "case.report"],
        ["Scores", "case.scores"],
        ["go to jurisdiction packs", "packs"],
        ["take me to visitation", "case.tracks"],
    ])("navigates for %s", (input, view) => {
        expect(parseCaseCommand(input)).toEqual({ kind: "action", actionId: "navigate", params: { view } });
    });

    it("keeps the person's own words as the search query", () => {
        expect(parseCaseCommand("Search for \"Hair Follicle\"")).toEqual({
            kind: "action",
            actionId: "search_documents",
            params: { query: "Hair Follicle" },
        });
        expect(parseCaseCommand("look up visit schedule")).toMatchObject({ params: { query: "visit schedule" } });
    });

    it("opens a document at a page", () => {
        expect(parseCaseCommand("open 3 page 12")).toEqual({
            kind: "action",
            actionId: "open_document",
            params: { ref: "3", page: 12 },
        });
        expect(parseCaseCommand("open doc permanency plan")).toEqual({
            kind: "action",
            actionId: "open_document",
            params: { ref: "permanency plan", page: null },
        });
    });

    it.each([
        ["list documents", "list_documents"],
        ["show the timeline", "show_timeline"],
        ["requirements", "show_requirements"],
        ["what's missing?", "show_request_gaps"],
    ])("reads for %s", (input, actionId) => {
        expect(parseCaseCommand(input)).toMatchObject({ kind: "action", actionId });
    });

    it("declines advice questions instead of guessing", () => {
        expect(parseCaseCommand("Should I appeal this order?")).toEqual({ kind: "advice" });
        expect(parseCaseCommand("what are my chances")).toEqual({ kind: "advice" });
    });

    it("says what it does not understand", () => {
        expect(parseCaseCommand("frobnicate")).toEqual({ kind: "unknown", text: "frobnicate" });
        expect(parseCaseCommand("help")).toEqual({ kind: "help" });
    });

    it("names no view for an unknown phrase", () => {
        expect(viewFromPhrase("the moon")).toBeNull();
    });
});

describe("resolveDocumentRef", () => {
    const docs = [
        { id: "a", title: "Permanency Plan" },
        { id: "b", title: "Permanency Hearing Order" },
        { id: "c", title: "Notice of Hearing" },
    ];

    it("reads a number from the last list", () => {
        expect(resolveDocumentRef("2", docs, docs)?.id).toBe("b");
        expect(resolveDocumentRef("9", docs, docs)).toBeNull();
    });

    it("needs exactly one title match", () => {
        expect(resolveDocumentRef("permanency plan", [], docs)?.id).toBe("a");
        expect(resolveDocumentRef("permanency", [], docs)).toBeNull();
    });
});

describe("caseViewTarget", () => {
    it("routes every case view to its tab", () => {
        expect(caseViewTarget("case.report", "c1")).toEqual({ kind: "route", href: "/cases/c1/report" });
        expect(caseViewTarget("case.documents", "c1")).toEqual({ kind: "route", href: "/cases/c1/documents" });
        expect(caseViewTarget("case.overview", "c1")).toEqual({ kind: "route", href: "/cases/c1" });
        expect(caseViewTarget("case.timeline", "c1").href).toBe("/cases/c1/timeline");
        expect(caseViewTarget("case.proof", "c1").href).toBe("/cases/c1/proof");
        expect(caseViewTarget("case.write", "c1").href).toBe("/cases/c1/write");
        expect(caseViewTarget("case.tracks", "c1", "chips").href).toBe("/cases/c1/visits");
        expect(caseViewTarget("case.tracks", "c1", "family").href).toBe("/cases/c1/timeline");
    });

    it("sends no case view to the bare case route except Overview", () => {
        for (const view of CASE_VIEWS) {
            if (view.scope !== "case" || view.id === "case.overview") continue;
            expect(caseViewTarget(view.id, "c1").href).not.toBe("/cases/c1");
        }
    });
});
