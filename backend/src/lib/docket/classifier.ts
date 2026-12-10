// Say which of a jurisdiction pack's document types a document is
// (docs/phase5-docket-loading.md).
//
// Strongest evidence first:
//   1. the court form printed in its footer ("JC-1611T, 11/23 ..."), matched
//      against the pack's form numbers and its `recognize.forms` hints;
//   2. its heading, matched against the pack's `recognize.titles`, unless the
//      heading line is itself a motion, objection, response or proposal
//      ("MOTION TO REVISE DISPOSITIONAL ORDER" is not the order).
// A document neither finds stays unclassified, with only a genre.
//
// A court order the court has not signed (a proposed order, which carries
// the same form) is reported as such: the loader does not propose it as the
// order, because the manifest would then count an order that was never
// entered.

import type { DocumentType } from "../jurisdictionPacks";
import type { PageSignals } from "./pageSignals";

export type Genre =
  | "order"
  | "proposed_order"
  | "motion"
  | "notice"
  | "petition"
  | "brief"
  | "letter"
  | "invoice"
  | "declaration"
  | "transcript"
  | "report"
  | "exhibit"
  | "other";

export type Classification = {
  documentTypeId: string | null;
  confidence: number;
  method: "form" | "title" | "none";
  /** The footer form the decision rests on, if any. */
  formNumber: string | null;
  /** Other pack types the same evidence fits (a shared form number). */
  alternatives: string[];
  genre: Genre;
  /** The type is an order of the court. */
  courtOrder: boolean;
  /** For a court order: signed by the court. Null for anything else. */
  signed: boolean | null;
  /** The heading line the title rule matched, for the person checking. */
  heading: string | null;
};

/**
 * Words that make a heading line some other kind of paper: a motion that
 * names the order it asks for, a party's response to a request, a clerk's
 * letter about a defective statement. Found before a title (or on a line
 * of their own above it), the title is not the document's.
 */
const OTHER_PAPER = /\b(proposed|motion|objection|response|reply|memorandum|brief|supplement(al)?|declaration|affidavit|exhibit|certificate|letter|unsigned|delinquent|defective|re:|dear|tab [a-z])\b/i;

const GENRES: Array<[Genre, RegExp]> = [
  ["proposed_order", /^\s*\[?proposed\]?\b/i],
  ["motion", /^\s*(emergency\s+)?(motion|objection|demand)\b/i],
  ["petition", /^\s*petition\b/i],
  ["order", /\border\b/i],
  ["notice", /^\s*notice\b/i],
  ["brief", /^\s*(response|reply|brief|memorandum|statement|supplement(al)?|offer of proof)\b/i],
  ["letter", /^\s*(dear\b|re:|letter\b)/i],
  ["invoice", /^\s*invoice\b/i],
  ["declaration", /^\s*(declaration|affidavit)\b/i],
  ["transcript", /^\s*transcript\b/i],
  ["report", /\b(report|plan|summary)\b/i],
  ["exhibit", /^\s*exhibit\b/i],
];

/**
 * Clerk's stamp and caption phrases. pdf.js joins text that sits side by
 * side into one line ("Genevieve N. White Permanency Hearing Order"), so
 * these are cut out of a line rather than dropping the line.
 */
const NOISE = new RegExp(
  [
    String.raw`Case\s+\d{4}\s?[A-Z]{2}\s?\d+`,
    String.raw`Document\s+\d+`,
    String.raw`(Filed|Scanned)\s+\d{2}-\d{2}-\d{4}`,
    String.raw`Page\s+\d+\s+of\s+\d+`,
    String.raw`Juvenile\s+Court\s+Clerk`,
    String.raw`Clerk\s+of\s+(Circuit\s+)?Court`,
    String.raw`Register\s+in\s+Probate`,
    String.raw`\bFILED\b`,
    String.raw`STATE\s+OF\s+WISCONSIN[\s,:.-]*(CIRCUIT\s+COURT)?[\s,:.-]*([A-Z]+\s+COUNTY)?`,
    String.raw`\b[A-Z][a-z]+\s+County\b`,
    String.raw`\bCOUNTY\b`,
    String.raw`IN\s+THE\s+(INTEREST|MATTER)\s+OF:?`,
    String.raw`Case\s+No\.?:?\s*[\w-]*`,
    String.raw`Date\s+of\s+Birth:?`,
    String.raw`\bName\b`,
    String.raw`\bAmended\b`,
    String.raw`\d{4}JC\d+`,
    String.raw`\d{1,2}[-/]\d{1,2}[-/]\d{2,4}`,
    "[□_]+",
  ].join("|"),
  "gi",
);

/** The first lines that could hold the document's own heading. */
export function headingLines(firstPage: string, max = 18): string[] {
  const out: string[] = [];
  for (const raw of firstPage.split("\n")) {
    const line = raw.replace(NOISE, " ").replace(/\s+/g, " ").trim();
    if (line.length < 4) continue;
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/** How far into the heading a title may be found, and where in its line. */
const TITLE_LINES = 8;
const TITLE_MAX_LINE = 140;
const TITLE_MAX_OFFSET = 40;

function compile(patterns: string[] | undefined): RegExp[] {
  return (patterns ?? []).flatMap((p) => {
    try {
      return [new RegExp(p, "im")];
    } catch {
      return [];
    }
  });
}

type Recogniser = { type: DocumentType; forms: Set<string>; titles: RegExp[]; courtOrder: boolean };

const cache = new WeakMap<DocumentType[], Recogniser[]>();

function recognisers(types: DocumentType[]): Recogniser[] {
  const hit = cache.get(types);
  if (hit) return hit;
  const out = types.map((type) => ({
    type,
    forms: new Set(
      [...type.forms.map((f) => f.number), ...(type.recognize?.forms ?? [])].map((n) => n.toUpperCase()),
    ),
    titles: compile(type.recognize?.titles),
    courtOrder: type.responsibleRole === "court" && /\border\b/i.test(type.title),
  }));
  cache.set(types, out);
  return out;
}

export function genreOf(heading: string[]): Genre {
  for (const line of heading.slice(0, 8)) {
    for (const [genre, rx] of GENRES) if (rx.test(line)) return genre;
  }
  return "other";
}

/** Signed by the court, judged from every page of the document. */
export function signedByCourt(pages: PageSignals[]): boolean {
  if (pages.some((p) => p.eSigned)) return true;
  if (pages.some((p) => p.proposedWatermark)) return false;
  // A paper order signed in court is scanned in by the clerk with a "BY THE
  // COURT" block. A proposed order printed on the same form has the block
  // too, but is e-filed by a party, not scanned.
  return pages.some((p) => p.byTheCourt) && pages.some((p) => p.stampKind === "scanned");
}

export function classifyDocument(
  types: DocumentType[],
  pageTexts: string[],
  pages: PageSignals[],
): Classification {
  const all = recognisers(types);
  const heading = headingLines(pageTexts[0] ?? "");
  const genreRaw = genreOf(heading);

  let chosen: Recogniser[] = [];
  let method: Classification["method"] = "none";
  let formNumber: string | null = null;
  let headingHit: string | null = null;

  // 1. Footer form: the first page's, else the one most pages carry.
  const counts = new Map<string, number>();
  for (const p of pages) for (const f of p.footerForms) counts.set(f, (counts.get(f) ?? 0) + 1);
  const ordered = [
    ...(pages[0]?.footerForms ?? []),
    ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([f]) => f),
  ];
  for (const form of ordered) {
    const fits = all.filter((r) => r.forms.has(form));
    if (fits.length) {
      chosen = fits;
      method = "form";
      formNumber = form;
      break;
    }
  }

  // 2. Heading, when no form decided it, or to choose among a shared form.
  if (method === "none" || chosen.length > 1) {
    const pool = chosen.length > 1 ? chosen : all;
    const text = heading.slice(0, TITLE_LINES).join("\n");
    for (const line of heading.slice(0, TITLE_LINES)) {
      if (line.length > TITLE_MAX_LINE) continue;
      let at = -1;
      const fits = pool.filter((r) =>
        r.titles.some((rx) => {
          const m = rx.exec(line);
          if (m === null || m.index > TITLE_MAX_OFFSET) return false;
          at = at < 0 ? m.index : Math.min(at, m.index);
          return true;
        }),
      );
      const other = OTHER_PAPER.exec(line);
      // The heading of a motion or a response names what it is about.
      if (other && (!fits.length || other.index < at)) break;
      if (fits.length) {
        chosen = fits;
        method = method === "form" ? "form" : "title";
        headingHit = line;
        break;
      }
    }
    // A title split over two lines ("Dispositional Order ... with
    // Termination of Parental Rights Notice").
    if (method === "none") {
      const fits = all.filter((r) => r.titles.some((rx) => rx.source.includes("[\\s\\S]") && rx.test(text)));
      if (fits.length && !heading.slice(0, TITLE_LINES).some((l) => OTHER_PAPER.test(l))) {
        chosen = fits;
        method = "title";
      }
    }
  }

  const best = chosen[0] ?? null;
  const courtOrder = best?.courtOrder ?? false;
  const signed = courtOrder ? signedByCourt(pages) : null;
  let genre = genreRaw;
  if (courtOrder) genre = signed ? "order" : "proposed_order";
  let confidence = method === "form" ? 0.95 : method === "title" ? 0.75 : 0;
  if (chosen.length > 1) confidence = Math.min(confidence, 0.6);
  return {
    documentTypeId: best?.type.id ?? null,
    confidence,
    method,
    formNumber,
    alternatives: chosen.slice(1).map((r) => r.type.id),
    genre,
    courtOrder,
    signed,
    heading: headingHit,
  };
}
