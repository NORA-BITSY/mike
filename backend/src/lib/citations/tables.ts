// Tables for recognising US legal citations (docs/nora-citations.md).
//
// Written from the public Bluebook-style abbreviations, not copied from any
// library. Jurisdictions use the same codes as nora_cases.jurisdiction:
// "us-wi", "us-mn", ..., "us-federal". A regional reporter carries no
// jurisdiction of its own; the court in the year parenthetical says which
// state, when there is one.

/** A case reporter: its normal abbreviation and whose decisions it prints. */
export type Reporter = { abbr: string; jurisdiction: string | null };

const r = (jurisdiction: string | null, ...abbrs: string[]): Reporter[] =>
  abbrs.map((abbr) => ({ abbr, jurisdiction }));

export const REPORTERS: Reporter[] = [
  // Federal
  ...r(
    "us-federal",
    "U.S.", "S. Ct.", "L. Ed.", "L. Ed. 2d",
    "F.", "F.2d", "F.3d", "F.4th", "F. Supp.", "F. Supp. 2d", "F. Supp. 3d", "F. App'x",
    "B.R.", "F.R.D.", "Fed. Cl.",
  ),
  // Regional (the parenthetical names the state)
  ...r(
    null,
    "A.", "A.2d", "A.3d", "N.E.", "N.E.2d", "N.E.3d", "N.W.", "N.W.2d", "N.W.3d",
    "P.", "P.2d", "P.3d", "S.E.", "S.E.2d", "S.W.", "S.W.2d", "S.W.3d", "So.", "So. 2d", "So. 3d",
  ),
  // State-only reporters
  ...r("us-ca", "Cal. Rptr.", "Cal. Rptr. 2d", "Cal. Rptr. 3d", "Cal.", "Cal. 2d", "Cal. 3d", "Cal. 4th", "Cal. 5th",
    "Cal. App.", "Cal. App. 2d", "Cal. App. 3d", "Cal. App. 4th", "Cal. App. 5th"),
  ...r("us-ny", "N.Y.S.", "N.Y.S.2d", "N.Y.S.3d", "N.Y.", "N.Y.2d", "N.Y.3d", "A.D.", "A.D.2d", "A.D.3d",
    "Misc.", "Misc. 2d", "Misc. 3d"),
  ...r("us-il", "Ill. Dec.", "Ill.", "Ill. 2d", "Ill. App.", "Ill. App. 2d", "Ill. App. 3d"),
  ...r("us-wi", "Wis.", "Wis. 2d"),
  ...r("us-mn", "Minn."),
  ...r("us-mi", "Mich.", "Mich. App."),
  ...r("us-ia", "Iowa"),
  ...r("us-oh", "Ohio St.", "Ohio St. 2d", "Ohio St. 3d", "Ohio App.", "Ohio App. 2d", "Ohio App. 3d"),
  ...r("us-ma", "Mass.", "Mass. App. Ct."),
  ...r("us-pa", "Pa.", "Pa. Super.", "Pa. Commw."),
  ...r("us-nj", "N.J.", "N.J. Super."),
  ...r("us-wa", "Wash.", "Wash. 2d", "Wash. App.", "Wash. App. 2d"),
  ...r("us-or", "Or.", "Or. App."),
  ...r("us-az", "Ariz.", "Ariz. App."),
  ...r("us-ks", "Kan.", "Kan. App.", "Kan. App. 2d"),
  ...r("us-ne", "Neb.", "Neb. App."),
  ...r("us-nc", "N.C.", "N.C. App."),
  ...r("us-sc", "S.C."),
  ...r("us-ga", "Ga.", "Ga. App."),
  ...r("us-va", "Va.", "Va. App."),
  ...r("us-ct", "Conn.", "Conn. App."),
  ...r("us-md", "Md.", "Md. App."),
  ...r("us-mt", "Mont."),
  ...r("us-id", "Idaho"),
  ...r("us-hi", "Haw."),
  ...r("us-nm", "N.M."),
  ...r("us-nv", "Nev."),
  ...r("us-vt", "Vt."),
  ...r("us-nh", "N.H."),
  ...r("us-ar", "Ark.", "Ark. App."),
  ...r("us-wv", "W. Va."),
];

/**
 * Public-domain (neutral) citation forms: year, court code, number.
 * `code` is written as it appears between year and number.
 */
export type NeutralForm = { code: string; jurisdiction: string; dashed?: boolean };

export const NEUTRAL_FORMS: NeutralForm[] = [
  { code: "WI App", jurisdiction: "us-wi" },
  { code: "WI", jurisdiction: "us-wi" },
  { code: "ND App", jurisdiction: "us-nd" },
  { code: "ND", jurisdiction: "us-nd" },
  { code: "S.D.", jurisdiction: "us-sd" },
  { code: "MT", jurisdiction: "us-mt" },
  { code: "OK CIV APP", jurisdiction: "us-ok" },
  { code: "OK CR", jurisdiction: "us-ok" },
  { code: "OK", jurisdiction: "us-ok" },
  { code: "UT App", jurisdiction: "us-ut" },
  { code: "UT", jurisdiction: "us-ut" },
  { code: "VT", jurisdiction: "us-vt" },
  { code: "ME", jurisdiction: "us-me" },
  { code: "WY", jurisdiction: "us-wy" },
  { code: "COA", jurisdiction: "us-co" },
  { code: "CO", jurisdiction: "us-co" },
  { code: "Ark. App.", jurisdiction: "us-ar" },
  { code: "Ark.", jurisdiction: "us-ar" },
  { code: "PA Super", jurisdiction: "us-pa" },
  { code: "IL App (1st)", jurisdiction: "us-il" },
  { code: "IL App (2d)", jurisdiction: "us-il" },
  { code: "IL App (3d)", jurisdiction: "us-il" },
  { code: "IL App (4th)", jurisdiction: "us-il" },
  { code: "IL App (5th)", jurisdiction: "us-il" },
  { code: "IL", jurisdiction: "us-il" },
  // Written with dashes: 2019-Ohio-1234, 2019-NMSC-012.
  { code: "Ohio", jurisdiction: "us-oh", dashed: true },
  { code: "NMSC", jurisdiction: "us-nm", dashed: true },
  { code: "NMCA", jurisdiction: "us-nm", dashed: true },
];

/**
 * Statute and regulation forms. `rx` is the part before the section; the
 * normal form is `${canonical} ${section}`. A titled form (tit. 10A, ch. 119,
 * 42 U.S.C.) captures its title in group 1 and puts it in with {title}.
 */
export type StatuteForm = { rx: string; canonical: string; jurisdiction: string; titled?: boolean };

const SEC = String.raw`\s*(?:§§?|sec\.|section)?\s*`;

export const STATUTE_FORMS: StatuteForm[] = [
  // Federal, titled: 42 U.S.C. § 675, 45 C.F.R. § 1356.21
  { rx: String.raw`(\d{1,2})\s+U\.\s?S\.\s?C\.(?:\s?A\.)?${SEC}`, canonical: "{title} U.S.C. §", jurisdiction: "us-federal", titled: true },
  { rx: String.raw`(\d{1,2})\s+C\.\s?F\.\s?R\.${SEC}`, canonical: "{title} C.F.R. §", jurisdiction: "us-federal", titled: true },
  // Titled state forms
  { rx: String.raw`Okla\.\s+Stat\.\s+tit\.\s*(\d{1,3}[A-Z]?),${SEC}`, canonical: "Okla. Stat. tit. {title}, §", jurisdiction: "us-ok", titled: true },
  { rx: String.raw`Del\.\s+Code(?:\s+Ann\.)?\s+tit\.\s*(\d{1,3}),${SEC}`, canonical: "Del. Code Ann. tit. {title}, §", jurisdiction: "us-de", titled: true },
  { rx: String.raw`Vt\.\s+Stat\.(?:\s+Ann\.)?\s+tit\.\s*(\d{1,3}[A-Z]?),${SEC}`, canonical: "Vt. Stat. Ann. tit. {title}, §", jurisdiction: "us-vt", titled: true },
  { rx: String.raw`Me\.\s+(?:Rev\.\s+)?Stat\.(?:\s+Ann\.)?\s+tit\.\s*(\d{1,3}[A-Z]?),${SEC}`, canonical: "Me. Stat. tit. {title}, §", jurisdiction: "us-me", titled: true },
  { rx: String.raw`(\d{1,2})\s+Pa\.\s?(?:C\.\s?S\.|Cons\.\s+Stat\.)(?:\s+Ann\.)?${SEC}`, canonical: "{title} Pa. Cons. Stat. §", jurisdiction: "us-pa", titled: true },
  { rx: String.raw`(?:Mass\.\s+Gen\.\s+Laws(?:\s+Ann\.)?\s+ch\.|G\.\s?L\.\s+c\.)\s*(\d{1,3}[A-Z]?),${SEC}`, canonical: "Mass. Gen. Laws ch. {title}, §", jurisdiction: "us-ma", titled: true },
  { rx: String.raw`(\d{1,3})\s+(?:ILCS|Ill\.\s+Comp\.\s+Stat\.(?:\s+Ann\.)?)\s+`, canonical: "{title} ILCS", jurisdiction: "us-il", titled: true },
  // Named codes inside a state's statutes
  { rx: String.raw`Cal\.\s+((?:[A-Z][a-z]*\.?\s+(?:&\s+)?){1,4})Code(?:\s+Ann\.)?${SEC}`, canonical: "Cal. {title}Code §", jurisdiction: "us-ca", titled: true },
  { rx: String.raw`Tex\.\s+((?:[A-Z][a-z]*\.?\s+(?:&\s+)?){1,4})Code(?:\s+Ann\.)?${SEC}`, canonical: "Tex. {title}Code Ann. §", jurisdiction: "us-tx", titled: true },
  { rx: String.raw`N\.\s?Y\.\s+((?:[A-Z][a-z]*\.?\s+(?:&\s+)?){1,4}(?:Law|Act))${SEC}`, canonical: "N.Y. {title} §", jurisdiction: "us-ny", titled: true },
  { rx: String.raw`Md\.\s+Code(?:\s+Ann\.)?,\s+((?:[A-Z][a-z]*\.?\s+(?:&\s+)?){1,4})(?=§|\d)${SEC}`, canonical: "Md. Code Ann., {title}§", jurisdiction: "us-md", titled: true },
  // One-code states
  ...([
    ["Wis\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "Wis. Stat. §", "us-wi"],
    ["Minn\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "Minn. Stat. §", "us-mn"],
    ["(?:Mich\\.\\s+Comp\\.\\s+Laws(?:\\s+Ann\\.)?|MCL)", "Mich. Comp. Laws §", "us-mi"],
    ["Iowa\\s+Code(?:\\s+Ann\\.)?", "Iowa Code §", "us-ia"],
    ["Ind\\.\\s+Code(?:\\s+Ann\\.)?", "Ind. Code §", "us-in"],
    ["(?:Ohio\\s+Rev\\.\\s+Code(?:\\s+Ann\\.)?|R\\.\\s?C\\.)", "Ohio Rev. Code §", "us-oh"],
    ["Fla\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "Fla. Stat. §", "us-fl"],
    ["(?:Ga\\.\\s+Code\\s+Ann\\.|O\\.\\s?C\\.\\s?G\\.\\s?A\\.)", "Ga. Code Ann. §", "us-ga"],
    ["N\\.\\s?C\\.\\s+Gen\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "N.C. Gen. Stat. §", "us-nc"],
    ["S\\.\\s?C\\.\\s+Code(?:\\s+Ann\\.)?", "S.C. Code Ann. §", "us-sc"],
    ["Va\\.\\s+Code(?:\\s+Ann\\.)?", "Va. Code Ann. §", "us-va"],
    ["W\\.\\s?Va\\.\\s+Code(?:\\s+Ann\\.)?", "W. Va. Code §", "us-wv"],
    ["(?:Wash\\.\\s+Rev\\.\\s+Code(?:\\s+Ann\\.)?|RCW)", "Wash. Rev. Code §", "us-wa"],
    ["(?:Or\\.\\s+Rev\\.\\s+Stat\\.|ORS)", "Or. Rev. Stat. §", "us-or"],
    ["(?:Ariz\\.\\s+Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?|A\\.\\s?R\\.\\s?S\\.)", "Ariz. Rev. Stat. §", "us-az"],
    ["(?:Colo\\.\\s+Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?|C\\.\\s?R\\.\\s?S\\.)", "Colo. Rev. Stat. §", "us-co"],
    ["(?:Nev\\.\\s+Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?|NRS)", "Nev. Rev. Stat. §", "us-nv"],
    ["Utah\\s+Code(?:\\s+Ann\\.)?", "Utah Code Ann. §", "us-ut"],
    ["(?:Kan\\.\\s+Stat\\.\\s+Ann\\.|K\\.\\s?S\\.\\s?A\\.)", "Kan. Stat. Ann. §", "us-ks"],
    ["Mo\\.\\s+(?:Rev\\.\\s+)?Stat\\.", "Mo. Rev. Stat. §", "us-mo"],
    ["(?:Ky\\.\\s+Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?|KRS)", "Ky. Rev. Stat. Ann. §", "us-ky"],
    ["Tenn\\.\\s+Code(?:\\s+Ann\\.)?", "Tenn. Code Ann. §", "us-tn"],
    ["Ala\\.\\s+Code", "Ala. Code §", "us-al"],
    ["Miss\\.\\s+Code(?:\\s+Ann\\.)?", "Miss. Code Ann. §", "us-ms"],
    ["La\\.\\s+(?:Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?|R\\.\\s?S\\.)", "La. Rev. Stat. §", "us-la"],
    ["Ark\\.\\s+Code(?:\\s+Ann\\.)?", "Ark. Code Ann. §", "us-ar"],
    ["(?:N\\.\\s?J\\.\\s+Stat\\.(?:\\s+Ann\\.)?|N\\.\\s?J\\.\\s?S\\.\\s?A\\.)", "N.J. Stat. Ann. §", "us-nj"],
    ["Conn\\.\\s+Gen\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "Conn. Gen. Stat. §", "us-ct"],
    ["Neb\\.\\s+Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "Neb. Rev. Stat. §", "us-ne"],
    ["N\\.\\s?D\\.\\s+Cent\\.\\s+Code", "N.D. Cent. Code §", "us-nd"],
    ["S\\.\\s?D\\.\\s+Codified\\s+Laws", "S.D. Codified Laws §", "us-sd"],
    ["Mont\\.\\s+Code\\s+Ann\\.", "Mont. Code Ann. §", "us-mt"],
    ["Idaho\\s+Code(?:\\s+Ann\\.)?", "Idaho Code §", "us-id"],
    ["Wyo\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "Wyo. Stat. Ann. §", "us-wy"],
    ["N\\.\\s?M\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "N.M. Stat. Ann. §", "us-nm"],
    ["Haw\\.\\s+Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "Haw. Rev. Stat. §", "us-hi"],
    ["Alaska\\s+Stat\\.", "Alaska Stat. §", "us-ak"],
    ["N\\.\\s?H\\.\\s+Rev\\.\\s+Stat\\.(?:\\s+Ann\\.)?", "N.H. Rev. Stat. Ann. §", "us-nh"],
    ["R\\.\\s?I\\.\\s+Gen\\.\\s+Laws", "R.I. Gen. Laws §", "us-ri"],
    ["D\\.\\s?C\\.\\s+Code(?:\\s+Ann\\.)?", "D.C. Code §", "us-dc"],
  ] as const).map(([rx, canonical, jurisdiction]) => ({ rx: rx + SEC, canonical, jurisdiction })),
];

/**
 * The bare-section form ("§ 48.355", "s. 48.38") is read as the case's own
 * state code. These are the normal prefixes for that, by jurisdiction.
 * States whose code needs a title or a named code are left out: a bare
 * section there is kept as "§ x" with no jurisdiction.
 */
export const BARE_SECTION_PREFIX: Record<string, string> = Object.fromEntries(
  STATUTE_FORMS.filter((f) => !f.titled && f.jurisdiction !== "us-federal").map((f) => [f.jurisdiction, f.canonical]),
);

/** States whose own style writes a section as "s. 48.38". */
export const S_DOT_STATES = new Set(["us-wi", "us-fl"]);

/** Court abbreviations in a year parenthetical, by jurisdiction. */
export const STATE_COURT_ABBRS: Array<[string, string]> = [
  ["Ala.", "us-al"], ["Alaska", "us-ak"], ["Ariz.", "us-az"], ["Ark.", "us-ar"], ["Cal.", "us-ca"],
  ["Colo.", "us-co"], ["Conn.", "us-ct"], ["Del.", "us-de"], ["D.C.", "us-dc"], ["Fla.", "us-fl"],
  ["Ga.", "us-ga"], ["Haw.", "us-hi"], ["Idaho", "us-id"], ["Ill.", "us-il"], ["Ind.", "us-in"],
  ["Iowa", "us-ia"], ["Kan.", "us-ks"], ["Ky.", "us-ky"], ["La.", "us-la"], ["Me.", "us-me"],
  ["Md.", "us-md"], ["Mass.", "us-ma"], ["Mich.", "us-mi"], ["Minn.", "us-mn"], ["Miss.", "us-ms"],
  ["Mo.", "us-mo"], ["Mont.", "us-mt"], ["Neb.", "us-ne"], ["Nev.", "us-nv"], ["N.H.", "us-nh"],
  ["N.J.", "us-nj"], ["N.M.", "us-nm"], ["N.Y.", "us-ny"], ["N.C.", "us-nc"], ["N.D.", "us-nd"],
  ["Ohio", "us-oh"], ["Okla.", "us-ok"], ["Or.", "us-or"], ["Pa.", "us-pa"], ["R.I.", "us-ri"],
  ["S.C.", "us-sc"], ["S.D.", "us-sd"], ["Tenn.", "us-tn"], ["Tex.", "us-tx"], ["Utah", "us-ut"],
  ["Vt.", "us-vt"], ["Va.", "us-va"], ["Wash.", "us-wa"], ["W. Va.", "us-wv"], ["Wis.", "us-wi"],
  ["Wyo.", "us-wy"],
];
