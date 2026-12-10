// Per-form extractors: the facts a classified filing states on its face
// (docs/phase5-docket-loading.md). Each proposes a value with the page and
// the words it read it from; none is a finding until a side adopts it.
//
// Only what a form prints in a fixed place is read: dates on the hearing
// line, the signature date, the caption's date of birth. Checkboxes are
// not read (a text layer does not say reliably which box is ticked).

import { firstDateIn, isoFromLongDate, isoFromNumericDate, type PageSignals } from "./pageSignals";

export type ProposedFact = {
  fact: string;
  value: unknown;
  /** For an item of a pack collection (hearings, placement changes, ...). */
  collection?: string;
  itemKey?: string;
  /** 0-based page in the stack the value was read from. */
  page: number;
  /** The words it was read from, at most 200 characters. */
  quote: string;
  extractor: string;
  confidence: number;
};

export type ExtractInput = {
  documentTypeId: string;
  /** Text of the document's pages, in order. */
  texts: string[];
  pages: PageSignals[];
};

type Found = { value: string; page: number; quote: string };

function quoteAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 40);
  return text.slice(start, Math.min(text.length, index + length + 40)).replace(/\s+/g, " ").trim().slice(0, 200);
}

/** First match of rx on any page; group 1 parsed as a date. */
function findDate(input: ExtractInput, rx: RegExp, maxPages = input.texts.length): Found | null {
  for (let i = 0; i < Math.min(maxPages, input.texts.length); i++) {
    const text = input.texts[i];
    const m = rx.exec(text);
    if (!m) continue;
    const raw = m[1].replace(/_+/g, "").trim();
    const iso = isoFromLongDate(raw) ?? isoFromNumericDate(raw) ?? firstDateIn(raw);
    if (iso) return { value: iso, page: input.pages[i].index, quote: quoteAround(text, m.index, m[0].length) };
  }
  return null;
}

/** "A hearing was held on [Date] November 24, 2025", "... Custody was held on [Date] 12/18/2024___". */
const HELD_ON = /\bwas\s+held\s+on\s*(?:\[Date\])?\s*([A-Z][a-z]+\s+\d{1,2},\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i;
const SIGNED = /DATE\s+SIGNED\s*:\s*([A-Z][a-z]+\s+\d{1,2},\s+\d{4})/;
const CHILD_DOB = /(?:Date\s+of\s+birth\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{4}))|(?:(\d{1,2}[/-]\d{1,2}[/-]\d{4})[_\s]*\n?\s*Date\s+of\s+Birth)/i;
const HEARING_TABLE = /\bDate\s+Time\s+Location\s*\n?\s*(\d{1,2}[-/]\d{1,2}[-/]\d{4})/i;

function signedOn(input: ExtractInput): Found | null {
  return findDate(input, SIGNED);
}

function heldOn(input: ExtractInput): Found | null {
  return findDate(input, HELD_ON, 2);
}

function childBirthDate(input: ExtractInput): Found | null {
  const head = input.texts[0]?.slice(0, 1500) ?? "";
  const m = CHILD_DOB.exec(head);
  if (!m) return null;
  const iso = isoFromNumericDate(m[1] ?? m[2]);
  return iso ? { value: iso, page: input.pages[0].index, quote: quoteAround(head, m.index, m[0].length) } : null;
}

function stampFiled(input: ExtractInput): Found | null {
  const p = input.pages.find((pg) => pg.stampDate);
  return p?.stampDate ? { value: p.stampDate, page: p.index, quote: `Filed ${p.stampDate} (e-filing stamp)` } : null;
}

function fact(
  name: string,
  value: unknown,
  from: Found | { page: number; quote: string },
  extractor: string,
  confidence: number,
  item?: { collection: string; itemKey: string },
): ProposedFact {
  return {
    fact: name,
    value,
    ...(item ? { collection: item.collection, itemKey: item.itemKey } : {}),
    page: from.page,
    quote: from.quote,
    extractor,
    confidence,
  };
}

/** The document says what it is: a boolean fact true by its existence. */
function existence(input: ExtractInput, names: string[], extractor: string): ProposedFact[] {
  const from = { page: input.pages[0].index, quote: "The document itself" };
  return names.map((n) => fact(n, true, from, extractor, 0.9));
}

const PLACEMENT_KINDS: Record<string, string> = {
  placement_change_order_out_to_out: "out_to_out",
  placement_change_order_in_to_out: "in_to_out",
  placement_change_order_out_to_in: "out_to_in",
  placement_change_order_in_to_in: "in_to_in",
};

type Extractor = (input: ExtractInput) => ProposedFact[];

const EXTRACTORS: Record<string, Extractor> = {
  chips_petition(input) {
    const out = existence(input, ["petitionFiled"], "wi.chips_petition");
    const filed = stampFiled(input);
    if (filed) out.push(fact("petitionFiledOn", filed.value, filed, "wi.chips_petition", 0.9));
    const dob = childBirthDate(input);
    if (dob) out.push(fact("childBirthDate", dob.value, dob, "wi.caption", 0.8));
    return out;
  },
  tpc_order(input) {
    const out = existence(input, ["removedBeforeDisposition", "removedFromHome"], "wi.jd1711");
    const held = heldOn(input);
    if (held) {
      out.push(fact("custodyDecisionAt", held.value, held, "wi.jd1711", 0.85));
      out.push(fact("removedOn", held.value, held, "wi.jd1711", 0.6));
    }
    const dob = childBirthDate(input);
    if (dob) out.push(fact("childBirthDate", dob.value, dob, "wi.caption", 0.8));
    return out;
  },
  dispositional_order_tpr_notice(input) {
    // The TPR-notice version is the form for a child placed out of the home.
    const out = existence(input, ["dispositionEntered", "outOfHomePlacement"], "wi.jc1611t");
    const on = signedOn(input) ?? heldOn(input);
    if (on) out.push(fact("dispositionalOrderOn", on.value, on, "wi.jc1611t", 0.9));
    return out;
  },
  dispositional_order(input) {
    const out = existence(input, ["dispositionEntered"], "wi.jc1611");
    const on = signedOn(input) ?? heldOn(input);
    if (on) out.push(fact("dispositionalOrderOn", on.value, on, "wi.jc1611", 0.9));
    return out;
  },
  permanency_hearing_order(input) {
    const held = heldOn(input);
    if (!held) return [];
    const item = { collection: "permanencyHearings", itemKey: held.value };
    return [
      fact("on", held.value, held, "wi.jd1791", 0.9, item),
      fact("held", true, held, "wi.jd1791", 0.9, item),
    ];
  },
  notice_of_hearing(input) {
    const on = findDate(input, HEARING_TABLE, 1);
    if (!on) return [];
    return [fact("on", on.value, on, "wi.jd1724", 0.85, { collection: "hearings", itemKey: on.value })];
  },
  revision_request: (input) => existence(input, ["revisionRequested"], "wi.jd1766"),
  revision_order: (input) => existence(input, ["revisionGranted"], "wi.jd1786t"),
  extension_request: (input) => existence(input, ["extensionRequested"], "wi.jd1764"),
  tpr_petition: (input) => existence(input, ["tprPetitionFiled"], "wi.jc1630"),
  notice_of_appeal: (input) => existence(input, ["appealFiled"], "wi.notice_of_appeal"),
  tpr_order(input) {
    const out = existence(input, ["tprOrderEntered"], "wi.jc1639");
    const on = signedOn(input);
    if (on) out.push(fact("tprOrderEnteredOn", on.value, on, "wi.jc1639", 0.9));
    return out;
  },
};

for (const [typeId, kind] of Object.entries(PLACEMENT_KINDS)) {
  EXTRACTORS[typeId] = (input) => {
    const on = signedOn(input) ?? heldOn(input);
    if (!on) return [];
    const item = { collection: "placementChanges", itemKey: on.value };
    return [
      fact("on", on.value, on, `wi.${typeId}`, 0.85, item),
      fact("kind", kind, on, `wi.${typeId}`, 0.9, item),
    ];
  };
}

/** Facts the document states, for the types that have an extractor. */
export function extractFacts(input: ExtractInput): ProposedFact[] {
  const run = EXTRACTORS[input.documentTypeId];
  const out = run ? run(input) : [];
  // An ICWA-version form (IW-) says the child is an Indian child.
  const iw = input.pages.find((p) => p.footerForms.some((f) => f.startsWith("IW-")));
  if (iw) out.push(fact("isIndianChild", true, { page: iw.index, quote: iw.footerForms.join(", ") }, "wi.icwa_form", 0.8));
  return out;
}

/** The date that names this document's item, for per-item document types. */
export function itemKeyOf(facts: ProposedFact[]): string | null {
  return facts.find((f) => f.collection && f.itemKey)?.itemKey ?? null;
}

export function hasExtractor(documentTypeId: string): boolean {
  return documentTypeId in EXTRACTORS;
}
