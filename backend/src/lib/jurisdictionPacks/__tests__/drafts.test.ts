import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyPointer, diffEvaluations, exportFiles, parsePointer, replayDraft, valueAt, type PackEdit } from "../drafts";
import { getPack } from "../registry";
import type { EvaluationResult, Flag } from "../types";
import { validatePack } from "../validate";

const base = getPack("us-wi-chips", "0.1.0")!;
const edit = (id: string, rest: Partial<PackEdit>): PackEdit => ({
  id,
  file: "pack",
  op: "set",
  path: "",
  value: null,
  reverts_id: null,
  ...rest,
});

describe("JSON pointers", () => {
  it("parses escapes and refuses malformed pointers", () => {
    expect(parsePointer("/a~1b/c~0d/0")).toEqual(["a/b", "c~d", "0"]);
    expect(parsePointer("")).toBeNull();
    expect(parsePointer("a/b")).toBeNull();
    expect(parsePointer("/a~2")).toBeNull();
  });

  it("sets, appends, replaces and removes, and says why when it cannot", () => {
    const root = { list: [1, 2], obj: { k: "v" } };
    expect(applyPointer(root, "set", "/list/-", 3)).toBeNull();
    expect(applyPointer(root, "set", "/list/0", 9)).toBeNull();
    expect(applyPointer(root, "remove", "/list/1")).toBeNull();
    expect(applyPointer(root, "set", "/obj/new", true)).toBeNull();
    expect(applyPointer(root, "remove", "/obj/k")).toBeNull();
    expect(root).toEqual({ list: [9, 3], obj: { new: true } });
    expect(applyPointer(root, "set", "/list/5", 1)).toMatch(/no list item/);
    expect(applyPointer(root, "remove", "/missing")).toMatch(/no field/);
    expect(applyPointer(root, "set", "/missing/deep", 1)).toMatch(/no field/);
    expect(valueAt(root, "/list/1")).toBe(3);
    expect(valueAt(root, "/nope")).toBeUndefined();
  });
});

describe("replayDraft", () => {
  it("starts from a copy of the base with the draft's version and draft status", () => {
    const { loaded, applied, rejected } = replayDraft(base, "0.2.0", []);
    expect(loaded.pack.version).toBe("0.2.0");
    expect(loaded.pack.status).toBe("draft");
    expect(applied).toEqual([]);
    expect(rejected).toEqual([]);
    expect(base.pack.version).toBe("0.1.0");
    expect(validatePack(loaded)).toEqual([]);
  });

  it("applies edits in order, skips reverted ones, and rejects what no longer fits", () => {
    const edits = [
      edit("a", { path: "/settings/clockWarningDays", value: 45 }),
      edit("b", { path: "/documents/0/title", value: "Changed" }),
      edit("c", { op: "revert", reverts_id: "b" }),
      edit("d", { op: "remove", path: "/recognizeNote" }),
      edit("e", { op: "remove", path: "/recognizeNote" }),
      edit("f", { path: "/version", value: "9.9.9" }),
    ];
    const { loaded, applied, rejected } = replayDraft(base, "0.2.0", edits);
    expect(loaded.pack.settings.clockWarningDays).toBe(45);
    expect(loaded.pack.documents[0].title).toBe(base.pack.documents[0].title);
    expect(loaded.pack.recognizeNote).toBeUndefined();
    expect(loaded.pack.version).toBe("0.2.0");
    expect(applied).toEqual(["a", "d"]);
    expect(rejected.map((r) => r.edit_id)).toEqual(["e", "f"]);
    expect(base.pack.settings.clockWarningDays).toBe(30);
  });

  it("exports files byte-identical to the repository's, apart from version and status", () => {
    const { loaded } = replayDraft(base, "0.1.0", []);
    loaded.pack.status = base.pack.status;
    const dir = join(__dirname, "..", "packs", "us-wi-chips", "0.1.0");
    for (const file of exportFiles(loaded)) {
      expect(file.content, file.name).toBe(readFileSync(join(dir, file.name), "utf8"));
    }
  });
});

describe("validatePack on drafts", () => {
  it("reports broken references, rules and verification claims by name", () => {
    const docs = base.pack.documents;
    const { loaded } = replayDraft(base, "0.2.0", [
      edit("dup", { path: "/documents/1/id", value: docs[0].id }),
      edit("verified", { path: "/documents/0/requirement/status", value: "verified" }),
      edit("source", { path: "/documents/0/requirement/sources/-", value: "https://example.com/law" }),
      edit("setting", { path: "/settings/clockWarningDays", value: -1 }),
    ]);
    const messages = validatePack(loaded).map((p) => `${p.check}: ${p.message}`);
    expect(messages).toContain(`ids: Document id ${docs[0].id} is used twice.`);
    expect(messages.some((m) => m.startsWith("manifest:") && m.includes(`unknown document "${docs[1].id}"`))).toBe(true);
    expect(messages.some((m) => m.startsWith("verification:") && m.includes("official-full-text"))).toBe(true);
    expect(messages.some((m) => m.includes("example.com is not an official source"))).toBe(true);
    expect(messages).toContain("identity: Setting clockWarningDays must be a whole number of days.");
  });

  it("reports a rule table that does not compile or names an unknown flag type", () => {
    const nodes = (base.flagsDecision as { nodes: Array<{ type: string }> }).nodes;
    const table = nodes.findIndex((n) => n.type === "decisionTableNode");
    const { loaded } = replayDraft(base, "0.2.0", [
      edit("t", { file: "flags", path: `/nodes/${table}/content/rules/0/type`, value: '"nonsense"' }),
    ]);
    expect(validatePack(loaded)).toEqual([
      { check: "flags", message: 'Flag rule f001 emits "nonsense", which is not a declared, implemented flag type.' },
    ]);
    const broken = replayDraft(base, "0.2.0", [edit("n", { file: "flags", path: "/nodes", value: "x" })]).loaded;
    expect(validatePack(broken).map((p) => p.check)).toEqual(["engine", "flags"]);
  });
});

describe("diffEvaluations", () => {
  const flag = (key: string, severity: Flag["severity"]): Flag => ({
    key,
    type: "missing",
    severity,
    ruleId: "x@0.1.0/flags/f001",
    target: { kind: "document", id: key, instanceKey: null },
    owner: "agency",
    title: key,
    clearedBy: "",
    evidence: {},
    state: "open",
  });
  const result = (flags: Flag[]): EvaluationResult => ({
    pack: { id: "x", version: "0", status: "draft" },
    asOf: "2025-01-01",
    documents: [],
    clocks: [],
    flags,
  });

  it("names added, removed and changed flags by key, ignoring the version in the rule id", () => {
    const diff = diffEvaluations(
      result([flag("a", "high"), flag("b", "high"), flag("c", "low")]),
      result([{ ...flag("a", "high"), ruleId: "x@0.2.0/flags/f001" }, flag("b", "medium"), flag("d", "low")]),
    );
    expect(diff.flags.unchanged).toBe(1);
    expect(diff.flags.changed.map((c) => [c.before.severity, c.after.severity])).toEqual([["high", "medium"]]);
    expect(diff.flags.added.map((f) => f.key)).toEqual(["d"]);
    expect(diff.flags.removed.map((f) => f.key)).toEqual(["c"]);
  });
});
