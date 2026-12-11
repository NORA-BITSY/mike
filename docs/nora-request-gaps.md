# Records requests: what was asked for against what came back

Status: **built 2026-12-11** on branch `feat/nora-request-gaps` (migration
`20261211_09_nora_case_request_gaps.sql`), into `feat/nora-case-parties`.
Phase B of the litigation-repo convergence plan. The design follows the
production-gap and requirement-audit ideas of an earlier private prototype,
rewritten here in TypeScript and Postgres. No code, fixtures or names came
over; every test uses made-up people and records.

## What it has to prove

A self-represented person asks the other side for records ("the rent ledger
and the inspection reports"). Later they need to say, plainly and with the
record behind it, what came back and what did not, without the workspace
claiming more than the record shows. Each side sees this only for its own
requests.

## The record

Every statement is still a `nora_case_entries` row: under its author's side,
shared or private, append-only, corrected by supersession, answered with the
phase 0 confirm and dispute. Nothing new is stored about gaps.

| Kind | Says | Body |
|---|---|---|
| `request` (phase 3, extended) | "We asked the housing office for ..." and, now, what should come back | `title`, `sent_on`, `to_side_id`, `detail`, `evidence`, and optional `expected`: up to 100 `{ category, label, basis? }`, each category once |
| `request_receipt` (new) | "On 2026-02-03 this came back for request R" | `request_entry_id`, `received_on`, `completeness` (`said_complete`, `said_partial`, `not_said`), optional `responder_statement`, `items`: up to 200 `{ category, case_document_id?, description? }` (may be empty: "a reply with nothing enclosed") |

A category is a lower-case key (`rent_ledger`). The API derives it from the
label when none is given, so people type labels and never keys.

The database guard (`nora_case_entries_request_gap_guard`, insert only)
checks the shapes on every route, including the generic entry route, and:

- a receipt names a `request` entry on the same case;
- a private request takes only its own side's private receipts, so a receipt
  can never show a request to a side that cannot see it;
- a receipt item's document is on the case and readable by the author's
  side, and a shared receipt cites only shared documents;
- a receipt is corrected only by the same side's receipt for the same
  request.

`nora_add_case_statement` now also writes `request_receipt`. Client roles
still cannot call it.

## The gap report

`GET /cases/:caseId/request-gaps` reads the record through the
reader-scoped functions (the phase 2 loader) and computes, in
`cases.requestGaps.ts` (pure), for each live request **made by the reader's
own side** (shared, and its private drafts):

| Field | Meaning |
|---|---|
| `expected` | What the request lists, as it stands now (a corrected request replaces the earlier one; receipts naming any version still count) |
| `received_categories` | Categories in receipts that no other side disputes |
| `missing` | Expected items whose category is not among them |
| `unlisted` | Received categories the request did not list (information only) |
| `receipts` | Every live receipt the reader can see, with stances; a disputed one is listed and marked, not counted |
| `responder_said` | The latest counted receipt's word on completeness |
| `status` | `no_expected_items`, `nothing_recorded`, `gaps` or `all_expected_seen` |

Every report carries `inference_limit`:

> A missing category means only that nothing recorded as that category has
> come back for this request. It does not show that the record does not
> exist, that it was withheld, or that it had to be produced.

The report ranks nothing and suggests no next step. A unit test fails if a
request row grows an action, rank, score, priority or recommendation field.

## Requirement fields

Phase 2 requirement terms gain five optional fields, validated in
`cases.requirements.ts` and carried in the same terms body (no migration):

| Field | Says |
|---|---|
| `authority_ref` | Where the requirement comes from, when it rests on no order clause |
| `control` | Whose control finishing it depends on: `obligor`, `other_side`, `shared`, `third_party`, `unknown` |
| `implementation_owner` | Who arranges or carries it out |
| `funding` | How it is paid for |
| `completion_proof` | What counts as proof that it was done |

The measurable benchmark is the existing `standard`. Each requirement on the
board now has `detail_gaps` (`cases.requirementDetails.ts`, pure): which of
these the record does not yet say, and whether a side claims it was
completed or verified with no claim citing a document. Withdrawn and removed
requirements have none. Like the gap report, it describes the record and
judges nothing.

## API

| Method and path | Does |
|---|---|
| `POST /cases/:caseId/requests` | As before, plus `expected` (labels, optional categories) and `supersedes_id` to correct the side's own request |
| `GET /cases/:caseId/request-gaps` | The report above, for the caller's side |
| `POST /cases/:caseId/requests/:entryId/receipts` | `visibility`, `received_on`, `completeness`, `responder_statement`, `items`, `supersedes_id` |
| `POST /cases/:caseId/requirements`, `.../terms` | Terms accept the five new fields |

A receipt writes the audit row `case.request.received` (ids and counts only).

## UI

The case page has a "Records requests" section for every case type: the
limit sentence, each of the side's requests with what was listed and whether
it was recorded as received, what came back (with confirm or dispute on
another side's receipts), and forms to record a request with its expected
items, record what came back item by item (with an optional filed copy for
each), and add to what a request asked for. The phase 3 request form gained
the same expected-items field. The requirement details panel shows the five
fields and a "Not yet on the record" list; the add-requirement form takes
them.

## Decisions taken while building (for review)

1. **Own requests only.** The report covers the reader's side's requests.
   The side asked does not get a report on requests made of it; it can still
   record what it sent through the API, and the asking side sees that and
   can dispute it. A view of "requests made of you" can come later.
2. **Any side may record a receipt for a shared request**, and another
   side's dispute stops it counting. The asking side's own record therefore
   wins in a disagreement, which suits a self-represented user tracking what
   they actually got.
3. **Adding expected items supersedes the request.** Phase 3's "waiting on
   an answer" reads responses on the live entry, so an answer given to the
   earlier version no longer clears it. Acceptable for now; if it bites, the
   pending check can follow the supersession chain.
4. **No fixed category vocabulary.** Categories are free keys made from
   labels. A jurisdiction pack or case type could later suggest categories
   for common requests.
5. **Not ported:** the prototype's requirement classifications (contact
   prerequisite, broader return condition, and so on) are CHIPS-specific and
   the phase 2 `basis` already covers where a requirement comes from. Funding
   raises no gap. Action ranking stays out, as planned.
6. **Not yet in the sealed report or exports.** Phase D ("supported" and
   "not yet proven") is the natural place to add request gaps to the report.

## Verification

- `src/__tests__/sql/nora-case-request-gaps.isolation.sql`: shapes, the
  private-request rule, document visibility, corrections, disputes, a closed
  case, a removed member, client roles, cascade on delete.
- `src/__tests__/noraCaseRequestGaps.migration.test.ts`: schema.sql carries
  the migration verbatim and in its ledger; no table, no policy; every
  earlier entry kind kept.
- `cases.requestGaps.test.ts`, `cases.requirementDetails.test.ts` (pure),
  `integration/cases.requestGaps.supabase.test.ts` (through PostgREST),
  `CaseRequestGaps.test.tsx`, and a case in `CaseRequirements.test.tsx`.
