// A pack draft is a base version plus an append-only list of edits. The
// draft's files are derived here, by replaying the edits over a copy of the
// base, and never stored. See docs/jurisdiction-pack-editor.md.

import type { EvaluationResult, JurisdictionPack, LoadedPack } from "./types";

export const PACK_FILES = ["pack", "manifest", "flags"] as const;
export type PackFile = (typeof PACK_FILES)[number];

export const PACK_FILE_NAMES: Record<PackFile, string> = {
  pack: "pack.json",
  manifest: "manifest.jdm.json",
  flags: "flags.jdm.json",
};

export type PackEditOp = "set" | "remove" | "revert";

export interface PackEdit {
  id: string;
  file: PackFile;
  op: PackEditOp;
  /** RFC 6901 JSON pointer; "" for a revert. */
  path: string;
  value: unknown;
  reverts_id: string | null;
}

export interface RejectedEdit {
  edit_id: string;
  message: string;
}

export interface DraftFiles {
  loaded: LoadedPack;
  /** Edits that took effect, in order. */
  applied: string[];
  /** Edits that no longer fit the files (a path an earlier edit removed). */
  rejected: RejectedEdit[];
}

/** Paths in pack.json the draft itself owns. */
const RESERVED_PACK_PATHS = new Set(["/id", "/version", "/jurisdiction"]);

export function parsePointer(path: string): string[] | null {
  if (path === "" || !path.startsWith("/")) return null;
  const parts = path.slice(1).split("/");
  for (const part of parts) if (/~[^01]|~$/.test(part)) return null;
  return parts.map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
}

export function isReservedPath(file: PackFile, path: string): boolean {
  if (file !== "pack") return false;
  return [...RESERVED_PACK_PATHS].some((reserved) => path === reserved || path.startsWith(`${reserved}/`));
}

type Container = Record<string, unknown> | unknown[];

function isContainer(value: unknown): value is Container {
  return typeof value === "object" && value !== null;
}

function arrayIndex(token: string, length: number, allowEnd: boolean): number | null {
  if (allowEnd && token === "-") return length;
  if (!/^(0|[1-9]\d*)$/.test(token)) return null;
  const index = Number(token);
  return index < length || (allowEnd && index === length) ? index : null;
}

/** Applies one set or remove to `root` in place; returns why it could not, or null. */
export function applyPointer(root: unknown, op: "set" | "remove", path: string, value?: unknown): string | null {
  const tokens = parsePointer(path);
  if (!tokens) return `"${path}" is not a JSON pointer.`;
  let parent: unknown = root;
  for (const token of tokens.slice(0, -1)) {
    if (!isContainer(parent)) return `${path}: a parent is not an object or list.`;
    if (Array.isArray(parent)) {
      const index = arrayIndex(token, parent.length, false);
      if (index === null) return `${path}: no list item ${token}.`;
      parent = parent[index];
    } else {
      if (!Object.prototype.hasOwnProperty.call(parent, token)) return `${path}: no field ${token}.`;
      parent = parent[token];
    }
  }
  const last = tokens[tokens.length - 1];
  if (!isContainer(parent)) return `${path}: the parent is not an object or list.`;
  if (Array.isArray(parent)) {
    if (op === "set") {
      // "-" or the length appends; an existing index replaces.
      const index = arrayIndex(last, parent.length, true);
      if (index === null) return `${path}: no list item ${last}.`;
      parent[index] = value;
    } else {
      const index = arrayIndex(last, parent.length, false);
      if (index === null) return `${path}: no list item ${last}.`;
      parent.splice(index, 1);
    }
    return null;
  }
  if (op === "set") {
    parent[last] = value;
  } else {
    if (!Object.prototype.hasOwnProperty.call(parent, last)) return `${path}: no field ${last}.`;
    delete parent[last];
  }
  return null;
}

/**
 * The draft's files: the base, with the draft's id, version and status,
 * then every edit that was not reverted, in order.
 */
export function replayDraft(base: LoadedPack, version: string, edits: PackEdit[]): DraftFiles {
  const files: Record<PackFile, unknown> = {
    pack: structuredClone(base.pack),
    manifest: structuredClone(base.manifestDecision),
    flags: structuredClone(base.flagsDecision),
  };
  const pack = files.pack as JurisdictionPack;
  pack.version = version;
  pack.status = "draft";

  const reverted = new Set(edits.filter((e) => e.op === "revert" && e.reverts_id).map((e) => e.reverts_id as string));
  const applied: string[] = [];
  const rejected: RejectedEdit[] = [];
  for (const edit of edits) {
    if (edit.op === "revert" || reverted.has(edit.id)) continue;
    if (isReservedPath(edit.file, edit.path)) {
      rejected.push({ edit_id: edit.id, message: `${edit.path} is set by the draft, not by an edit.` });
      continue;
    }
    const why = applyPointer(files[edit.file], edit.op, edit.path, structuredClone(edit.value));
    if (why) rejected.push({ edit_id: edit.id, message: why });
    else applied.push(edit.id);
  }
  return {
    loaded: {
      pack: files.pack as JurisdictionPack,
      manifestDecision: files.manifest as object,
      flagsDecision: files.flags as object,
    },
    applied,
    rejected,
  };
}

/** The value at a pointer, or undefined. */
export function valueAt(root: unknown, path: string): unknown {
  if (path === "") return root;
  const tokens = parsePointer(path);
  if (!tokens) return undefined;
  let node: unknown = root;
  for (const token of tokens) {
    if (Array.isArray(node)) {
      const index = arrayIndex(token, node.length, false);
      if (index === null) return undefined;
      node = node[index];
    } else if (isContainer(node) && Object.prototype.hasOwnProperty.call(node, token)) {
      node = (node as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return node;
}

/** The three files of a version directory, formatted the way the repository keeps them. */
export function exportFiles(loaded: LoadedPack): Array<{ name: string; content: string }> {
  const format = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  return [
    { name: PACK_FILE_NAMES.pack, content: format(loaded.pack) },
    { name: PACK_FILE_NAMES.manifest, content: format(loaded.manifestDecision) },
    { name: PACK_FILE_NAMES.flags, content: format(loaded.flagsDecision) },
  ];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export interface EvaluationDiff<T> {
  added: T[];
  removed: T[];
  changed: Array<{ before: T; after: T }>;
  unchanged: number;
}

function diffBy<T>(before: T[], after: T[], keyOf: (x: T) => string, same: (a: T, b: T) => boolean): EvaluationDiff<T> {
  const old = new Map(before.map((x) => [keyOf(x), x]));
  const now = new Map(after.map((x) => [keyOf(x), x]));
  const diff: EvaluationDiff<T> = { added: [], removed: [], changed: [], unchanged: 0 };
  for (const [key, x] of now) {
    const prior = old.get(key);
    if (!prior) diff.added.push(x);
    else if (same(prior, x)) diff.unchanged += 1;
    else diff.changed.push({ before: prior, after: x });
  }
  for (const [key, x] of old) if (!now.has(key)) diff.removed.push(x);
  return diff;
}

/**
 * What a draft changes for one case: flags by key, documents and clocks by
 * id and item. A flag "changes" when its severity, state, owner or wording
 * does; the rule id is ignored because it names the version.
 */
export function diffEvaluations(current: EvaluationResult, draft: EvaluationResult) {
  return {
    flags: diffBy(
      current.flags,
      draft.flags,
      (f) => f.key,
      (a, b) =>
        a.severity === b.severity && a.state === b.state && a.owner === b.owner && a.title === b.title && a.clearedBy === b.clearedBy,
    ),
    documents: diffBy(
      current.documents,
      draft.documents,
      (d) => `${d.documentTypeId}:${d.instanceKey ?? ""}`,
      (a, b) => a.level === b.level && a.title === b.title && a.present === b.present && a.expectedForms.join() === b.expectedForms.join(),
    ),
    clocks: diffBy(
      current.clocks,
      draft.clocks,
      (c) => `${c.clockId}:${c.instanceKey ?? ""}`,
      (a, b) => a.dueOn === b.dueOn && a.satisfied === b.satisfied && a.title === b.title,
    ),
  };
}

export type CaseDiff = ReturnType<typeof diffEvaluations>;
