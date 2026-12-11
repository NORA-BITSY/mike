# Court record status: what the court did with a document

Status: **built 2026-12-11** on branch `feat/nora-record-status` (backend
only; no screen yet). Migration `20261211_08_nora_case_record_status.sql`.

A filed case document says nothing, on its own, about what the court did
with it. Self-represented litigants get this wrong in predictable ways: a
proposed order read as an order, a declined proposal read as a finding, an
appeal read as a stay. This feature records each court step as a statement a
side makes, and derives the document's status from those statements, so the
workspace can say "entered and in effect", "stayed", or "proposed: not an
order" with the steps it rests on.

The rules come from the court-record status rules of the earlier
litops-foundation repository, rewritten here in TypeScript. They are generic
court-record rules and apply to every case type; nothing reads a
jurisdiction pack.

## The rules

1. **A proposed order is not an order.** Its status is `proposed`, it is
   never operative, and it is flagged `request_only`.
2. **A declined proposal is evidence of the request, not of findings.**
   Status `declined`, never operative, `request_only`.
3. **Filing, signing, entry, service, stay, appeal and mandate are separate
   steps.** None is inferred from another. A signed order whose entry is not
   recorded is `signed` with `operative: "unconfirmed"`, and a problem says
   to confirm the entry date.
4. **An appeal does not stay an order.** `appealed` never changes the
   status; an entered order with an appeal and no stay is still operative,
   and the problem `appeal_without_stay` says so. A `mandate_issued` step is
   recorded under the appeal and changes nothing by itself: what the
   appellate court decided is recorded as its own step (`vacated`, say).
5. **Only an entered order can be stayed, vacated or superseded** (a signed
   one can also be vacated). A step that cannot follow the status at that
   point is kept in the timeline, not counted, and reported as
   `out_of_order`.

The litops vocabulary also had `DRAFT` (not filed) and treated `APPEALED`
and `MANDATE_ISSUED` as statuses. A draft is never on the case record, so it
has no status here; the appeal steps are reported in `appeal` instead of as
a status, which is what rule 4 needs.

## Events and statuses

Events (`RECORD_EVENTS` in `cases.recordStatus.ts`, checked by the database):
`filed`, `proposed`, `declined`, `signed`, `entered`, `served`, `stayed`,
`stay_lifted`, `vacated`, `superseded`, `appealed`, `mandate_issued`.

| From | May be followed by |
|---|---|
| `unrecorded` | filed, proposed, signed, entered |
| `filed` | proposed, declined, signed, entered |
| `proposed` | declined, signed, entered |
| `signed` | entered, vacated |
| `entered` | stayed, vacated, superseded |
| `stayed` | stay_lifted (back to entered), vacated, superseded |
| `declined`, `vacated`, `superseded` | nothing |

`served`, `appealed` and `mandate_issued` never change the status. Steps are
applied in the order they happened (`occurred_on`), not the order they were
recorded. A second record of a step already counted (two sides both
recording the entry) is support, not a new step. A document recorded as
both declined and entered (or signed) gets a `conflict` problem and the
later statement is ignored.

`operative` is `yes` for an entered order on or after its `effective_on`,
`not_yet` before it, `unconfirmed` for a signed order, and `no` otherwise.

## Who said so: `basis`

Each step is an entry, so it has a standing (phase 2, `standingOf`): written
or confirmed by a court side, agreed by every side when no court is seated,
one side's claim, or private to the reader's side. The status reports the
weakest standing among the steps it rests on as `basis`: `court`, `agreed`,
`claimed` or `private`. A step another side disputes is left out of the
status entirely and reported as `disputed`. Withdrawn and superseded steps
stay in the timeline and are not counted.

## Storage

Same pattern as phase 3 document types:

- Entry kind `record_event` in `nora_case_entries`, written under the
  author's side, `shared` or `side`.
- `nora_case_record_events`: one write-once row per event entry: document,
  event, `occurred_on`, optional `effective_on` (entered only), optional
  `related_document_id` (the vacating or replacing order, the stay, the
  notice of appeal, the mandate). No status column.
- `nora_add_case_record_event` is the only write path. The document (and the
  related document) must be visible to the caller and shared if the
  statement is shared; a withdrawn document takes no new events; a
  correction supersedes the same side's statement about the same document.
  A constraint trigger stops the generic entry route from writing a
  `record_event`, and a supersession cannot change kind.
- `nora_case_record_events_for(case, reader)` is the only read path.

Proof: `backend/src/__tests__/sql/nora-case-record-status.isolation.sql`.

## HTTP

| Method and path | Does |
|---|---|
| `GET /cases/:caseId/record-status?as_of=` | Status of every document the caller may see |
| `GET /cases/:caseId/documents/:id/record-status?as_of=` | Status of one document |
| `POST /cases/:caseId/documents/:id/record-events` | `event`, `occurred_on`, `visibility`, optional `effective_on`, `related_document_id`, `note`, `supersedes_id` |

Each status carries `status`, `operative`, `basis`, `since`,
`effective_on`, `request_only`, `appeal`, `served_on`, `related`, the
`timeline` (every visible step with its standing and whether it counted) and
`problems` (static codes with a plain sentence).

## Not done yet, and questions for Pat

- **No screen.** The next step is a status line and timeline on each case
  document, and a "record what happened" form.
- **Docket loading does not propose events yet.** The phase 5 classifier
  already tells signed orders from proposed ones; it could propose
  `proposed` / `entered` events as private proposals for a person to adopt.
- **Should requirements follow document status?** Phase 2 orders have their
  own standing. A later step could tie an order version to its document so
  a vacated or stayed order's requirements stop counting. Left out so this
  change touches no existing derivation.
- **Separate tribunal records.** litops kept trial and appellate filings in
  separate matters. Here the appeal steps point at a document on the same
  case; an appellate case of its own is not modelled.
