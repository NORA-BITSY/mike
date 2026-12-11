import { describe, expect, it } from "vitest";
import {
    cellText,
    parseJsonText,
    rulesPath,
    sectionEntries,
    verificationDraft,
    verificationValue,
} from "./packSections";

const files = {
    pack: {
        settings: { clockWarningDays: 30 },
        documents: [
            { id: "chips_petition", title: "Petition", level: "required", requirement: { status: "partial" } },
        ],
        clocks: [{ id: "plea", title: "Plea hearing", authority: { verification: { status: "unverified" } } }],
        scoring: { items: [{ id: "s1", title: "Requirements settled" }] },
    },
    manifest: {
        nodes: [
            { type: "inputNode" },
            { type: "decisionTableNode", content: { rules: [{ _id: "m1", documentId: '"chips_petition"', scope: '"case"', when: "" }] } },
        ],
    },
    flags: { nodes: [{ type: "decisionTableNode", content: { rules: [{ _id: "f001", kind: '"document"', type: '"missing"', severity: '"high"', when: "present != true" }] } }] },
};

describe("pack sections", () => {
    it("addresses entries by JSON pointer in the right file", () => {
        expect(rulesPath(files.manifest)).toBe("/nodes/1/content/rules");
        expect(rulesPath({ nodes: [] })).toBeNull();
        const [doc] = sectionEntries("documents", files);
        expect(doc).toMatchObject({ path: "/documents/0", label: "chips_petition", verificationPath: "/documents/0/requirement" });
        expect(doc.detail).toBe("Petition · required · partial");
        expect(sectionEntries("clocks", files)[0].verificationPath).toBe("/clocks/0/authority/verification");
        expect(sectionEntries("manifestRules", files)[0]).toMatchObject({ path: "/nodes/1/content/rules/0", detail: "chips_petition · case" });
        expect(sectionEntries("flagRules", files)[0].detail).toBe("document → missing (high) · present != true");
        expect(sectionEntries("scoring", files)[0].path).toBe("/scoring/items/0");
        expect(sectionEntries("settings", files)[0].path).toBe("/settings");
        expect(sectionEntries("facts", files)).toEqual([]);
    });

    it("reads ZEN cells and round-trips a verification form", () => {
        expect(cellText('"missing"')).toBe("missing");
        expect(cellText("")).toBe("");
        const draft = verificationDraft({ status: "partial", method: "m", checkedOn: "2026-12-09", sources: ["https://wicourts.gov/a"], note: "n" });
        expect(draft.sources).toBe("https://wicourts.gov/a");
        expect(verificationValue({ ...draft, sources: " https://wicourts.gov/a \n\nhttps://wicourts.gov/b" }).sources).toEqual([
            "https://wicourts.gov/a",
            "https://wicourts.gov/b",
        ]);
        expect(verificationDraft({ status: "bogus" }).status).toBe("unverified");
    });

    it("parses JSON or says why not", () => {
        expect(parseJsonText('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
        expect(parseJsonText("{").ok).toBe(false);
    });
});
