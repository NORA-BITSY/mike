import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
    CASE_ACTIONS,
    CASE_VIEWS,
    caseActionById,
    caseActionConfirmed,
    caseActionNeedsConfirmation,
    caseActionsThroughPhase,
    isCaseViewId,
} from "./caseActions";

const ROUTES_FILE = resolve(__dirname, "../../../backend/src/modules/cases/cases.routes.ts");

/** "METHOD /cases/..." for every route the cases router mounts. */
function mountedCaseRoutes(): Set<string> {
    const source = readFileSync(ROUTES_FILE, "utf8");
    const routes = new Set<string>();
    const pattern = /casesRouter\.(get|post|put|patch|delete)\(\s*"([^"]+)"/g;
    for (const match of source.matchAll(pattern)) {
        routes.add(`${match[1].toUpperCase()} /cases${match[2] === "/" ? "" : match[2]}`.toLowerCase());
    }
    return routes;
}

describe("case action registry", () => {
    it("has unique ids", () => {
        const ids = CASE_ACTIONS.map((action) => action.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("names only API calls the cases router really mounts", () => {
        const routes = mountedCaseRoutes();
        expect(routes.size).toBeGreaterThan(20);
        for (const action of CASE_ACTIONS) {
            if (!action.via.includes("/cases")) continue;
            expect(routes, `${action.id}: ${action.via}`).toContain(action.via.toLowerCase());
        }
    });

    it("never lets the assistant change or send without the person confirming", () => {
        for (const action of CASE_ACTIONS) {
            const writes = action.effect === "change" || action.effect === "send";
            expect(caseActionNeedsConfirmation(action), action.id).toBe(writes);
            if (writes) {
                // A write over HTTP GET would be a bug in the registry; exports
                // are the deliberate exception (they hand a file to the person).
                expect(action.via.startsWith("GET ") && !action.id.startsWith("export_"), action.id).toBe(false);
            }
        }
    });

    it("asks for a typed word before anything is sent, and only then", () => {
        for (const action of CASE_ACTIONS) {
            if (action.effect === "send") {
                expect(action.confirmWord, action.id).toMatch(/^[a-z]+$/);
                expect(caseActionConfirmed(action, ""), action.id).toBe(false);
                expect(caseActionConfirmed(action, ` ${action.confirmWord!.toUpperCase()} `), action.id).toBe(true);
                expect(caseActionConfirmed(action, "yes"), action.id).toBe(false);
            } else {
                expect(action.confirmWord, action.id).toBeUndefined();
                expect(caseActionConfirmed(action, null), action.id).toBe(true);
            }
        }
    });

    it("keeps phase 1 to navigation and reading", () => {
        const phaseOne = caseActionsThroughPhase(1);
        expect(phaseOne.length).toBeGreaterThan(0);
        for (const action of phaseOne) {
            expect(["navigate", "read"], action.id).toContain(action.effect);
        }
    });

    it("asks for a visibility on every shared-or-side write", () => {
        for (const action of CASE_ACTIONS) {
            const visibility = action.params.find((param) => param.name === "visibility");
            if (visibility) expect(visibility.values).toEqual(["side", "shared"]);
        }
    });

    it("offers every view to the navigate action", () => {
        const navigate = caseActionById("navigate");
        const values = navigate?.params.find((param) => param.name === "view")?.values;
        expect(values).toEqual(CASE_VIEWS.map((view) => view.id));
        expect(isCaseViewId("case.search")).toBe(true);
        expect(isCaseViewId("case.nowhere")).toBe(false);
    });
});
