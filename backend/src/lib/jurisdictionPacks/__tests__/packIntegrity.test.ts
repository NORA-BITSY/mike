import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ZenEngine } from "@gorules/zen-engine";
import { describe, expect, it } from "vitest";
import { getPack, listPacks } from "../registry";
import { validatePack } from "../validate";
import { SCORE_MEASURES, SCORE_SUBJECTS, type LoadedPack, type Verification } from "../types";

const PACKS_DIR = join(__dirname, "..", "packs");
const OFFICIAL_HOSTS = ["wicourts.gov", "www.wicourts.gov", "docs.legis.wisconsin.gov"];

interface TableRule {
  _id: string;
  ruleId: string;
  scope?: string;
  documentId?: string;
  kind?: string;
  type?: string;
  when: string;
}

function tableRules(decision: object): TableRule[] {
  const nodes = (decision as { nodes: Array<{ type: string; content?: { rules: TableRule[] } }> }).nodes;
  const table = nodes.find((n) => n.type === "decisionTableNode");
  if (!table?.content) throw new Error("decision has no table");
  return table.content.rules;
}

const unquote = (cell: string | undefined) => (cell ? (JSON.parse(cell) as string) : "");

function allVerifications(loaded: LoadedPack): Array<[string, Verification]> {
  const out: Array<[string, Verification]> = [];
  for (const d of loaded.pack.documents) {
    out.push([`${d.id} requirement`, d.requirement]);
    for (const f of d.forms) out.push([`${d.id} form ${f.number}`, f.verification]);
    for (const a of d.authorities) out.push([`${d.id} ${a.cite}`, a.verification]);
  }
  for (const c of loaded.pack.clocks) out.push([`clock ${c.id}`, c.authority.verification]);
  return out;
}

describe.each(listPacks())("jurisdiction pack $id@$version", ({ id, version }) => {
  const loaded = getPack(id, version)!;
  const { pack } = loaded;
  const docIds = new Set(pack.documents.map((d) => d.id));

  it("lives in a directory named after its id and version", () => {
    expect(readdirSync(join(PACKS_DIR, id))).toContain(version);
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("defines scoring items with known measures, subjects and weights, and no verified reference", () => {
    if (!pack.scoring) return;
    const items = pack.scoring.items;
    expect(pack.scoring.disclaimer.length).toBeGreaterThan(40);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    for (const item of items) {
      expect(SCORE_MEASURES, item.id).toContain(item.measure);
      expect(SCORE_SUBJECTS, item.id).toContain(item.subject);
      expect(item.weight, item.id).toBeGreaterThanOrEqual(0);
      if (item.reference) expect(item.reference.verification.status, item.id).not.toBe("verified");
    }
  });

  it("passes the runtime checks the pack editor applies to drafts", () => {
    expect(validatePack(loaded)).toEqual([]);
  });

  it("has unique document and clock ids", () => {
    expect(docIds.size).toBe(pack.documents.length);
    expect(new Set(pack.clocks.map((c) => c.id)).size).toBe(pack.clocks.length);
  });

  it("compiles both decision graphs in the ZEN engine", () => {
    const engine = new ZenEngine();
    try {
      expect(() => engine.createDecision(loaded.manifestDecision).validate()).not.toThrow();
      expect(() => engine.createDecision(loaded.flagsDecision).validate()).not.toThrow();
    } finally {
      engine.dispose();
    }
  });

  it("names only defined documents and scopes in the manifest, and covers every document", () => {
    const rules = tableRules(loaded.manifestDecision);
    const named = new Set<string>();
    for (const rule of rules) {
      expect(unquote(rule.ruleId)).toBe(rule._id);
      expect(docIds).toContain(unquote(rule.documentId));
      expect(Object.keys(pack.scopes)).toContain(unquote(rule.scope));
      named.add(unquote(rule.documentId));
    }
    expect([...docIds].filter((d) => !named.has(d))).toEqual([]);
  });

  it("emits only declared, implemented flag types", () => {
    const implemented = new Set(pack.flagTypes.filter((t) => t.implemented).map((t) => t.id));
    for (const rule of tableRules(loaded.flagsDecision)) expect(implemented).toContain(unquote(rule.type));
  });

  it("uses only the check kinds the evaluator builds, and names what each track rule found", () => {
    const kinds = new Set(["document", "clock", "request", "authority", "requirement", "conflict", "track"]);
    const rules = tableRules(loaded.flagsDecision) as Array<TableRule & { title?: string }>;
    for (const rule of rules) {
      expect(kinds, rule._id).toContain(unquote(rule.kind));
      if (unquote(rule.kind) === "track") expect(unquote(rule.title).length, rule._id).toBeGreaterThan(0);
    }
    for (const [name, def] of Object.entries(pack.collections)) {
      if (def.fromTrack) expect(["visitation"], name).toContain(def.fromTrack);
    }
  });

    it("points clocks at documents, facts and scopes that exist", () => {
    for (const clock of pack.clocks) {
      if (clock.satisfiedBy?.documentId) expect(docIds).toContain(clock.satisfiedBy.documentId);
      if (clock.scope) expect(Object.keys(pack.scopes)).toContain(clock.scope);
      expect(clock.due.candidates.length).toBeGreaterThan(0);
    }
  });

  it("declares every fact and item field the manifest and clocks read", () => {
    const facts = new Set(pack.facts.map((f) => f.id));
    expect(facts.size).toBe(pack.facts.length);
    for (const rule of tableRules(loaded.manifestDecision)) {
      for (const [, name] of (rule.when ?? "").matchAll(/facts\.(\w+)/g)) expect(facts, rule._id).toContain(name);
      const scope = unquote(rule.scope);
      const collection = pack.scopes[scope];
      if (!collection) continue;
      const fields = new Set(pack.collections[collection]?.fields.map((f) => f.id));
      for (const [, name] of (rule.when ?? "").matchAll(/item\.(\w+)/g)) expect(fields, rule._id).toContain(name);
    }
    for (const clock of pack.clocks) {
      const names = [
        ...clock.appliesWhen,
        ...clock.due.candidates.flatMap((c) => [c.anchor, c.onlyWhen ?? ""]),
        clock.satisfiedBy?.fact ?? "",
        clock.recurring?.anchor ?? "",
        clock.recurring?.completedListFact ?? "",
      ]
        .map((n) => n.replace(/^!/, ""))
        .filter(Boolean);
      for (const name of names) {
        if (name.startsWith("item.")) {
          const collection = pack.scopes[clock.scope ?? ""];
          expect(pack.collections[collection ?? ""]?.fields.map((f) => f.id), clock.id).toContain(name.slice(5));
        } else {
          expect(facts, clock.id).toContain(name);
        }
      }
    }
  });

  it("describes every collection a scope names, and each field once", () => {
    for (const collection of Object.values(pack.scopes)) {
      if (collection === null) continue;
      const def = pack.collections[collection];
      expect(def, collection).toBeDefined();
      expect(new Set(def.fields.map((f) => f.id)).size).toBe(def.fields.length);
      for (const field of Object.keys(def.fromRequirements?.fields ?? {})) {
        expect(def.fields.map((f) => f.id)).toContain(field);
      }
    }
  });

  it("records a dated verification for every entry, with an official source unless unverified", () => {
    for (const [label, v] of allVerifications(loaded)) {
      expect(["verified", "partial", "unverified"], label).toContain(v.status);
      expect(v.checkedOn, label).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(v.note.length, label).toBeGreaterThan(0);
      if (v.status !== "unverified") {
        expect(v.sources.length, label).toBeGreaterThan(0);
        for (const source of v.sources) expect(OFFICIAL_HOSTS, `${label} ${source}`).toContain(new URL(source).hostname);
      }
    }
  });
});

describe("us-wi-chips 0.1.0 content", () => {
  const loaded = getPack("us-wi-chips", "0.1.0")!;

  it("claims nothing as fully verified: the official texts were not opened for this version", () => {
    // Raise this when an entry is read in full on the official site and
    // marked verified with method "official-full-text".
    for (const [label, v] of allVerifications(loaded)) {
      if (v.status === "verified") expect(v.method, label).toBe("official-full-text");
    }
    expect(allVerifications(loaded).filter(([, v]) => v.status === "verified")).toEqual([]);
  });

  it("uses the corrected Chapter 48 number for the out-of-home dispositional order", () => {
    const raw = readFileSync(join(PACKS_DIR, "us-wi-chips", "0.1.0", "pack.json"), "utf8");
    const doc = loaded.pack.documents.find((d) => d.id === "dispositional_order_tpr_notice")!;
    expect(doc.forms.map((f) => f.number)).toEqual(["JC-1611T"]);
    // JD-1611T appears only inside the correction note.
    expect(raw.match(/JD-1611T/g)?.length).toBe(1);
  });
});
