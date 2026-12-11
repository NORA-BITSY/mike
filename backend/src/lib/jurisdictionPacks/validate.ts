// Checks that a pack's three files fit together, at runtime. The bundled
// packs are held to the same checks by __tests__/packIntegrity.test.ts; the
// pack editor runs them on every draft, so a draft that would fail the test
// suite says why before anyone exports it. See docs/jurisdiction-pack-editor.md.

import { ZenEngine } from "@gorules/zen-engine";
import { ORDER_KINDS, REQUIREMENT_CATEGORIES } from "../caseVocabulary";
import { SCORE_MEASURES, SCORE_SUBJECTS, type JurisdictionPack, type LoadedPack, type Verification } from "./types";

export interface PackProblem {
  /** Which check failed, as a static identifier. */
  check: string;
  /** What is wrong, naming the entry. */
  message: string;
}

/** Hosts whose pages count as an official source, per state. */
export const OFFICIAL_HOSTS: Record<string, string[]> = {
  wi: ["wicourts.gov", "www.wicourts.gov", "docs.legis.wisconsin.gov"],
};

const CHECK_KINDS = new Set(["document", "clock", "request", "authority", "requirement", "conflict", "track"]);
const TRACKS_WITH_ITEMS = new Set(["visitation"]);
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface TableRule {
  _id: string;
  [column: string]: string | undefined;
}

/** The rules of a decision graph's one decision table. */
export function tableRules(decision: object): TableRule[] {
  const nodes = (decision as { nodes?: Array<{ type: string; content?: { rules?: TableRule[] } }> }).nodes;
  const table = Array.isArray(nodes) ? nodes.find((n) => n.type === "decisionTableNode") : undefined;
  if (!table?.content || !Array.isArray(table.content.rules)) throw new Error("decision has no table");
  return table.content.rules;
}

/** A ZEN output cell holds a JSON string literal; "" when empty. */
export function unquote(cell: string | undefined): string {
  if (!cell) return "";
  try {
    const value = JSON.parse(cell) as unknown;
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

export function allVerifications(pack: JurisdictionPack): Array<[string, Verification]> {
  const out: Array<[string, Verification]> = [];
  for (const d of pack.documents) {
    out.push([`${d.id} requirement`, d.requirement]);
    for (const f of d.forms) out.push([`${d.id} form ${f.number}`, f.verification]);
    for (const a of d.authorities) out.push([`${d.id} ${a.cite}`, a.verification]);
  }
  for (const c of pack.clocks) out.push([`clock ${c.id}`, c.authority.verification]);
  return out;
}

function hostOf(source: string): string | null {
  try {
    return new URL(source).hostname;
  } catch {
    return null;
  }
}

/**
 * Every problem found in a loaded pack; empty when it is consistent. A
 * malformed file (a section of the wrong shape) is reported as one problem
 * for that check, never thrown.
 */
export function validatePack(loaded: LoadedPack): PackProblem[] {
  const problems: PackProblem[] = [];
  const add = (check: string, message: string) => problems.push({ check, message });
  const run = (check: string, body: () => void) => {
    try {
      body();
    } catch (error) {
      add(check, `The section could not be read: ${error instanceof Error ? error.message : "malformed"}.`);
    }
  };
  const { pack } = loaded;

  run("identity", () => {
    if (!VERSION_RE.test(pack.version)) add("identity", `Version "${pack.version}" is not MAJOR.MINOR.PATCH.`);
    if (!["draft", "reviewed", "published"].includes(pack.status)) add("identity", `Status "${pack.status}" is unknown.`);
    for (const [name, value] of Object.entries(pack.settings)) {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        add("identity", `Setting ${name} must be a whole number of days.`);
      }
    }
  });

  const docIds = new Set<string>();
  run("ids", () => {
    for (const d of pack.documents) {
      if (docIds.has(d.id)) add("ids", `Document id ${d.id} is used twice.`);
      docIds.add(d.id);
    }
    const clockIds = new Set<string>();
    for (const c of pack.clocks) {
      if (clockIds.has(c.id)) add("ids", `Clock id ${c.id} is used twice.`);
      clockIds.add(c.id);
    }
  });

  run("engine", () => {
    const engine = new ZenEngine();
    try {
      for (const [name, decision] of [["manifest", loaded.manifestDecision], ["flags", loaded.flagsDecision]] as const) {
        try {
          engine.createDecision(decision).validate();
        } catch (error) {
          add("engine", `The ${name} decision does not compile: ${error instanceof Error ? error.message : "invalid"}.`);
        }
      }
    } finally {
      engine.dispose();
    }
  });

  run("manifest", () => {
    const named = new Set<string>();
    for (const rule of tableRules(loaded.manifestDecision)) {
      const documentId = unquote(rule.documentId);
      if (unquote(rule.ruleId) !== rule._id) add("manifest", `Manifest rule ${rule._id} has ruleId "${unquote(rule.ruleId)}".`);
      if (!docIds.has(documentId)) add("manifest", `Manifest rule ${rule._id} names unknown document "${documentId}".`);
      if (!(unquote(rule.scope) in pack.scopes)) add("manifest", `Manifest rule ${rule._id} names unknown scope "${unquote(rule.scope)}".`);
      named.add(documentId);
    }
    for (const id of docIds) if (!named.has(id)) add("manifest", `No manifest rule names document ${id}.`);
  });

  run("flags", () => {
    const implemented = new Set(pack.flagTypes.filter((t) => t.implemented).map((t) => t.id));
    for (const rule of tableRules(loaded.flagsDecision)) {
      const type = unquote(rule.type);
      const kind = unquote(rule.kind);
      if (!implemented.has(type)) add("flags", `Flag rule ${rule._id} emits "${type}", which is not a declared, implemented flag type.`);
      if (!CHECK_KINDS.has(kind)) add("flags", `Flag rule ${rule._id} reads check kind "${kind}", which the evaluator does not build.`);
      if (kind === "track" && unquote(rule.title).length === 0) add("flags", `Track rule ${rule._id} does not name what it found (title).`);
    }
    for (const [name, def] of Object.entries(pack.collections)) {
      if (def.fromTrack && !TRACKS_WITH_ITEMS.has(def.fromTrack)) add("flags", `Collection ${name} draws from unknown track "${def.fromTrack}".`);
    }
  });

  run("clocks", () => {
    for (const clock of pack.clocks) {
      if (clock.satisfiedBy?.documentId && !docIds.has(clock.satisfiedBy.documentId)) {
        add("clocks", `Clock ${clock.id} is satisfied by unknown document "${clock.satisfiedBy.documentId}".`);
      }
      if (clock.scope && !(clock.scope in pack.scopes)) add("clocks", `Clock ${clock.id} names unknown scope "${clock.scope}".`);
      if (clock.due.candidates.length === 0) add("clocks", `Clock ${clock.id} has no due-date candidate.`);
    }
  });

  run("facts", () => {
    const facts = new Set<string>();
    for (const f of pack.facts) {
      if (facts.has(f.id)) add("facts", `Fact ${f.id} is declared twice.`);
      facts.add(f.id);
    }
    const fieldsOf = (scope: string) => {
      const collection = pack.scopes[scope];
      return collection ? new Set(pack.collections[collection]?.fields.map((f) => f.id)) : null;
    };
    for (const rule of tableRules(loaded.manifestDecision)) {
      const when = rule.when ?? "";
      for (const [, name] of when.matchAll(/facts\.(\w+)/g)) {
        if (!facts.has(name)) add("facts", `Manifest rule ${rule._id} reads undeclared fact ${name}.`);
      }
      const fields = fieldsOf(unquote(rule.scope));
      if (!fields) continue;
      for (const [, name] of when.matchAll(/item\.(\w+)/g)) {
        if (!fields.has(name)) add("facts", `Manifest rule ${rule._id} reads undeclared item field ${name}.`);
      }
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
          const fields = fieldsOf(clock.scope ?? "");
          if (!fields?.has(name.slice(5))) add("facts", `Clock ${clock.id} reads undeclared item field ${name.slice(5)}.`);
        } else if (!facts.has(name)) {
          add("facts", `Clock ${clock.id} reads undeclared fact ${name}.`);
        }
      }
    }
  });

  run("collections", () => {
    for (const collection of Object.values(pack.scopes)) {
      if (collection === null) continue;
      const def = pack.collections[collection];
      if (!def) {
        add("collections", `Scope collection ${collection} is not described.`);
        continue;
      }
      const ids = def.fields.map((f) => f.id);
      if (new Set(ids).size !== ids.length) add("collections", `Collection ${collection} declares a field twice.`);
      for (const field of Object.keys(def.fromRequirements?.fields ?? {})) {
        if (!ids.includes(field)) add("collections", `Collection ${collection} maps undeclared field ${field}.`);
      }
    }
  });

  run("vocabulary", () => {
    if (!pack.vocabulary) return;
    const lists: Array<[string, unknown, readonly string[]]> = [
      ["orderKinds", pack.vocabulary.orderKinds, ORDER_KINDS],
      ["requirementCategories", pack.vocabulary.requirementCategories, REQUIREMENT_CATEGORIES],
    ];
    for (const [name, list, known] of lists) {
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.length === 0) {
        add("vocabulary", `vocabulary.${name} must be a non-empty list.`);
        continue;
      }
      const seen = new Set<string>();
      for (const id of list) {
        if (typeof id !== "string" || !known.includes(id)) add("vocabulary", `vocabulary.${name} has unknown id "${String(id)}".`);
        else if (seen.has(id)) add("vocabulary", `vocabulary.${name} lists "${id}" twice.`);
        else seen.add(id);
      }
      if (!seen.has("other")) add("vocabulary", `vocabulary.${name} must include "other", so nothing is left without a place.`);
    }
  });

  run("scoring", () => {
    if (!pack.scoring) return;
    const items = pack.scoring.items;
    if (pack.scoring.disclaimer.length <= 40) add("scoring", "The scoring disclaimer is too short to say what a score is and is not.");
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.id)) add("scoring", `Scoring item id ${item.id} is used twice.`);
      seen.add(item.id);
      if (!(SCORE_MEASURES as readonly string[]).includes(item.measure)) add("scoring", `Scoring item ${item.id} has unknown measure "${item.measure}".`);
      if (!(SCORE_SUBJECTS as readonly string[]).includes(item.subject)) add("scoring", `Scoring item ${item.id} has unknown subject "${item.subject}".`);
      if (!(typeof item.weight === "number" && item.weight >= 0)) add("scoring", `Scoring item ${item.id} needs a weight of 0 or more.`);
      if (item.reference?.verification.status === "verified") {
        add("scoring", `Scoring item ${item.id} claims a verified reference; scoring standards are not verified yet.`);
      }
    }
  });

  run("verification", () => {
    const hosts = OFFICIAL_HOSTS[pack.jurisdiction.state.toLowerCase()] ?? null;
    for (const [label, v] of allVerifications(pack)) {
      if (!["verified", "partial", "unverified"].includes(v.status)) add("verification", `${label}: status "${v.status}" is unknown.`);
      if (!DATE_RE.test(v.checkedOn)) add("verification", `${label}: the check date must be YYYY-MM-DD.`);
      if (!v.note || v.note.length === 0) add("verification", `${label}: say what was checked (note).`);
      if (v.status === "verified" && v.method !== "official-full-text") {
        add("verification", `${label}: verified needs method official-full-text (read in full on the official site).`);
      }
      if (v.status === "unverified") continue;
      if (v.sources.length === 0) add("verification", `${label}: a ${v.status} entry needs an official source.`);
      for (const source of v.sources) {
        const host = hostOf(source);
        if (!host) add("verification", `${label}: source "${source}" is not a URL.`);
        else if (hosts && !hosts.includes(host)) add("verification", `${label}: ${host} is not an official source for this state.`);
        else if (!hosts) add("verification", `${label}: no official hosts are listed for state ${pack.jurisdiction.state}.`);
      }
    }
  });

  return problems;
}
