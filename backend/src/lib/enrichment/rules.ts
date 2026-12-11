// First pass of case enrichment: rules only, no model, nothing leaves the
// server (docs/nora-case-enrichment.md). Each rule reads one passage and
// returns what it found with the exact text it found it in.
//
// Deliberately narrow. People are found only beside a title or role
// ("Judge Alma Pierce", "Attorney ..."); there is no general name
// recogniser. Citations are Wisconsin public-domain cites and the common
// reporters, not everything Eyecite would read. Key facts come only from
// the model pass.

import { isoFromLongDate, isoFromNumericDate } from "../docket/pageSignals";
import type { EnrichmentCandidate, EnrichmentKind } from "./types";

type Rule = {
  kind: EnrichmentKind;
  name: string;
  rx: RegExp;
  /** The normal-form value, or null to drop the match. */
  value: (m: RegExpExecArray) => string | null;
  /** Which group is the quote (default: the whole match). */
  quoteGroup?: number;
  detail?: (m: RegExpExecArray) => Record<string, string> | undefined;
};

// Wisconsin circuit and appellate case-type codes seen in CCAP numbers.
const CASE_TYPES =
  "JC|JV|JD|JG|JI|JM|JO|JT|TP|CV|CF|CM|CT|FA|FO|PA|PR|GN|ME|SC|TR|TJ|CI|CX|SW|IN|AP|OA|OP|PD";

const MONTH =
  "January|February|March|April|May|June|July|August|September|October|November|December";

const NAME = String.raw`[A-Z][a-zA-Z'’-]+(?:\s+[A-Z]\.)?(?:\s+[A-Z][a-zA-Z'’-]+){0,2}`;

const ROLE_TITLES: Array<[string, string]> = [
  ["Honorable", "judge"],
  ["Hon.", "judge"],
  ["Judge", "judge"],
  ["Court Commissioner", "commissioner"],
  ["Commissioner", "commissioner"],
  ["Attorney", "attorney"],
  ["Atty.", "attorney"],
  ["Guardian ad Litem", "guardian_ad_litem"],
  ["GAL", "guardian_ad_litem"],
  ["Caseworker", "caseworker"],
  ["caseworker", "caseworker"],
  ["Dr.", "doctor"],
  ["Mr.", ""],
  ["Ms.", ""],
  ["Mrs.", ""],
];

// Words after a title that are not a name ("Judge of the Circuit Court").
const NOT_NAMES = new Set([
  "The", "Of", "For", "And", "Shall", "May", "Will", "Is", "Was", "Has", "Who", "General",
  "Fees", "Fee", "Order", "Report", "Ad", "County", "State", "Court",
]);

const titleRx = ROLE_TITLES.map(([t]) => t.replace(/[.]/g, "\\.")).join("|");

const RULES: Rule[] = [
  {
    kind: "case_number",
    name: "rules:case_number",
    rx: new RegExp(String.raw`(?<![A-Za-z0-9])((?:19|20)\d{2})\s?(${CASE_TYPES})\s?(\d{1,6})(?!\d)`, "g"),
    value: (m) => `${m[1]}${m[2]}${m[3].padStart(6, "0")}`,
  },
  {
    kind: "date",
    name: "rules:date_long",
    rx: new RegExp(String.raw`\b(?:${MONTH})\s+\d{1,2},\s+\d{4}\b`, "g"),
    value: (m) => isoFromLongDate(m[0]),
  },
  {
    kind: "date",
    name: "rules:date_numeric",
    rx: /(?<![\d/-])\d{1,2}[/-]\d{1,2}[/-](?:\d{4}|\d{2})(?![\d/-])/g,
    value: (m) => isoFromNumericDate(m[0]),
  },
  {
    kind: "court",
    name: "rules:court",
    rx: /\b(?:(?:[A-Z][a-z]+\s+County\s+)?Circuit\s+Court(?:\s+for\s+[A-Z][a-z]+\s+County)?|(?:Wisconsin\s+)?Court\s+of\s+Appeals(?:,?\s+District\s+[IV]+)?|(?:Wisconsin\s+)?Supreme\s+Court(?:\s+of\s+Wisconsin)?)\b/gi,
    value: (m) =>
      m[0]
        .replace(/\s+/g, " ")
        .toLowerCase()
        .replace(/\b(?!of\b|for\b)[a-z]/g, (c) => c.toUpperCase())
        .replace(/\b(?:Iv|Ii?i?)\b/g, (r) => r.toUpperCase()),
  },
  {
    kind: "statute",
    name: "rules:statute_wis",
    rx: /(?:Wis\.\s*Stat\.\s*(?:§§?\s*)?|§§?\s*|(?<![A-Za-z])ss?\.\s+)(\d{1,3}\.\d{2,5}(?:\(\w{1,4}\))*)/g,
    value: (m) => `Wis. Stat. § ${m[1]}`,
  },
  {
    kind: "statute",
    name: "rules:statute_usc",
    rx: /\b(\d{1,2})\s+U\.\s?S\.\s?C\.\s*§*\s*(\d+[a-z]?(?:\(\w{1,4}\))*)/g,
    value: (m) => `${m[1]} U.S.C. § ${m[2]}`,
  },
  {
    kind: "citation",
    name: "rules:citation_wi",
    rx: /\b(\d{4})\s+(WI(?:\s+App)?)\s+(\d{1,4})\b/g,
    value: (m) => `${m[1]} ${m[2].replace(/\s+/g, " ")} ${m[3]}`,
  },
  {
    kind: "citation",
    name: "rules:citation_reporter",
    rx: /\b(\d{1,4})\s+(Wis\.\s?2d|N\.W\.\s?[23]d|N\.W\.|U\.S\.|S\.\s?Ct\.|L\.\s?Ed\.\s?2d|F\.\s?[234]d|F\.\s?Supp\.(?:\s?[23]d)?)\s+(\d{1,5})\b/g,
    value: (m) => `${m[1]} ${m[2].replace(/\s+/g, " ")} ${m[3]}`,
  },
  {
    kind: "person",
    name: "rules:person_titled",
    rx: new RegExp(String.raw`\b(${titleRx})\s+(${NAME})`, "g"),
    value: (m) => {
      const words = m[2].split(/\s+/);
      while (words.length && NOT_NAMES.has(words[words.length - 1])) words.pop();
      if (!words.length || NOT_NAMES.has(words[0])) return null;
      return words.join(" ");
    },
    detail: (m) => {
      const role = ROLE_TITLES.find(([t]) => t === m[1])?.[1];
      return role ? { role } : undefined;
    },
  },
];

// Document type: the first title-like phrase near the start of page 1.
const DOC_TYPES: Array<[string, RegExp]> = [
  ["proposed_order", /\bproposed\s+(?:[A-Z][a-z]+\s+){0,4}order\b/i],
  ["transcript", /\btranscript\b/i],
  ["permanency_plan", /\bpermanency\s+plan\b/i],
  ["order", /\b(?:[A-Z][a-z]+\s+){0,3}order\b(?!\s+(?:of|to)\s+(?:the\s+)?(?:court|appear))/],
  ["order", /\bORDER\b/],
  ["motion", /\b(?:emergency\s+)?motion\s+(?:to|for)\s+[a-z]+(?:\s+[a-z]+){0,3}/i],
  ["motion", /\bmoves\s+(?:the\s+)?court\b/i],
  ["notice", /\bnotice\s+is\s+hereby\s+given\b/i],
  ["petition", /\bpetition\s+(?:for|to)\s+[a-z]+(?:\s+[a-z]+){0,3}/i],
  ["notice", /\bnotice\s+of\s+[a-z]+(?:\s+[a-z]+){0,2}/i],
  ["report", /\b(?:[A-Z][a-z]+\s+){0,2}report\b/i],
  ["declaration", /\b(?:declaration|affidavit)\s+of\s+[A-Za-z]+/i],
  ["letter", /\bDear\s+[A-Z]/],
  ["invoice", /\binvoice\b/i],
];

/**
 * How far into page 1 a document's title may start. A caption comes first;
 * a later match is usually running text ("asks for an order"), so it is
 * left unread rather than guessed.
 */
const TITLE_WINDOW = 140;

function docType(body: string): EnrichmentCandidate | null {
  const head = body.slice(0, TITLE_WINDOW + 60);
  let best: { type: string; m: RegExpExecArray } | null = null;
  for (const [type, rx] of DOC_TYPES) {
    const m = new RegExp(rx.source, rx.flags.replace("g", "")).exec(head);
    if (m && m.index < TITLE_WINDOW && (!best || m.index < best.m.index)) best = { type, m };
  }
  if (!best) return null;
  return {
    kind: "document_type",
    value: best.type,
    quote: best.m[0],
    quoteStart: best.m.index,
    method: "rules:document_type",
  };
}

/**
 * Everything the rules find in one passage. firstOfDocument marks page 1's
 * first passage, the only place a document type is read from.
 */
export function ruleCandidates(body: string, opts: { firstOfDocument?: boolean } = {}): EnrichmentCandidate[] {
  const out: EnrichmentCandidate[] = [];
  for (const rule of RULES) {
    rule.rx.lastIndex = 0;
    for (let m = rule.rx.exec(body); m; m = rule.rx.exec(body)) {
      const value = rule.value(m);
      if (!value) continue;
      let quote = m[0];
      let quoteStart = m.index;
      if (rule.kind === "person") {
        // Quote the title and the name kept, not trailing words.
        const end = m[0].indexOf(value) + value.length;
        quote = m[0].slice(0, end);
      }
      const trimmed = quote.replace(/\s+$/, "");
      quote = trimmed;
      quoteStart = m.index;
      const detail = rule.detail?.(m);
      out.push({ kind: rule.kind, value, quote, quoteStart, method: rule.name, ...(detail ? { detail } : {}) });
    }
  }
  if (opts.firstOfDocument) {
    const t = docType(body);
    if (t) out.push(t);
  }
  return out.sort((a, b) => a.quoteStart - b.quoteStart || a.kind.localeCompare(b.kind));
}

/** Bump when a rule changes, so documents are enriched again. */
export const RULES_VERSION = "rules-2026-12-11.1";
