// Where each part of a jurisdiction pack lives in its three files, so the
// editor can list entries and address an edit with a JSON pointer. Pure; see
// docs/jurisdiction-pack-editor.md.

import type { PackFile } from "@/app/lib/mikeApi";

export type PackSectionId =
    | "settings"
    | "documents"
    | "clocks"
    | "facts"
    | "flagTypes"
    | "scoring"
    | "manifestRules"
    | "flagRules";

export interface PackSection {
    id: PackSectionId;
    label: string;
    file: PackFile;
    /** True when the section is a list whose items are edited one at a time. */
    list: boolean;
}

export const PACK_SECTIONS: PackSection[] = [
    { id: "documents", label: "Documents", file: "pack", list: true },
    { id: "clocks", label: "Clocks", file: "pack", list: true },
    { id: "manifestRules", label: "Manifest rules", file: "manifest", list: true },
    { id: "flagRules", label: "Flag rules", file: "flags", list: true },
    { id: "flagTypes", label: "Flag types", file: "pack", list: true },
    { id: "facts", label: "Facts", file: "pack", list: true },
    { id: "scoring", label: "Scoring items", file: "pack", list: true },
    { id: "settings", label: "Settings", file: "pack", list: false },
];

export interface PackEntry {
    /** JSON pointer of the entry in its file. */
    path: string;
    label: string;
    detail: string;
    value: unknown;
    /** Pointer of the entry's verification record, when it has one. */
    verificationPath: string | null;
}

type Json = Record<string, unknown>;
const asRecord = (value: unknown): Json => (typeof value === "object" && value !== null ? (value as Json) : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** A ZEN cell holds a JSON string literal such as "\"missing\"". */
export function cellText(cell: unknown): string {
    if (typeof cell !== "string" || cell === "") return "";
    try {
        const parsed = JSON.parse(cell) as unknown;
        return typeof parsed === "string" ? parsed : cell;
    } catch {
        return cell;
    }
}

/** Index of the decision table node in a JDM graph, or -1. */
export function decisionTableIndex(decision: unknown): number {
    return asList(asRecord(decision).nodes).findIndex((node) => asRecord(node).type === "decisionTableNode");
}

/** Pointer to the rules list of a decision graph, or null when it has no table. */
export function rulesPath(decision: unknown): string | null {
    const index = decisionTableIndex(decision);
    return index < 0 ? null : `/nodes/${index}/content/rules`;
}

export function listPath(section: PackSectionId, files: Record<PackFile, unknown>): string | null {
    switch (section) {
        case "documents":
        case "clocks":
        case "facts":
        case "flagTypes":
            return `/${section}`;
        case "scoring":
            return "/scoring/items";
        case "manifestRules":
            return rulesPath(files.manifest);
        case "flagRules":
            return rulesPath(files.flags);
        case "settings":
            return "/settings";
    }
}

export function sectionEntries(section: PackSectionId, files: Record<PackFile, unknown>): PackEntry[] {
    const pack = asRecord(files.pack);
    if (section === "settings") {
        return [{ path: "/settings", label: "Settings", detail: "Thresholds in days", value: pack.settings, verificationPath: null }];
    }
    const base = listPath(section, files);
    if (!base) return [];
    const source =
        section === "manifestRules"
            ? files.manifest
            : section === "flagRules"
              ? files.flags
              : section === "scoring"
                ? asRecord(pack.scoring)
                : pack;
    const items =
        section === "manifestRules" || section === "flagRules"
            ? asList(asRecord(asRecord(asList(asRecord(source).nodes)[decisionTableIndex(source)]).content).rules)
            : section === "scoring"
              ? asList(asRecord(source).items)
              : asList(pack[section]);
    return items.map((item, index) => {
        const row = asRecord(item);
        const path = `${base}/${index}`;
        switch (section) {
            case "documents":
                return {
                    path,
                    label: text(row.id),
                    detail: `${text(row.title)} · ${text(row.level)} · ${text(asRecord(row.requirement).status)}`,
                    value: item,
                    verificationPath: `${path}/requirement`,
                };
            case "clocks":
                return {
                    path,
                    label: text(row.id),
                    detail: `${text(row.title)} · ${text(asRecord(asRecord(row.authority).verification).status)}`,
                    value: item,
                    verificationPath: `${path}/authority/verification`,
                };
            case "manifestRules":
                return {
                    path,
                    label: text(row._id),
                    detail: `${cellText(row.documentId)} · ${cellText(row.scope)}${row.when ? ` · ${text(row.when)}` : ""}`,
                    value: item,
                    verificationPath: null,
                };
            case "flagRules":
                return {
                    path,
                    label: text(row._id),
                    detail: `${cellText(row.kind)} → ${cellText(row.type)} (${cellText(row.severity)})${row.when ? ` · ${text(row.when)}` : ""}`,
                    value: item,
                    verificationPath: null,
                };
            default:
                return {
                    path,
                    label: text(row.id),
                    detail: text(row.title) || text(row.label) || text(row.type) || text(row.measure),
                    value: item,
                    verificationPath: null,
                };
        }
    });
}

export interface VerificationDraft {
    status: "verified" | "partial" | "unverified";
    method: string;
    checkedOn: string;
    sources: string;
    note: string;
}

export function verificationDraft(value: unknown): VerificationDraft {
    const v = asRecord(value);
    const status = v.status === "verified" || v.status === "partial" ? v.status : "unverified";
    return {
        status,
        method: text(v.method),
        checkedOn: text(v.checkedOn),
        sources: asList(v.sources).filter((s) => typeof s === "string").join("\n"),
        note: text(v.note),
    };
}

export function verificationValue(draft: VerificationDraft) {
    return {
        status: draft.status,
        method: draft.method.trim(),
        checkedOn: draft.checkedOn.trim(),
        sources: draft.sources
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean),
        note: draft.note.trim(),
    };
}

/** Parses the JSON text box; the error names the problem without a stack. */
export function parseJsonText(value: string): { ok: true; value: unknown } | { ok: false; message: string } {
    try {
        return { ok: true, value: JSON.parse(value) as unknown };
    } catch (error) {
        return { ok: false, message: error instanceof SyntaxError ? error.message : "Not valid JSON." };
    }
}

export function downloadText(name: string, content: string) {
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
}
