# Case timeline, "supported" and "not yet proven", and safety flags

Phase D of the litigation-repo convergence plan. It rewrites in TypeScript
three patterns from an older private Python prototype (a case-analysis packet
with supported and not-yet-proven findings, a red-team check on their
wording, and a safety scan for outgoing text). No code, fixtures, word lists
or names were copied; the tests use made-up data.

Nothing here is stored. Like the rest of the report, the timeline and both
proof sections are derived from the record on every read, so no migration is
needed. Code: `backend/src/modules/cases/cases.proof.ts` and
`backend/src/lib/caseSafety.ts`.

## What it is not

These features show what the record holds and what documents a side has
pointed to. They do not say whether a statement is true, what it means in
law, how strong a case is, or what anyone should file or do next. The
prototype also ranked next actions; that was left out because ranking a
litigant's options reads as legal advice. Each section carries a fixed
sentence saying what it does not mean, and the sentences are part of the
sealed report.

## Timeline

Dated events in date order, from three sources:

| Source | Date | Notes |
|---|---|---|
| Filings | `filed_on` of a live case document | "Filed: title" |
| Orders | `signed_on` and `effective_on` of each live order version | Effective is left out when it is the signing date. Cites the order's document |
| Statements | the kind's own date field, else `occurred_on` | `visit.on`, `visitation_change.effective_on`, `permanency_goal.set_on`, `barrier.raised_on`, `assistance.offered_on`, `assistance_outcome.on`, `communication.sent_on`, `stage_claim.as_of`; a `case_fact` whose value is a date |

Every event says which field its date came from, its standing (proposed,
agreed, entered, contested) and the pages it cites. Live statements with no
date are listed separately, so a reader sees what is missing from the line.
Withdrawn and superseded statements are left out. Record-keeping kinds
(`report_signoff`, `flag_resolution`, `document_type`, `requirement`,
`order_version`) are not statements; orders come in through their versions.

- The sealed report carries the **shared-only** timeline, so both sides see
  the same one with the same digest.
- `GET /cases/:caseId/timeline` gives the reader's timeline: the shared one
  plus their own side's drafts and private filings, each marked `side`.

## Supported and not yet proven

Every live shared statement (the same kinds as the timeline) lands in one of
two sections of the report.

**Supported** when both hold:

1. it cites at least one page of a case document that is shared, not
   withdrawn, and at least that many pages long; and
2. no other side's latest word on it is a dispute.

**Not yet proven** otherwise, with every reason that applies:

| Reason | Meaning |
|---|---|
| `no_document_cited` | No evidence at all |
| `no_page_cited` | A document is named but no page |
| `cited_document_not_available` | The document is private to one side, withdrawn, or not one the reader can see |
| `page_beyond_document` | The page number is past the document's page count |
| `disputed` | Another side disputes it (the line names which) |

Supported lines list their usable pages first, so every supported line in the
report and the CSV starts with a page cite. A court-entered statement with no
page is still "not yet proven": the section is about what documents show,
not about who said it.

The fixed sentences: "Supported ... does not mean a court has found it true,
or that the page proves more than it says." "Not yet proven ... does not mean
the statement is false, or that a record does not exist: a record that has
not been cited is described only as not located in the records reviewed."

## Safety flags

`scanSafety(text, { cited })` matches word lists on word boundaries, case
insensitively. Each flag has a category, a severity, the words as written,
and a note phrased as something to check. Flags appear on every proof line,
and `safety_counts` totals them for the report.

| Category | Severity | Fires on |
|---|---|---|
| `threat_or_harassment` | critical | Wording that may read as a threat or harassment |
| `no_contact_order` | high | No-contact, protective, restraining orders, injunctions |
| `self_incrimination` | high | First-person admissions, charges, warrants, probation |
| `unsupported_accusation` | high | Fraud, lying, fabrication, retaliation and the like, with **no** page cited |
| `accusation_wording` | medium | The same words **with** a page cited |
| `legal_conclusion` | medium | Illegal, unconstitutional, liable, negligent, admissible... |
| `overclaim_from_absence` | medium | Withheld, destroyed, never existed, concealed |
| `money_and_child_contact` | high | Money words together with visits, contact, custody, return or placement |
| `confidential_detail` | medium | Health, identifiers (including an SSN pattern), a child's records or address |

`clear` is true when no flag is critical or high.

`POST /cases/:caseId/safety-check` with `{ "text": "...", "cited": false }`
scans a draft before it is sent or filed. Only case members may call it
(404 otherwise), the text is at most 20,000 characters, and nothing is stored
or logged.

Word lists catch wording, not meaning, so a flag can be wrong in both
directions; the notes say "may".

## Report format

The report format is now `nora-case-report-v2`: the body gains `timeline` and
`proof`. A sign-off made on a v1 report names a digest no v2 report has, so
after deploy existing sign-offs show as "signed an earlier version" until the
sides sign again. The CSV gains `supported`, `not yet proven` and `timeline`
rows. The web report shows three new sections: Timeline, Supported by
documents, Not yet proven.

## Decisions taken while building (open to revision)

1. **A dispute moves a cited statement to "not yet proven".** The alternative
   is to keep it supported and mark it disputed. Moving it keeps "supported"
   meaning something both sides can read the same way.
2. **Safety rules live in code, not in jurisdiction packs.** The plan said
   pack rules. The categories are the same for every case type and state, so
   they are generic for now; a pack could add terms later if a state needs
   them.
3. **No migration.** 20261211_11 was reserved for this phase and is not used.
4. **The report shows the timeline in full.** A large docket makes a long
   section; paging or a date filter can come with the UI redesign.
5. **No draft-check UI yet.** The endpoint exists; wiring it into the message
   and statement forms is left for the UI redesign.
