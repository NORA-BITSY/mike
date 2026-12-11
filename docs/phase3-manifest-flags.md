# Phase 3: the document manifest and flags

Status: **built 2026-12-10** on branch `feat/nora-case-manifest-flags`
(migration `20261210_05_nora_case_manifest.sql`), stacked on phase 2
(`feat/nora-case-requirements`) with the Wisconsin pack from
`feat/wi-chips-jurisdiction-pack` merged in.

## What phase 3 has to prove

Open a case and see, without anyone compiling a list, exactly what is
**missing, contradictory, unclear, unfinished, pending or overdue**, each
item saying why (the pack rule and the record behind it), whose move it is,
and what clears it. Both sides see the same flags, because flags are
computed from the shared record and never stored.

## Where the rules live

The law is data in the case's jurisdiction pack
(`backend/src/lib/jurisdictionPacks/`, see `docs/jurisdiction-packs.md`):
which documents a case must hold (manifest table), which clocks run, and
which checks become flags (flag table), both as GoRules ZEN decision tables.
Phase 3 adds to `us-wi-chips@0.1.0`, which has not shipped:

- `facts`: every fact the manifest and clocks read, with a type (boolean,
  date, dates, number, enum, text). The service refuses a fact the pack does
  not declare, and a value of the wrong type. A test fails if a rule reads an
  undeclared fact.
- `collections`: the item fields of each scoped collection (placement
  changes, hearings, suspensions, ...). Ordered services, assessments and
  tests are drawn from phase 2 requirements of that category
  (`fromRequirements`), so a service requirement asks for its referral
  without anyone restating it.
- Flag rules f009 to f014 for two new check kinds, `requirement` and
  `conflict`. The flag types `unclear` and `contradictory` are now
  implemented. `infeasible` is still declared and not implemented.

The case picks its pack from `nora_cases.jurisdiction`: a pack with that id,
or the one pack for the same country and state (`us-wi` and `us-wi-pierce`
both get `us-wi-chips`). No pack, no manifest; the page says so.

## What the record has to say

Every statement is still a `nora_case_entries` row, under its author's side,
shared or private, append-only, corrected by supersession, answered with
phase 0 confirm and dispute. Four new kinds:

| Kind | Says | Body | Written by |
|---|---|---|---|
| `case_fact` | One fact the pack reads, about the case or one item | `fact`, `value`, optional `collection` and `item_key`, `detail`, `evidence` | `nora_add_case_statement` |
| `document_type` | "This filed document is the JD-1711 custody order" (for item X) | `case_document_id`, `pack_id`, `document_type_id`, `instance_key` | `nora_classify_case_document`, with a row in `nora_case_document_types` |
| `flag_resolution` | "This flag does not apply / is resolved, because ..." | `flag_key`, `state`, `reason`, `evidence` | `nora_add_case_statement` |
| `request` | "We asked the department for the ICPC record on ..." | `title`, `sent_on`, `to_side_id`, `detail`, `evidence` | `nora_add_case_statement` |

Only `document_type` needs a typed row, because it points at a filed
document and that link must be a foreign key. The row is write-once like
every phase 2 row; a deferred trigger refuses a `document_type` entry
without its row, so the generic entry route cannot fake one. The insert
trigger shape-checks the other three bodies and keeps a correction to the
same fact, or the same flag.

## How flags are computed

`GET /cases/:caseId/manifest[?as_of=YYYY-MM-DD]` reads the record through the
reader-scoped functions (the same reads as the phase 2 board, plus
`nora_case_document_types_for` and `nora_case_documents_for`), derives the
pack's input in `cases.flags.ts` (pure), and runs the pack. Nothing is
written.

| Input | Rule |
|---|---|
| Facts | The latest shared statement per side. A court side's word wins; otherwise the latest. Different values between sides, or any dispute, put the fact in conflict: the evaluation still runs on the chosen value, and a high `contradictory` flag names both values. Private drafts are shown to their side but never counted. |
| Derived facts | Used only where no side has stated the fact: an operative dispositional order gives `dispositionEntered` and `dispositionalOrderOn`; a closed case gives `caseClosed`. |
| Documents | A shared document type statement on a shared, live document counts as filed. It is confirmed when the court side made it, when another side confirmed it with no dispute, or when no other side has members. An unconfirmed one past the pack's 14 days is `unfinished`. Sides typing one document differently is `contradictory`. |
| Requirements | Live, shared phase 2 requirements. Missing standard, due date or verifier, or a clause changed by a later order, is `unclear` (owned by the court). Its own due date (fixed, or N days after the order was signed) runs a clock until the completed or verified stage is settled. Stages out of order are `unfinished`; disputed stages are `contradictory`. |
| Waiting on an answer | Request entries until the side asked responds, and shared order versions, requirement terms and stage claims that no other side has confirmed or disputed (phase 2 decision 4: silence is never consent). Past the pack's 14 days each is `pending`. Court statements and one-sided cases wait on nobody. |
| Resolutions | A shared resolution with a reason clears its flag while no other side disputes it. A dispute reopens the flag; the resolution stays on the record beside it. |

Flag keys are stable (`type:target kind:target id[:item]`), so a resolution
keeps applying across evaluations, and every flag names the pack rule that
raised it (`us-wi-chips@0.1.0/flags/f009`).

## API

| Method and path | Does |
|---|---|
| `GET /cases/:caseId/manifest` | Pack, facts with every side's statements, collections and items, applicable documents with the filings that satisfy them, clocks, flags with their resolutions, requests. `as_of` evaluates on another day |
| `POST /cases/:caseId/facts` | State a fact: `fact`, `value`, optional `collection` + `item_key`, `detail`, `evidence`, `visibility`, `supersedes_id` |
| `POST /cases/:caseId/documents/:caseDocumentId/type` | Say what a filing is: `document_type_id`, `instance_key` (required for per-item types, refused otherwise), `visibility`, `supersedes_id` |
| `POST /cases/:caseId/flag-resolutions` | `flag_key`, `state` (`not_applicable` or `resolved`), `reason` (required), `visibility` |
| `POST /cases/:caseId/requests` | `title`, `sent_on`, `to_side_id` (another side), `visibility` |

Confirm, dispute and withdraw use the existing phase 0 entry routes. Each
write records an audit row (`case.fact.recorded`, `case.document.typed`,
`case.flag.resolved`, `case.request.recorded`) with names and ids only.

## UI

The case page has a "Manifest and flags" section: open flags by severity
(pack verification flags behind a toggle, because every draft-pack entry
raises one), each with who it is for, what clears it, its resolutions and a
form to resolve it; the documents the case should hold and which filing
satisfies each; the facts with each side's value and confirm or dispute; and
forms to state a fact, say what a document is, and record a request.

## Not in phase 3

- Facts are entered by a person. Phase 5 extraction will propose them (and
  document types) from filings, as `proposed` until a side adopts them.
- `infeasible` (an order's terms cannot all be met together) needs reasoning
  over several requirements and is left for phase 4 with barriers.
- Occurrences of recurring requirements are not yet checked one by one.
- Legal holidays are not modeled in business-day clocks (pack note).
- The pack is still a draft: no entry is verified against the official
  Wisconsin texts, because those hosts are blocked from the build
  environment. Every applied entry says so with a low or medium flag.
