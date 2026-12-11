// Recognising US legal citations in case text (docs/nora-citations.md).
//
// Rules only, no model, nothing leaves the server. Three shapes are read:
//
//   case       385 Wis. 2d 1, 926 N.W.2d 157 (Minn. Ct. App. 2019)
//   neutral    2019 WI 23, 2011 IL App (1st) 101234, 2019-Ohio-1234
//   statute    Minn. Stat. § 260C.301, 42 U.S.C. § 675, 750 ILCS 5/602.7
//
// Each finding keeps the exact text it was read from (quote, start) so the
// enrichment quote check holds, a normal form (value), and what it could
// tell about the jurisdiction. A bare "§ 48.355" is read as the case's own
// state code only when the caller says which state that is.

import {
  BARE_SECTION_PREFIX,
  NEUTRAL_FORMS,
  REPORTERS,
  S_DOT_STATES,
  STATE_COURT_ABBRS,
  STATUTE_FORMS,
  type Reporter,
} from "./tables";

export type CitationType = "case" | "neutral" | "statute";

export type Citation = {
  type: CitationType;
  /** Normal form, e.g. "385 Wis. 2d 1" or "Minn. Stat. § 260C.301". */
  value: string;
  /** Exact source text and where it starts. */
  quote: string;
  start: number;
  /** nora_cases.jurisdiction code, or null when it cannot be told. */
  jurisdiction: string | null;
  /** Strings only, so they store as enrichment detail as they are. */
  detail: Record<string, string>;
};

export type FindOptions = {
  /** The case's jurisdiction, used for bare sections ("§ 48.355"). */
  jurisdiction?: string | null;
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "N.W.2d" → /N\.\s?W\.\s?2d/, "F. App'x" → /F\.\s?App['’]x/. */
function looseAbbr(abbr: string): string {
  return [...abbr.replace(/\s+/g, "")]
    .map((c) => (c === "." ? "\\.\\s?" : c === "'" ? "['’]" : esc(c)))
    .join("")
    .replace(/\\s\?$/, "");
}

const normAbbr = (s: string) => s.replace(/\s+/g, "").replace(/’/g, "'");

const REPORTER_BY_KEY = new Map<string, Reporter>(REPORTERS.map((r) => [normAbbr(r.abbr), r]));

// Longest first, so "N.W.2d" is tried before "N.W." and "Cal. App. 4th"
// before "Cal.".
const REPORTER_ALT = [...REPORTERS]
  .sort((a, b) => normAbbr(b.abbr).length - normAbbr(a.abbr).length)
  .map((r) => looseAbbr(r.abbr))
  .join("|");

const CASE_RX = new RegExp(
  String.raw`(?<![\w.])(\d{1,4})\s+(${REPORTER_ALT})\s+(\d{1,5})(?![\w])` +
    String.raw`(?:,\s*(?:at\s+)?(\d{1,5}(?:[-–]\d{1,5})?)(?![\d–-])(?!\s+(?:${REPORTER_ALT})\s))?` +
    String.raw`(?:\s*\(([^()]{0,60}?)\s*(\d{4})\))?`,
  "g",
);

const NEUTRAL_RX = new RegExp(
  NEUTRAL_FORMS.filter((f) => !f.dashed)
    .map((f) => esc(f.code).replace(/\\\./g, "\\.").replace(/ /g, "\\s+"))
    .join("|")
    .replace(/^/, String.raw`(?<![\w.])((?:19|20)\d{2})\s+(`)
    .concat(String.raw`)\s+(\d{1,6})(?![\w])(?:,\s*¶+\s*(\d{1,4}))?`),
  "g",
);

const DASHED_RX = new RegExp(
  String.raw`(?<![\w.])((?:19|20)\d{2})-(${NEUTRAL_FORMS.filter((f) => f.dashed).map((f) => esc(f.code)).join("|")})-(\d{1,6})(?![\w])`,
  "g",
);

const SECTION = String.raw`([0-9][0-9A-Za-z]*(?:[.:/\-–][0-9A-Za-z]+)*(?:\([0-9A-Za-z]{1,4}\))*)`;

const STATUTE_RXS = STATUTE_FORMS.map((f) => ({
  form: f,
  rx: new RegExp(String.raw`(?<![A-Za-z.])` + f.rx + SECTION, "g"),
}));

const BARE_RX = new RegExp(
  String.raw`(?:(§§?)\s*${SECTION}|(?<![A-Za-z])(ss?\.)\s+(\d{1,4}[A-Z]?\.\d{1,5}[A-Za-z]?(?:\(\w{1,4}\))*))`,
  "g",
);

/** Which state a year parenthetical's court names, if any. */
export function jurisdictionOfCourt(court: string): string | null {
  const c = court.replace(/\s+/g, " ").trim();
  if (!c) return null;
  if (/\bCir\.|^(?:[NSEWMC]\.\s?)?D\.\s?[A-Z]|\bB\.R\.|\bBankr\.|^U\.S\.|Fed\. Cl\./.test(c)) return "us-federal";
  // Longest abbreviation first ("W. Va." before "Va.").
  const hit = [...STATE_COURT_ABBRS]
    .sort((a, b) => b[0].length - a[0].length)
    .find(([abbr]) => c === abbr || c.startsWith(`${abbr} `) || c.startsWith(abbr.replace(/\s/g, "")));
  return hit ? hit[1] : null;
}

/** Citation signals that can stand before a case name. */
const SIGNAL = /^(?:(?:See|But|Cf\.|Compare|Accord|Contra|Also|Also,|E\.g\.,?|See,?|also|see|generally)\s+)+/;

/** "State v. Doe, " or "In re R.T., " just before a cite, if there is one. */
function caseNameBefore(text: string, start: number): string | null {
  const before = text.slice(Math.max(0, start - 120), start);
  const m = /((?:In\s+(?:re|the\s+Interest\s+of)\s+[A-Z][\w.'’&-]*(?:\s+(?:of|[A-Z][\w.'’&-]*)){0,4})|(?:[A-Z][\w.'’&-]*(?:\s+(?:of|the|[A-Z][\w.'’&-]*)){0,5}\s+v\.\s+[A-Z][\w.'’&-]*(?:\s+(?:of|the|[A-Z][\w.'’&-]*)){0,5})),\s*$/.exec(
    before,
  );
  if (!m) return null;
  const name = m[1].replace(/\s+/g, " ").replace(SIGNAL, "");
  return name.length >= 4 ? name : null;
}

type Span = { start: number; end: number };
const overlaps = (spans: Span[], s: number, e: number) => spans.some((x) => s < x.end && e > x.start);

/** Every citation in text, in order of where it starts. */
export function findCitations(text: string, opts: FindOptions = {}): Citation[] {
  const out: Citation[] = [];
  const taken: Span[] = [];
  const keep = (c: Citation, end: number) => {
    out.push(c);
    taken.push({ start: c.start, end });
  };

  for (const m of text.matchAll(DASHED_RX)) {
    const form = NEUTRAL_FORMS.find((f) => f.dashed && f.code === m[2]);
    keep(
      {
        type: "neutral",
        value: `${m[1]}-${m[2]}-${m[3]}`,
        quote: m[0],
        start: m.index,
        jurisdiction: form?.jurisdiction ?? null,
        detail: { year: m[1], court_code: m[2], number: m[3] },
      },
      m.index + m[0].length,
    );
  }

  for (const m of text.matchAll(NEUTRAL_RX)) {
    if (overlaps(taken, m.index, m.index + m[0].length)) continue;
    const code = m[2].replace(/\s+/g, " ");
    const form = NEUTRAL_FORMS.find((f) => !f.dashed && f.code === code);
    const name = caseNameBefore(text, m.index);
    keep(
      {
        type: "neutral",
        value: `${m[1]} ${code} ${m[3]}`,
        quote: m[0],
        start: m.index,
        jurisdiction: form?.jurisdiction ?? null,
        detail: {
          year: m[1],
          court_code: code,
          number: m[3],
          ...(m[4] ? { pin: `¶${m[4]}` } : {}),
          ...(name ? { case_name: name } : {}),
        },
      },
      m.index + m[0].length,
    );
  }

  for (const m of text.matchAll(CASE_RX)) {
    if (overlaps(taken, m.index, m.index + m[0].length)) continue;
    const reporter = REPORTER_BY_KEY.get(normAbbr(m[2]));
    if (!reporter) continue;
    const court = (m[5] ?? "").trim();
    const fromCourt = court ? jurisdictionOfCourt(court) : null;
    const name = caseNameBefore(text, m.index);
    keep(
      {
        type: "case",
        value: `${m[1]} ${reporter.abbr} ${m[3]}`,
        quote: m[0],
        start: m.index,
        jurisdiction: fromCourt ?? reporter.jurisdiction,
        detail: {
          volume: m[1],
          reporter: reporter.abbr,
          page: m[3],
          ...(m[4] ? { pin: m[4] } : {}),
          ...(court ? { court } : {}),
          ...(m[6] ? { year: m[6] } : {}),
          ...(name ? { case_name: name } : {}),
        },
      },
      m.index + m[0].length,
    );
  }

  for (const { form, rx } of STATUTE_RXS) {
    for (const m of text.matchAll(rx)) {
      if (overlaps(taken, m.index, m.index + m[0].length)) continue;
      const title = form.titled ? m[1].replace(/\s+/g, " ") : "";
      const section = m[form.titled ? 2 : 1];
      const prefix = form.canonical.replace("{title}", title);
      keep(
        {
          type: "statute",
          value: `${prefix} ${section}`.replace(/\s+/g, " "),
          quote: m[0],
          start: m.index,
          jurisdiction: form.jurisdiction,
          detail: { code: prefix.replace(/,?\s*§$/, ""), section, ...(title ? { title: title.trim() } : {}) },
        },
        m.index + m[0].length,
      );
    }
  }

  // Bare sections last: "§ 48.355" inside "Wis. Stat. § 48.355" is taken.
  const home = opts.jurisdiction ?? null;
  for (const m of text.matchAll(BARE_RX)) {
    if (overlaps(taken, m.index, m.index + m[0].length)) continue;
    const sDot = !m[1];
    if (sDot && !(home && S_DOT_STATES.has(home))) continue;
    const section = m[2] ?? m[4];
    const prefix = home ? BARE_SECTION_PREFIX[home] : undefined;
    keep(
      {
        type: "statute",
        value: prefix ? `${prefix} ${section}` : `§ ${section}`,
        quote: m[0],
        start: m.index,
        jurisdiction: prefix ? home : null,
        detail: { section: section, ...(prefix ? { code: prefix.replace(/\s*§$/, ""), assumed: "case_jurisdiction" } : {}) },
      },
      m.index + m[0].length,
    );
  }

  out.sort((a, b) => a.start - b.start);
  // A parallel cite ("2019 WI 23, 385 Wis. 2d 1, 926 N.W.2d 157") is the
  // same decision: a regional reporter in the chain takes the state from
  // the cite before it.
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    const cur = out[i];
    if (cur.type !== "case" || cur.jurisdiction || prev.type === "statute" || !prev.jurisdiction) continue;
    const gap = text.slice(prev.start + prev.quote.length, cur.start);
    if (/^\s*,\s*(?:¶+\s*\d{1,4}\s*,\s*)?$/.test(gap)) {
      cur.jurisdiction = prev.jurisdiction;
      cur.detail.parallel_to = prev.value;
    }
  }
  return out;
}
