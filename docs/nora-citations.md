# NORA: recognising legal citations in any US state

Phase E of the litigation-repo convergence plan. litdb-platform read
citations with Eyecite (Python) and a few regexes; mike now has its own
TypeScript recogniser in `backend/src/lib/citations/`, used by the
enrichment rules pass (`docs/nora-case-enrichment.md`). It replaces the
earlier Wisconsin-only rules.

Rules only. No model, nothing leaves the server, and every finding keeps the
exact text it came from, so the enrichment quote check and the database
trigger still hold.

## What it reads

| Type | Examples | Normal form |
|---|---|---|
| `case` | `750 N.W.2d 293, 298 (Minn. Ct. App. 2008)`, `512 F.3d 101 (7th Cir. 2009)`, `45 Cal. App. 5th 12` | `750 N.W.2d 293` |
| `neutral` | `2019 WI 23, ¶ 12`, `2011 IL App (1st) 101234`, `2019-Ohio-1234`, `2018-NMSC-012`, `2017 S.D. 40` | `2019 WI 23` |
| `statute` | `Minn. Stat. § 260C.301`, `42 U.S.C. § 675(5)(E)`, `45 C.F.R. § 1356.21`, `750 ILCS 5/602.7`, `Cal. Welf. & Inst. Code § 300`, `Okla. Stat. tit. 10A, § 1-4-904`, `RCW 13.34.180`, `R.C. 2151.414` | `Wash. Rev. Code § 13.34.180` |

Tables (`tables.ts`) cover federal reporters, the seven regional reporters,
the state-only reporters still in common use, the public-domain forms of 14
states, and the statute styles of every state plus D.C., the U.S. Code and
the C.F.R. Short official forms (`RCW`, `ORS`, `MCL`, `K.S.A.`, `O.C.G.A.`,
`N.J.S.A.`, `R.C.`, …) map to one normal form per code.

## Jurisdiction

Each finding carries a `nora_cases.jurisdiction` code (`us-mn`,
`us-federal`, …) or none:

- A state-only reporter or a public-domain cite names its state.
- A regional reporter (N.W.2d, P.3d, So. 3d, …) takes the state from the
  court in the year parenthetical (`(Minn. Ct. App. 2008)` → `us-mn`;
  `(7th Cir. 2009)`, `(W.D. Wis. 2015)` → `us-federal`).
- A regional cite in a parallel chain (`2019 WI 23, 385 Wis. 2d 1, 926
  N.W.2d 157`) takes the state of the cite before it (`detail.parallel_to`).
- A bare section (`§ 48.355`) is read as the **case's** state code, with
  `detail.assumed = "case_jurisdiction"`. `s. 48.38` is read only in
  Wisconsin and Florida, whose style it is. In a state whose code needs a
  title or a named code (Texas, California, New York, Oklahoma, …), or when
  the case has no state, a bare section stays `§ x` with no jurisdiction.

## What goes into enrichment

`kind` is `citation` (case and neutral) or `statute`; `method` is
`rules:citation_case`, `rules:citation_neutral` or `rules:statute`; `detail`
has `jurisdiction` plus, when the text gives them, `reporter`, `volume`,
`page`, `pin`, `court`, `year`, `case_name`, `code`, `section`, `title`.
`RULES_VERSION` is bumped (`rules-2026-12-11.2`), so after deploy run
`npm run backfill:case-search` once: it also queues enrichment for every
document whose rules pass is stale. No migration: the enrichment tables already store `detail`.

## Limits

- No short forms (`Id.`, `Doe, 385 Wis. 2d at 9`), no court rules, no
  session laws, no administrative codes other than the C.F.R.
- Case names are read only in the plain "A v. B," or "In re X," shape just
  before a cite.
- A cite split across a page break is missed (passages never cross pages).
- Not a validator: a well-formed cite to a case that does not exist is still
  found. Checking that a cite is real needs CourtListener's citation lookup
  (`lib/courtlistener.ts` already talks to it) and is left for later.

## Tests

`backend/src/lib/citations/citations.test.ts` (made-up cites only),
`backend/src/lib/enrichment/enrichment.test.ts`, and
`backend/src/modules/cases/__tests__/cases.enrichment.test.ts` (the job reads
the case's jurisdiction and passes it on).
