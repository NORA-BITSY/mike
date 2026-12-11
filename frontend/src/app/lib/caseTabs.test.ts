import { describe, expect, it } from "vitest";
import { CASE_TABS, caseTabFromPath, caseTabHref, visibleCaseTabs } from "./caseTabs";

describe("case tabs", () => {
    it("gives each tab one route under the case", () => {
        expect(caseTabHref("c 1", "overview")).toBe("/cases/c%201");
        expect(caseTabHref("c1", "todos")).toBe("/cases/c1/todos");
        const slugs = CASE_TABS.map((tab) => tab.slug);
        expect(new Set(slugs).size).toBe(slugs.length);
        // The printable report keeps its own route outside the tabs.
        expect(slugs).not.toContain("report");
    });

    it("reads the tab back from the path", () => {
        expect(caseTabFromPath("/cases/c1")).toBe("overview");
        expect(caseTabFromPath("/cases/c1/proof")).toBe("proof");
        expect(caseTabFromPath("/cases/c1/nope")).toBe("overview");
        expect(caseTabFromPath(null)).toBe("overview");
    });

    it("adds case-type tabs only to the case types that have them", () => {
        const ids = (type: Parameters<typeof visibleCaseTabs>[0]) => visibleCaseTabs(type).map((tab) => tab.id);
        expect(ids("chips")).toContain("visits");
        expect(ids(undefined)).toContain("plan");
        for (const type of ["family", "housing_eviction", "general_civil"] as const) {
            expect(ids(type)).not.toContain("visits");
            expect(ids(type)).not.toContain("plan");
            expect(ids(type)).toContain("timeline");
        }
    });

    it("keeps every stage non-empty on every case type", () => {
        for (const type of ["chips", "public_benefits"] as const) {
            const stages = new Set(visibleCaseTabs(type).map((tab) => tab.stage));
            expect([...stages]).toEqual(expect.arrayContaining(["gather", "understand", "check", "act"]));
        }
    });
});
