import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CASE_SIDE_KINDS, ROLES_FOR_SIDE, ROLE_LABELS, roleFits } from "./caseLabels";

// The form only offers what the server accepts. The server's own copy of the
// table (cases.service.ts) is in turn checked against the SQL rule.
describe("the role table", () => {
    const service = readFileSync(
        path.resolve(__dirname, "../../../../../backend/src/modules/cases/cases.service.ts"),
        "utf8",
    );
    const table = service.slice(
        service.indexOf("export const ROLES_FOR_SIDE"),
        service.indexOf("};", service.indexOf("export const ROLES_FOR_SIDE")),
    );

    it.each(CASE_SIDE_KINDS)("matches the backend for a %s side", (kind) => {
        const line = table.split("\n").find((l) => l.trim().startsWith(`${kind}:`));
        expect(line, `no ${kind} row in the backend table`).toBeDefined();
        const roles = [...(line as string).matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
        expect([...roles].sort()).toEqual([...ROLES_FOR_SIDE[kind]].sort());
    });

    it("labels every role and refuses a role off its side", () => {
        for (const roles of Object.values(ROLES_FOR_SIDE)) {
            for (const role of roles) expect(ROLE_LABELS[role]).toBeTruthy();
        }
        expect(roleFits("court", "party")).toBe(false);
        expect(roleFits("agency", "staff")).toBe(true);
    });
});
