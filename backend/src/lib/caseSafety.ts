// Safety flags for statements in a case record and for drafts before they
// are sent (docs/nora-case-timeline-proof.md).
//
// A flag says what a piece of text might do to the person who wrote it, or
// what it says beyond what a document shows. It never says what to file,
// whether a claim is right, or what the law requires. Every note is a prompt
// to check something, written for a self-represented reader.
//
// The rules are plain word lists, matched on word boundaries and case
// insensitively, so a flag is easy to explain and easy to argue with. They
// are generic to every case type. A term list catches wording, not meaning,
// so a flag can be wrong both ways; the notes say "may".

export const SAFETY_CATEGORIES = [
  "threat_or_harassment",
  "no_contact_order",
  "self_incrimination",
  "unsupported_accusation",
  "accusation_wording",
  "legal_conclusion",
  "overclaim_from_absence",
  "money_and_child_contact",
  "confidential_detail",
] as const;
export type SafetyCategory = (typeof SAFETY_CATEGORIES)[number];

export type SafetySeverity = "critical" | "high" | "medium";

export type SafetyFlag = {
  category: SafetyCategory;
  severity: SafetySeverity;
  /** The words that matched, as written in the text. */
  matched: string[];
  note: string;
};

export type SafetyScan = {
  flags: SafetyFlag[];
  /** No critical or high flag. Medium flags still deserve a look. */
  clear: boolean;
};

type Rule = {
  category: SafetyCategory;
  severity: SafetySeverity;
  terms: RegExp[];
  note: string;
  /** Only when the statement cites no document page. */
  uncitedOnly?: boolean;
  /** Only when the statement does cite a document page. */
  citedOnly?: boolean;
  /** Fires only when one of these also matches. */
  pairedWith?: RegExp[];
};

const words = (...list: string[]): RegExp[] =>
  list.map((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`, "giu"));

const ACCUSATIONS = words(
  "fabricat(?:ed|ing|ion)",
  "lied",
  "lying",
  "liars?",
  "perjury",
  "perjured",
  "fraud(?:ulent)?",
  "corrupt(?:ion)?",
  "conspir(?:acy|ed|ing)",
  "cover[- ]up",
  "retaliat(?:ed|ion|ory|ing)",
  "malicious(?:ly)?",
  "criminal conduct",
  "falsified",
);

export const SAFETY_RULES: readonly Rule[] = [
  {
    category: "threat_or_harassment",
    severity: "critical",
    terms: words(
      "kill",
      "hurt you",
      "destroy you",
      "expose you",
      "make you pay",
      "you will regret",
      "you'll regret",
      "watch your back",
      "post (?:it|this|them|you)? ?online",
      "show up at your (?:house|home|work)",
    ),
    note: "This may read as a threat or harassment, and could be used against the writer in this case or another. Reread it before it goes anywhere.",
  },
  {
    category: "no_contact_order",
    severity: "high",
    terms: words(
      "no[- ]contact(?: order)?",
      "restraining order",
      "protective order",
      "protection order",
      "injunction",
      "CPO",
      "contact (?:them|her|him) directly",
    ),
    note: "This mentions a no-contact, protective or similar order. Check what the order allows before anything is sent to, or about, the person it protects.",
  },
  {
    category: "self_incrimination",
    severity: "high",
    terms: words(
      "i confess",
      "i admit",
      "i used",
      "i was using",
      "i was high",
      "i was drunk",
      "criminal charges?",
      "pending charges?",
      "probation violation",
      "parole violation",
      "warrant",
    ),
    note: "This may describe the writer's own conduct in a way that could be used in a criminal or other proceeding. Consider talking to a lawyer before sharing it.",
  },
  {
    category: "unsupported_accusation",
    severity: "high",
    terms: ACCUSATIONS,
    uncitedOnly: true,
    note: "This accuses someone of misconduct and cites no document page. Describing what a document shows, with its page, is easier for others to check than a description of motive or character.",
  },
  {
    category: "accusation_wording",
    severity: "medium",
    terms: ACCUSATIONS,
    citedOnly: true,
    note: "This uses accusing words. The cited page shows what it shows; words about motive or character go beyond it.",
  },
  {
    category: "legal_conclusion",
    severity: "medium",
    terms: words(
      "illegal(?:ly)?",
      "unlawful(?:ly)?",
      "unconstitutional",
      "liable",
      "negligen(?:t|ce)",
      "violated (?:my|our|his|her|their) (?:constitutional )?rights",
      "due process violation",
      "inadmissible",
      "admissible",
      "in contempt",
    ),
    note: "This states a legal conclusion. NORA shows what documents say; whether something is legally so is for a court.",
  },
  {
    category: "overclaim_from_absence",
    severity: "medium",
    terms: words(
      "withheld",
      "withholding",
      "destroyed",
      "never existed",
      "did not exist",
      "does not exist",
      "concealed",
      "hid(?:den|ing)?",
    ),
    note: "A record that has not been found may still exist. \"Not located in the records reviewed\" says only what is known.",
  },
  {
    category: "money_and_child_contact",
    severity: "high",
    terms: words("pay(?:s|ing|ment)?", "money", "settlement", "damages", "compensation", "\\$\\d[\\d,]*"),
    pairedWith: words("visit(?:s|ation)?", "contact", "custody", "return(?:ed)? home", "reunif(?:y|ication)", "placement"),
    note: "This links money with contact with a child or the child's return. Keeping requests about a child separate from money avoids it being read as a demand.",
  },
  {
    category: "confidential_detail",
    severity: "medium",
    terms: [
      ...words(
        "date of birth",
        "DOB",
        "social security",
        "SSN",
        "medical records?",
        "diagnos(?:is|ed)",
        "mental health",
        "therapy",
        "therapist",
        "substance use",
        "drug (?:test|screen)s?",
        "toxicology",
        "juvenile records?",
        "home address",
        "school name",
      ),
      /\b\d{3}-\d{2}-\d{4}\b/g,
    ],
    note: "This may contain confidential details (health, identifiers, a child's records or whereabouts). Check the court's confidentiality rules before it is filed or shared outside the case.",
  },
];

function matches(text: string, patterns: readonly RegExp[]): string[] {
  const found: string[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const m of text.matchAll(pattern)) {
      if (!found.includes(m[0])) found.push(m[0]);
    }
  }
  return found;
}

const SEVERITY_ORDER: Record<SafetySeverity, number> = { critical: 0, high: 1, medium: 2 };

/**
 * Flags for one piece of text. `cited` is whether the statement cites at
 * least one document page; drafts pass false.
 */
export function scanSafety(text: string, options: { cited: boolean }): SafetyScan {
  const flags: SafetyFlag[] = [];
  if (text.trim().length === 0) return { flags, clear: true };
  for (const rule of SAFETY_RULES) {
    if (rule.uncitedOnly && options.cited) continue;
    if (rule.citedOnly && !options.cited) continue;
    const matched = matches(text, rule.terms);
    if (matched.length === 0) continue;
    if (rule.pairedWith && matches(text, rule.pairedWith).length === 0) continue;
    flags.push({ category: rule.category, severity: rule.severity, matched, note: rule.note });
  }
  flags.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return { flags, clear: !flags.some((f) => f.severity !== "medium") };
}
