import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
    CASE_SIDE_KINDS,
    CASE_TYPES,
    PARTY_ROLES,
    PRACTICE_AREA_OF,
    ROLES_FOR_SIDE,
    ROLE_LABELS,
    SUGGESTED_PARTY_ROLES,
    partyRoleOptions,
    roleFits,
} from "./caseLabels";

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

describe("party roles and practice areas", () => {
    const backend = (file: string) =>
        readFileSync(path.resolve(__dirname, `../../../../../backend/src/modules/cases/${file}`), "utf8");
    const quoted = (text: string) => [...text.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    const block = (text: string, start: string) => {
        const from = text.indexOf(start);
        return text.slice(from, text.indexOf("};", from));
    };

    it("offers the same case types and practice areas as the backend", () => {
        const types = backend("cases.caseTypes.ts");
        const list = types.slice(types.indexOf("export const CASE_TYPES"), types.indexOf("] as const", types.indexOf("export const CASE_TYPES")));
        expect([...CASE_TYPES].sort()).toEqual(quoted(list).sort());
        for (const line of block(types, "export const PRACTICE_AREA_OF").split("\n").slice(1)) {
            const m = line.match(/^\s*([a-z_]+): "([a-z_]+)"/);
            if (m) expect(PRACTICE_AREA_OF[m[1] as keyof typeof PRACTICE_AREA_OF], m[1]).toBe(m[2]);
        }
    });

    it("labels every party role the backend accepts and suggests the same roles", () => {
        const parties = backend("cases.parties.ts");
        const roles = parties.slice(parties.indexOf("export const PARTY_ROLES"), parties.indexOf("] as const", parties.indexOf("export const PARTY_ROLES")));
        expect([...PARTY_ROLES].sort()).toEqual(quoted(roles).sort());
        for (const line of block(parties, "export const SUGGESTED_PARTY_ROLES").split("\n").slice(1)) {
            const m = line.match(/^\s*([a-z_]+): \[(.*)\],/);
            if (m) expect([...SUGGESTED_PARTY_ROLES[m[1] as keyof typeof SUGGESTED_PARTY_ROLES]], m[1]).toEqual(quoted(m[2]));
        }
    });

    it("offers suggested roles first and every role once", () => {
        const options = partyRoleOptions("housing_eviction");
        expect(options.slice(0, 2)).toEqual(["tenant", "landlord"]);
        expect(new Set(options).size).toBe(PARTY_ROLES.length);
    });
});
