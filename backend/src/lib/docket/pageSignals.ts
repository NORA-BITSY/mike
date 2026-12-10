// What one page's text says about where it sits in a stack of documents.
//
// Read by the splitter (is this page the start of a new document?), the
// classifier (what kind of document is it?) and the extractors (dates).
// Pure: text in, signals out. See docs/phase5-docket-loading.md.

/** "Case 2024JC000051  Document 116  Filed 11-14-2025  Page 1 of 5". */
// No \b around it either: fax headers run into scanned stamps
// ("06:Case 2024JC0000515Z").
const RX_STAMP_CASE = /Case\s+(\d{4}\s?[A-Z]{2}\s?\d{6})/i;
// No \b in front: a scanned stamp can run into the text beside it
// ("PatrickDocument 123").
// Nor after: OCR runs two stamps together ("Document 275Document 48").
const RX_STAMP_DOCNO = /Document\s+(\d{1,5})(?!\d)/g;
const RX_STAMP_DATE = /\b(Filed|Scanned)\s+(\d{2})-(\d{2})-(\d{4})\b/i;
const RX_PAGE_OF = /\bPage\s+(\d{1,4})\s+of\s+(\d{1,4})\b/gi;
const RX_CAPTION = /STATE\s+OF\s+WISCONSIN[\s\S]{0,80}?CIRCUIT\s+COURT/i;
const RX_COURT_OF_APPEALS = /(?:STATE\s+OF\s+WISCONSIN\s+)?COURT\s+OF\s+APPEALS/i;
/**
 * A Wisconsin court form's footer: number, optional "(CCAP)", comma, revision
 * date, title. A form number in running text ("use form IW-1711 instead")
 * has no revision date after it, so it is not taken for the page's form.
 */
const RX_FORM_FOOTER = /\b((?:J[CD]|IW|CA|GF|CV|AP|FA|SC)-\d{3,4}[A-Z]{0,2})(?:\s*\(CCAP\))?\s*,\s*(\d{1,2}\/\d{2,4})\b/g;
const RX_E_SIGNED = /Electronically\s+signed\s+by|DATE\s+SIGNED\s*:/i;
const RX_BY_THE_COURT = /BY\s+THE\s+COURT/i;
const RX_DATE_SIGNED = /DATE\s+SIGNED\s*:\s*([A-Z][a-z]+\s+\d{1,2},\s+\d{4})/;

export type PageSignals = {
  /** 0-based index of the page in the stack. */
  index: number;
  /** The page has (almost) no text: a blank or an image without OCR. */
  blank: boolean;
  /** Case number from an e-filing stamp, uppercased without spaces. */
  stampCase: string | null;
  /**
   * Every e-filing document number on the page. A filing that attaches an
   * earlier filing carries both its own stamp and the copy's.
   */
  stampDocNos: number[];
  /** ISO date of the stamp's "Filed" or "Scanned" date. */
  stampDate: string | null;
  /** E-filed by a party or the court, or paper scanned in by the clerk. */
  stampKind: "filed" | "scanned" | null;
  /** "Page k of n" readings on the page (stamp and form footer both count). */
  pageOf: Array<{ page: number; of: number }>;
  /** A Wisconsin circuit court caption appears near the top. */
  caption: boolean;
  /** Form numbers printed as a form footer (with a revision date). */
  footerForms: string[];
  /** Electronically signed, or a "DATE SIGNED" line. */
  eSigned: boolean;
  /** A "BY THE COURT" signature block or stamp. */
  byTheCourt: boolean;
  /** "DATE SIGNED: January 29, 2025" as ISO, when present. */
  dateSigned: string | null;
  /** The scattered letters of a PROPOSED watermark. */
  proposedWatermark: boolean;
};

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/** "January 29, 2025" → "2025-01-29"; null when it is not a real date. */
export function isoFromLongDate(text: string): string | null {
  const m = /^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  return isoFromParts(Number(m[3]), month + 1, Number(m[2]));
}

/** "01/29/2025", "1-29-2025" or "01/29/25" → "2025-01-29"; null when invalid. */
export function isoFromNumericDate(text: string): string | null {
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(text.trim());
  if (!m) return null;
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return isoFromParts(year, Number(m[1]), Number(m[2]));
}

export function isoFromParts(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** Any date written as words or digits, first one found. */
export function firstDateIn(text: string): string | null {
  const long = /\b([A-Z][a-z]+\s+\d{1,2},\s+\d{4})\b/.exec(text);
  const numeric = /\b(\d{1,2}[/-]\d{1,2}[/-](?:\d{4}|\d{2}))\b/.exec(text);
  const candidates = [long, numeric]
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((a, b) => a.index - b.index);
  for (const m of candidates) {
    const iso = m === long ? isoFromLongDate(m[1]) : isoFromNumericDate(m[1]);
    if (iso) return iso;
  }
  return null;
}

function hasProposedWatermark(text: string): boolean {
  // pdf.js reads a diagonal watermark either as one capital letter per line,
  // in no reliable order, or as a word run into the text it crosses
  // ("theE. PROPOSEDparent"). A heading that says "PROPOSED ORDER" is not a
  // watermark and is caught by the classifier's heading rules instead.
  if (/[a-z.]PROPOSED|PROPOSED[a-z]/.test(text)) return true;
  const counts = new Map<string, number>();
  for (const line of text.split(/\n/)) {
    const t = line.trim();
    if (/^[A-Z]$/.test(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const need: Record<string, number> = { P: 2, R: 1, O: 2, S: 1, E: 1, D: 1 };
  return Object.entries(need).every(([letter, n]) => (counts.get(letter) ?? 0) >= n);
}

export function pageSignals(text: string, index: number): PageSignals {
  const compact = text.replace(/[ \t]+/g, " ");
  const caseMatch = RX_STAMP_CASE.exec(compact);
  const stampDocNos = caseMatch
    ? [...new Set([...compact.matchAll(RX_STAMP_DOCNO)].map((m) => Number(m[1])))]
    : [];
  const dateMatch = caseMatch ? RX_STAMP_DATE.exec(compact) : null;
  const signed = RX_DATE_SIGNED.exec(compact);
  // The caption sits in the top part of a first page. Body text that quotes
  // "State of Wisconsin ... Circuit Court" further down is not a caption.
  const head = compact.slice(0, 1200);
  return {
    index,
    blank: compact.replace(/\s+/g, "").length < 20,
    stampCase: caseMatch ? caseMatch[1].replace(/\s+/g, "").toUpperCase() : null,
    stampDocNos,
    stampDate: dateMatch ? isoFromParts(Number(dateMatch[4]), Number(dateMatch[2]), Number(dateMatch[3])) : null,
    stampKind: dateMatch ? (dateMatch[1].toLowerCase() === "scanned" ? "scanned" : "filed") : null,
    pageOf: [...compact.matchAll(RX_PAGE_OF)]
      .map((m) => ({ page: Number(m[1]), of: Number(m[2]) }))
      .filter((p) => p.page >= 1 && p.page <= p.of),
    caption: RX_CAPTION.test(head) || RX_COURT_OF_APPEALS.test(head.slice(0, 400)),
    footerForms: [...new Set([...compact.matchAll(RX_FORM_FOOTER)].map((m) => m[1].toUpperCase()))],
    eSigned: RX_E_SIGNED.test(compact),
    byTheCourt: RX_BY_THE_COURT.test(compact),
    dateSigned: signed ? isoFromLongDate(signed[1]) : null,
    proposedWatermark: hasProposedWatermark(text),
  };
}

/** Remove e-filing stamp lines, to imitate a copy that was never e-filed. */
export function stripStamps(text: string): string {
  return text.replace(
    /^.*(Case\s+\d{4}[A-Z]{2}\d+\s+Document\s+\d+|^\s*Page\s+\d+\s+of\s+\d+\s*$|^\s*FILED\s*$|CLERK OF CIRCUIT COURT).*$/gim,
    "",
  );
}
