# Phase 6: reports, exports, scores and sign-offs

Status: **built 2026-12-10** on branch `feat/nora-case-reports`
(migration `20261210_08_nora_case_report_signoffs.sql`), on
`feat/nora-case-parties` with phases 0 to 5.

## What phase 6 has to prove

A printable record of a case that both sides can sign (blueprint section 10):
the same report, computed from the shared record, with the same digest for
every side, and scores whose every count can be traced to the records behind
it.

The jurisdiction-pack editor, also listed for phase 6 in the blueprint, came
in a later change: see `docs/jurisdiction-pack-editor.md`.

## Design rules (unchanged)

1. **Every statement is a `nora_case_entries` row.** The one new kind is
   `report_signoff`.
2. **Derived state is computed, never stored.** Reports, scores and exports
   are recomputed on every read; there is no new table.
3. **Only shared statements count.** A side's private drafts never reach a
   report, a score or an export, so two sides reading the same case as of the
   same date get byte-identical report bodies.

## The report (`cases.report.ts`)

`buildReportBody` reduces the evaluation every other view uses
(`evaluateCaseRecord`) to: case header, pack, sides, orders with a shared
version, shared requirements with their stage states, the manifest's
documents, clocks, flags with their state, a summary of each track, and the
scores. `sealManifest` adds a SHA-256 `digest` over its canonical form and,
when `MANIFEST_SIGNING_KEY` is set, an Ed25519 signature
(docs/tamper-evident-exports.md). The body carries `format:
"nora-case-report-v1"`, so a report digest cannot be mistaken for a project
manifest's. Phase D moved it to `nora-case-report-v2`, adding the timeline
and the supported / not yet proven sections
([`nora-case-timeline-proof.md`](nora-case-timeline-proof.md)).

Who reads the report, and when, is not in the body. Sign-offs are not either:
signing must not change what was signed.

## Sign-offs

A side signs by writing a shared `report_signoff` entry naming `as_of` and
`report_digest` (and an optional statement). The server recomputes the
report for that date and refuses (409) when the digest no longer matches, so a
side can only sign what the record says now. The database
(`nora_case_entries_signoff_guard`) holds the shape: shared only, a 64-hex
digest, a date, never superseded in either direction. A side that changes its
mind withdraws its sign-off (phase 0 route); the withdrawn entry stays on the
record.

Any later shared statement changes the report and its digest. Earlier
sign-offs are then listed as naming an earlier report (`matches: false`); they
are not lost, and `signed_side_ids` lists only sides that signed the report
being shown.

## Scores (`cases.scoring.ts`)

Items are pack data (`scoring` in `pack.json`): id, title, description,
measure, subject (`agency`, `parent` or `record`), weight, and the published
standard the item is pegged to with its verification status. Measures are
code:

| Measure | Counts | Met when | Set aside |
|---|---|---|---|
| `requirements_settled` | Live shared requirements of the subject | completed or verified is settled | a disputed stage |
| `requirements_enabled` | Live shared parent requirements (rates the agency) | communicated and enabled are settled | a disputed stage |
| `visits_not_missed` | Recorded visits | held, or missed for a cause that is not the subject's (agency: agency, provider, placement; parent: parent) | sides disagree |
| `barriers_addressed` | Barriers | help provided or declined | disputed; only asserted (pending) |
| `help_delivered` | Accepted offers | provided | conflict or disputed offer; accepted within the pending window (pending) |
| `replies_on_time` | Messages to the subject asking for a reply | reply by `reply_by`, else within the pending window | disputed; deadline not reached (pending) |
| `documents_present` | Required documents in the manifest | on file | none |

Settled means confirmed, verified or not applicable. An item's score is
met / counted, or none when nothing could be counted; a subject's score is
the weighted mean of its scored items. Every item lists every record it
looked at, with the outcome, so the arithmetic can be checked. Requirement
items also break the count down by basis (phase 2 decision 3).

The Wisconsin pack pegs the agency items to CFSR OSRI items 8, 12B and 15.
Those item numbers are **unverified** (recalled, not read against the current
instrument), and the disclaimer shown with every score says the OSRI rates
agency practice in federal reviews and is not the test a court applies to a
reasonable-efforts finding. Parent and record items are pegged to nothing.

## API

| Method and path | Does |
|---|---|
| `GET /cases/:caseId/scores[?as_of=]` | The pack's scores over the shared record |
| `GET /cases/:caseId/report[?as_of=]` | The sealed report, every live sign-off, the sides that signed this one, and whether the reader may sign |
| `POST /cases/:caseId/report/signoffs` | `{ as_of, report_digest, statement? }`; 409 when the record changed |
| `GET /cases/:caseId/export[?as_of=&format=json\|csv]` | JSON: the sealed report plus every shared entry, response and shared document hash, sealed again. CSV: one sheet of requirements, documents, flags and score items, ending with the digest |

Audit rows: `case.report.signed`, `case.report.exported` (ids and the format
only).

## UI

The case page has a scores section below the tracks, with an as-of date, each
subject's score, each item's counts and reference, and the records behind
it. `/cases/:caseId/report` is the printable report: every section above, the
digest and signature, the sign-off block, and Print, Export JSON and Export
CSV. Print styles drop navigation and controls and list every record behind
each score.

## Decisions taken while building (open to revision)

1. **Disputed records count for nobody.** A dispute is neither met nor unmet;
   it shows as a separate count until a document or a court settles it.
2. **Barriers only asserted are pending,** not unmet: the agency is not marked
   down for a barrier nobody has backed with a document or confirmed.
3. **A sign-off is per date and digest,** so a side signs one exact report.
   Any change to the shared record needs a new sign-off.
4. **The export is shared-only.** A side's own private record is not
   exported here.
5. **Weights** (3/2/2/2/2/1 for the agency, 3/2/1 for the parent) are a first
   guess in the unshipped pack, editable as data.

## Not in phase 6

- The jurisdiction-pack editor (built afterwards: `docs/jurisdiction-pack-editor.md`).
- PDF rendering on the server; the report prints from the browser.
- Redaction before export (Presidio is in the adopt-before-build register).
- Scoring per occurrence of a recurring requirement.
