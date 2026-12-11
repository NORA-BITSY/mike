import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ORDER_KINDS, REQUIREMENT_CATEGORIES } from "../lib/caseVocabulary";
import { getPack, listPacks } from "../lib/jurisdictionPacks";
import { validatePack } from "../lib/jurisdictionPacks/validate";
import {
  CASE_TYPES,
  DEFAULT_VOCABULARY,
  PRACTICE_AREAS,
  vocabularyFor,
} from "../modules/cases/cases.service";

// Static guard for migration 20261211_13 and the offered-vocabulary rules
// (docs/nora-case-vocabulary.md). The upgrade itself is proved against a
// real Postgres by the requirements isolation proof, which writes rows.

const repoRoot = path.resolve(__dirname, "../../..");
const migration = readFileSync(
  path.join(repoRoot, "backend/migrations/20261211_13_nora_case_vocabulary.sql"),
  "utf8",
);
const schema = readFileSync(path.join(repoRoot, "backend/schema.sql"), "utf8");

function listAfter(marker: string, column: string): string[] {
  const start = migration.indexOf(marker);
  expect(start, marker).toBeGreaterThan(-1);
  const list = migration.slice(start).match(new RegExp(`${column} in \\(([^)]*)\\)`));
  return [...(list?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

describe("the NORA case vocabulary migration", () => {
  it("is carried verbatim by schema.sql and listed in its ledger", () => {
    const body = migration.split("\n").slice(1).join("\n").trim();
    expect(schema).toContain(body);
    expect(schema).toContain("('20261211_13_nora_case_vocabulary.sql')");
  });

  it("checks the same order kinds and categories as the backend", () => {
    expect(listAfter("-- list: order_kind", "order_kind")).toEqual([...ORDER_KINDS]);
    expect(listAfter("-- list: category", "category")).toEqual([...REQUIREMENT_CATEGORIES]);
  });

  it("only adds values, so every stored row stays valid", () => {
    const original = readFileSync(
      path.join(repoRoot, "backend/migrations/20261210_03_nora_case_requirements.sql"),
      "utf8",
    );
    const values = (column: string) =>
      [...(original.match(new RegExp(`${column} in \\(([^)]*)\\)`))?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map(
        (m) => m[1],
      );
    expect(ORDER_KINDS.slice(0, values("order_kind").length)).toEqual(values("order_kind"));
    expect(REQUIREMENT_CATEGORIES.slice(0, values("category").length)).toEqual(values("category"));
  });

  it("opens nothing to client roles", () => {
    expect(migration.toLowerCase()).not.toMatch(/grant |create policy /);
  });
});

describe("offered vocabulary", () => {
  it("gives every practice area core values, without repeats, always including other", () => {
    for (const area of PRACTICE_AREAS) {
      const { order_kinds, requirement_categories } = DEFAULT_VOCABULARY[area];
      for (const [list, core] of [
        [order_kinds, ORDER_KINDS],
        [requirement_categories, REQUIREMENT_CATEGORIES],
      ] as const) {
        expect(new Set(list).size, area).toBe(list.length);
        for (const id of list) expect(core as readonly string[], `${area}: ${id}`).toContain(id);
        expect(list, area).toContain("other");
      }
    }
  });

  it("keeps the child-welfare offer exactly as it was before practice areas", () => {
    const v = vocabularyFor("us-wi-dane", "chips");
    expect(v.practice_area).toBe("child_welfare");
    expect([...v.order_kinds].sort()).toEqual(ORDER_KINDS.slice(0, 7).sort());
    expect(v.order_kinds[0]).toBe("dispositional");
    expect(v.requirement_categories).toEqual(REQUIREMENT_CATEGORIES.slice(0, 8));
  });

  it("offers generic values outside child welfare", () => {
    const v = vocabularyFor("us-ca", "general_civil");
    expect(v.source).toBe("practice_area");
    expect(v.order_kinds).toContain("judgment");
    expect(v.order_kinds).not.toContain("permanency");
    expect(v.requirement_categories).not.toContain("condition_for_return");
  });

  it("takes a pack's vocabulary over the practice-area default", () => {
    const v = vocabularyFor("us-wi-dane", "housing_eviction");
    expect(v.source).toBe("us-wi-eviction@0.1.0");
    expect(v.order_kinds[0]).toBe("scheduling");
    expect(v.requirement_categories).toContain("payment");
  });

  it("answers for every case type, including unknown stored values", () => {
    for (const t of [...CASE_TYPES, "not-a-type"]) {
      const v = vocabularyFor("us-xx", t);
      expect(v.order_kinds.length).toBeGreaterThan(0);
    }
  });
});

describe("pack vocabulary validation", () => {
  const base = () => structuredClone(getPack("us-wi-eviction")!);

  it("accepts the shipped packs", () => {
    for (const { id, version } of listPacks()) {
      const issues = validatePack(getPack(id, version)!).filter((i) => i.check === "vocabulary");
      expect(issues, id).toEqual([]);
    }
  });

  it("rejects unknown ids, repeats, and a list without other", () => {
    const loaded = base();
    loaded.pack.vocabulary = { orderKinds: ["judgment", "judgment", "made_up"], requirementCategories: [] };
    const messages = validatePack(loaded)
      .filter((i) => i.check === "vocabulary")
      .map((i) => i.message)
      .join("\n");
    expect(messages).toMatch(/unknown id "made_up"/);
    expect(messages).toMatch(/"judgment" twice/);
    expect(messages).toMatch(/orderKinds must include "other"/);
    expect(messages).toMatch(/requirementCategories must be a non-empty list/);
  });
});
