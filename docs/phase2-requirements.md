# Phase 2: orders, requirements and the six stages

Status: **built 2026-12-10** on branch `feat/nora-case-requirements`
(migration `20261210_03_nora_case_requirements.sql`). The product owner asked
for the recommended answer to every open question; the decisions are listed
at the end. Where the build differs from the design below, the section
"As built" says how and why, and wins.

## What phase 2 has to prove

A court order says what each party must do. Phase 2 turns an order into a
list of requirements, and lets every side say, for each requirement, how far
it has got through six stages:

| Stage | Question it answers | Usually asserted by | Usually confirmed or disputed by |
|---|---|---|---|
| `required` | What exactly is required, of whom, by when, measured how? | Court (order clause) | Every side |
| `communicated` | Was the obligated party told, in a form they could act on? | Agency | Parent |
| `enabled` | Were the means provided: referral, provider, payment, transport, release? | Agency | Parent |
| `attempted` | Did the obligated party try? | Parent (or agency, for agency duties) | Agency |
| `completed` | Was it done? | Obligated party or provider | Other sides |
| `verified` | Has the named verifier checked evidence that it was done? | The verifier named in the requirement | Other sides |

The proof, from the blueprint (section 10): the conditions view from the
scoring prototype, now shared between sides and versioned as orders change.

## Principles carried over from phase 0

1. **Every statement of fact is an entry.** Orders, requirement terms and
   stage claims are rows in `nora_case_entries`, written under the author's
   own side, append-only, corrected by supersession, withdrawn but never
   deleted. Phase 2 adds no second way to say something on the record.
2. **Structure lives in typed tables that point at entries.** An order, its
   versions, its clauses and the requirements drawn from them need stable
   identities, foreign keys and indexes that a JSON body cannot give. Those
   tables hold identity and links, and each row names the entry that created
   it. The row's visibility is that entry's visibility.
3. **Confirm and dispute are phase 0 responses.** A stage claim is a shared
   entry; another side confirms, disputes or comments with
   `nora_case_entry_responses`. The guards that stop a side confirming
   itself, or answering a private entry, apply unchanged.
4. **Rules in the database, reads through reader-scoped functions.** New
   tables get RLS with no policies, client roles revoked, triggers for every
   invariant, and a `_for(case, reader)` function as the only read path. The
   service never selects from the new tables directly, and the existing unit
   test that enforces this is extended to cover them.
5. **State is derived, never stored.** A stage's state is computed from the
   live claims and their responses. There is no `status` column that someone
   could set, so nobody can mark a stage complete without a claim the other
   sides can see and answer.
6. **Machine output is a proposal.** Phase 5 extractors will create orders
   and requirements as `proposed`. Nothing proposed counts toward a stage,
   a score or a flag until a person on a side adopts it by writing it as their
   own entry.

## Schema

All tables are in `public`, prefixed `nora_case_`, keyed by `uuid`, and carry
`case_id` so the composite foreign key `(case_id, side_id)` used in phase 0
can tie every row to a side of the same case.

### Changes to phase 0 tables

`nora_case_entries.kind` gains three values:

| Kind | Body (validated in the service, shape-checked in the trigger) |
|---|---|
| `order_version` | Order metadata and its clauses as the author reads them |
| `requirement` | Already exists. Phase 2 gives it a defined body (terms below) when linked to a requirement row; free-text phase 0 entries of this kind stay valid and unlinked |
| `stage_claim` | Requirement, stage, claimed status, dates, evidence anchors |

No other phase 0 column changes. The supersession rules (same side, same
visibility, once) are exactly what an order revision proposed by one side,
or a correction to a stage claim, needs.

### `nora_case_orders`: one court order, across all its versions

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | |
| `case_id` | uuid | FK `nora_cases` |
| `order_kind` | text | `temporary_custody`, `dispositional`, `permanency`, `revision`, `change_of_placement`, `visitation`, `other`. Jurisdiction packs map their form numbers (for example JD-1611T, JD-1786T) onto these |
| `title` | text | 1–200 chars, as the court captions it |
| `entry_id` | uuid | The entry that first recorded the order. Visibility follows it |
| `created_at` | timestamptz | |

An order is identity only. It says nothing about content; its versions do.

### `nora_case_order_versions`: what an order said at one point

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | |
| `case_id`, `order_id` | uuid | Composite FK to the order |
| `version_no` | int | 1, 2, 3 within the order; set by the insert function, unique per order |
| `entry_id` | uuid | Unique. The `order_version` entry carrying the text. Its side is the side that recorded this version |
| `prior_version_id` | uuid null | The version this one revises. Null for version 1 |
| `signed_on` | date null | Date the court signed |
| `effective_on` | date null | Date the terms take effect, if different |
| `document_id` | uuid null | Phase 1 document holding the signed order. Nullable so phase 2 can ship before or after phase 1 |
| `anchor` | jsonb null | Page and span locator into that document, using the CPS Copilot citation-anchor contract; becomes an FK once phase 1 adds an anchors table |
| `created_at` | timestamptz | |

A version's **standing** is derived, not stored:

- `entered`: recorded by a member of a `court` side, or recorded by another
  side and confirmed by a court side.
- `agreed`: no court side has members, every other side with members has
  confirmed it, and none has a live dispute. This is the adoption case from
  the blueprint's risk list: the record has to work when the court never
  logs in.
- `contested`: at least one side has a live dispute.
- `proposed`: anything else, including everything a parser created.

`operative` for an order is its newest version whose standing is `entered`,
or `agreed` if no version is entered. Only the operative version's
requirements are live.

### `nora_case_order_clauses`: the numbered terms of one version

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | |
| `case_id`, `version_id` | uuid | Composite FK |
| `clause_key` | text | The order's own numbering, for example `C-3` or `2.b`; unique per version |
| `position` | int | Display order |
| `text` | text | Verbatim clause text, up to 20 000 chars |
| `prior_clause_id` | uuid null | The clause in the prior version that this one continues |
| `change` | text | `added`, `changed`, `unchanged`, `removed`. Computed by the insert function from `prior_clause_id` and text equality, then frozen |
| `anchor` | jsonb null | As on the version |

Clauses are written once, inside the same transaction as their version, by
the insert function, from the body of the version's entry. They cannot be
updated or deleted while the case exists. This gives the clause-level diff
the blueprint asks for without letting anyone rewrite one side of the diff.

Pairing clauses across versions is the hard part of the diff. The insert
function pairs by `clause_key` first and leaves the rest unpaired; the UI
lets the recording side pair the remainder by hand before submitting, and
phase 5 can propose pairings by text similarity.

### `nora_case_requirements`: one thing someone must do

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | |
| `case_id` | uuid | |
| `clause_id` | uuid null | The clause it comes from. Null for a requirement that rests on a statute, a case plan or an agreement rather than an order clause (open question 3) |
| `entry_id` | uuid | The `requirement` entry holding its current terms. Moves forward when the terms are superseded (see below) |
| `origin_entry_id` | uuid | The first terms entry. Never changes |
| `category` | text | `condition_for_return`, `service`, `visitation`, `testing`, `assessment`, `communication`, `court_action`, `other` |
| `created_at` | timestamptz | |

The **terms** of a requirement live in its entry body, so a change of terms
is an ordinary supersession that every side sees and can dispute:

```json
{
  "requirement_id": "…",
  "obligor_side_id": "… or null",
  "obligor_kind": "parent | agency | child | court",
  "action": "Complete an AODA assessment and follow its recommendations",
  "standard": "Written assessment report received by the agency",
  "verifier_side_kind": "agency",
  "due": { "kind": "date", "on": "2027-02-01" },
  "recurrence": null,
  "clause_quote": "…the parent shall…",
  "notes": "…"
}
```

`due` is either a fixed date, a period relative to an event
(`{ "kind": "relative", "days": 30, "after": "order_signed" }`), or
`{ "kind": "ongoing" }`. Missing `standard`, `due` or `verifier_side_kind`
is allowed, because real orders omit them; phase 3's "unclear" flag is built
on exactly those gaps.

`obligor_side_id` names a side when the order names a person ("the mother").
`obligor_kind` covers an order addressed to "the parents" or "the
department", and is required.

The `entry_id` pointer is the one mutable column in phase 2. A trigger allows
it to change only to an entry that supersedes the current one, so the column
always follows the supersession chain and cannot be pointed anywhere else.
The alternative, resolving the head of the chain on every read, is cleaner
but makes the board query recursive; the design takes the pointer and keeps
`origin_entry_id` as the stable anchor.

**Who may record a requirement.** Any side, as a shared or private entry. A
requirement drawn from an `entered` order clause and recorded by the court
side is `entered`; one recorded by any other side is `proposed` until the
other sides confirm it, with the same standing rules as an order version.
This is what lets a parent record "the order requires X of the agency" when
the agency has not done so.

### `nora_case_stage_claims`: one side's claim about one stage

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | |
| `case_id`, `requirement_id` | uuid | Composite FK |
| `stage` | text | `required`, `communicated`, `enabled`, `attempted`, `completed`, `verified` |
| `entry_id` | uuid | Unique. The `stage_claim` entry. Its side is the claiming side |
| `created_at` | timestamptz | |

Body of the `stage_claim` entry:

```json
{
  "requirement_id": "…",
  "stage": "enabled",
  "claim": "met | not_met | partly_met | not_applicable",
  "as_of": "2027-01-10",
  "detail": "Referral faxed to provider; intake appointment 2027-01-18",
  "evidence": [ { "document_id": "…", "page": 2, "start": 140, "end": 312 } ],
  "occurrence": null
}
```

A side can say a stage was **not** met: "we were never told" is a
`communicated / not_met` claim by the parent, and it can be confirmed or
disputed like any other. `not_applicable` needs `detail`.

`occurrence` is for recurring requirements (weekly visits, random testing):
a date or period key so that each occurrence has its own six stages. Phase 2
stores it; the visitation track in phase 4 decides whether visits are
modelled as occurrences or as their own table (open question 5).

### Deriving stage state

`nora_case_requirement_board_for(case, reader)` returns one row per
requirement and stage (and occurrence), computed from the live claims, that
is, shared, not withdrawn and not superseded, plus the reader's own side's
private drafts, flagged as such:

| State | When |
|---|---|
| `open` | No live claim |
| `claimed` | At least one claim, no responses yet from other sides with members |
| `confirmed` | A `met` claim confirmed by at least one side other than the claimant, and no live dispute |
| `verified` | For the `verified` stage only: claim by a member of a side of the requirement's `verifier_side_kind`, confirmed by the obligor's side or unanswered after the response window (open question 4) |
| `disputed` | Any live dispute against a live claim, or two live claims by different sides that disagree (`met` against `not_met`) |
| `not_met` | Live `not_met` claims, none disputed |
| `not_applicable` | A confirmed `not_applicable` claim |

A dispute is live while the disputed claim is live and the disputing side
has not later confirmed the same claim. A dispute is answered by a new claim
or by evidence, never by editing the dispute.

The board also returns, per requirement, the furthest stage that is
`confirmed` or `verified` with every earlier stage at least `claimed`. It does
**not** force stages to happen in order: an agency that never sent a referral
can still face a parent who completed the service on their own, and the
record has to show both facts. A stage that is `confirmed` while an earlier
one is `open` is reported as a gap, which phase 3 turns into a flag.

## Rules and where they are enforced

| Rule | Enforced by |
|---|---|
| Orders, versions, clauses, requirements and claims are created only through their functions, each in one transaction with its entry | Functions are the only writers; insert triggers check that the named entry exists, is of the right `kind`, belongs to the same case and was written in the same transaction (`xmin` match) |
| A typed row cannot be edited or deleted while its case exists | Update and delete guards, like phase 0 entries. The single exception is `nora_case_requirements.entry_id`, which may move only along the supersession chain |
| A structure row has its entry's visibility | No visibility column; every `_for` function joins the entry and applies `nora_case_entries_for`'s rule |
| A private draft never leaks through a shared row | A shared version or requirement may not reference a private clause or requirement: the insert functions refuse it |
| A claim is made only by a current member, under their own side | Phase 0 entries insert guard |
| A side cannot confirm or dispute its own claim | Phase 0 responses guard |
| Only a court side's entries make a version `entered` | Standing is computed in SQL from `nora_case_sides.kind`, never taken from input |
| A closed case takes no new orders, requirements or claims | The functions call the same check as `nora_add_case_entry` |
| Stage and claim values are from a fixed list | Check constraints, mirrored in TypeScript, with a test that the two lists agree, as phase 0 does for roles |

The phase 0 isolation script is extended to cover: a private requirement or
claim is invisible to other sides in every `_for` function; a parent cannot
make a version `entered`; a claim cannot be confirmed by its own side; a
requirement's `entry_id` cannot be pointed at an unrelated entry; a typed row
cannot be deleted; a superseded claim no longer counts on the board.

## API outline

Mounted under the existing `/cases` router; one new module would be
premature. Every route goes through `requireMembership` first, so a caller
who is not on the case gets 404, as today.

| Method and path | Does |
|---|---|
| `GET /cases/:caseId/orders` | Orders visible to the caller, each with versions, derived standing and operative version |
| `POST /cases/:caseId/orders` | Record a new order with its first version: `order_kind`, `title`, `signed_on`, `effective_on`, `clauses[]`, optional `document_id` and `anchor`, `visibility` |
| `GET /cases/:caseId/orders/:orderId/versions/:versionId` | One version with clauses and the clause diff against its prior version |
| `POST /cases/:caseId/orders/:orderId/versions` | Record a revision: `prior_version_id`, clauses with optional `prior_clause_id` pairing |
| `GET /cases/:caseId/requirements` | Requirements visible to the caller with current terms and standing. Filters: `order_id`, `category`, `obligor_kind`, `live` |
| `POST /cases/:caseId/requirements` | Record a requirement: `clause_id` (optional), terms, `visibility`. Also records the `required` stage claim in the same call |
| `POST /cases/:caseId/requirements/:requirementId/terms` | Supersede the terms with a new entry from the same side. Another side that disagrees disputes the terms entry instead |
| `GET /cases/:caseId/board` | The derived stage grid: one row per requirement, six stage cells with state, live claims and responses |
| `POST /cases/:caseId/requirements/:requirementId/claims` | Add a stage claim: `stage`, `claim`, `as_of`, `detail`, `evidence[]`, `occurrence`, `visibility` |
| `POST /cases/:caseId/entries/:entryId/responses` | Unchanged phase 0 route. Confirm, dispute and comment on versions, requirement terms and claims all use it |
| `POST /cases/:caseId/entries/:entryId/withdraw` | Unchanged phase 0 route |

Corrections to a claim use the existing `supersedes_id` on a new claim. The
service validates every body with `zod` before any query, and the shared
payload types go in `packages/contracts/` so the frontend and any future
extractor use the same shapes.

Services stay in `backend/src/modules/cases/`, split into topic files
(`cases.orders.ts`, `cases.requirements.ts`, `cases.board.ts`) behind the one
facade, as `docs/backend-architecture.md` asks.

## Migration plan

1. **One migration**, `backend/migrations/<date>_01_nora_case_requirements.sql`,
   dated the day it is written, safe to re-run:
   - drop and re-create `nora_case_entries_kind_check` with the three
     values added (`requirement` already exists);
   - create the five tables with RLS on, no policies, client roles revoked,
     service role granted;
   - create guards, insert functions, `_for` functions and the board
     function, with phase 0's settings (default invoker security, `set search_path = public`), and
     `revoke all … from public, anon, authenticated` on each.
2. **Mirror it in `backend/schema.sql`** and add the filename to the ledger
   list; `migrationLedger.test.ts` and a new `noraRequirements.migration.test.ts`
   check both, as phase 0 does.
3. **No data backfill.** Phase 0 is not merged, so no deployment holds case
   data. Free-text `requirement` entries from testing stay valid and simply
   have no row in `nora_case_requirements`.
4. **Order with phase 1.** Phase 2 references documents and anchors through
   nullable columns (`document_id`, `anchor jsonb`). If phase 1 merges first,
   the migration adds the foreign key to its documents table directly; if
   phase 2 merges first, a later migration adds it with `not valid` and then
   `validate constraint`, so existing rows are checked without a long lock.
5. **Tests before merge:** extended isolation script against Postgres 16
   (and against a local Supabase stack, which phase 0 could not do here);
   service unit tests for validation, standing and board derivation;
   route integration tests for 404-not-member and visibility.
6. **Rollback:** the migration only adds objects and widens one check
   constraint. Rolling back before any phase 2 data exists is dropping the new
   objects and restoring the old check; after data exists, rows of the new
   kinds would violate the old check, so rollback means leaving the schema and
   turning the routes off.

## What phase 2 deliberately leaves out

- Flags. Gaps, disputes, missing standards and overdue stages are visible on
  the board, but raising, owning and clearing flags is phase 3.
- Extraction. Orders and clauses are entered or pasted by a person; phase 5
  fills the same tables as `proposed`.
- Notifications when a claim needs an answer.
- Audit-log rows. Phase 0 also does not write `audit_events`; both should be
  added together (open question 7).

## As built (2026-12-10)

The design held. These are the places where building it changed a detail:

1. **The 'required' stage has no claims.** It is the standing of the
   requirement's current terms: entered or agreed reads as confirmed,
   contested as disputed, proposed as claimed. A second "required: met"
   claim would have been a confirmation of a confirmation. Claims exist for
   the other five stages only.
2. **No mutable pointer to the current terms.** A link table,
   `nora_case_requirement_terms`, records every terms entry of a
   requirement; the current terms are the linked entry that nothing
   supersedes. Every phase 2 table is now write-once with no exception.
3. **The generic entry route cannot fake phase 2 rows.** A deferred
   constraint trigger checks at commit that an `order_version` or
   `stage_claim` entry has its structure row, and that an entry superseding
   a requirement's terms is itself linked as terms. A before-insert trigger
   keeps supersession within a kind and refuses to supersede an order
   version at all: a wrong version is withdrawn and recorded again.
4. **Derivation is in TypeScript, in one pure module.** `cases.board.ts`
   computes standing, the operative version, clause continuity, stage state
   and progress from rows the reader-scoped SQL functions return. Nothing is
   stored, as designed; putting the arithmetic in a pure module made it
   testable case by case (`cases.board.test.ts`). Who sees what is still
   decided only in SQL.
5. **Requirement status follows the clause, not the version.** A
   requirement stays in force when its clause is carried unchanged or
   changed into the operative version (`clause_changed` marks the latter),
   becomes `removed_by_order` when the operative version drops the clause,
   and is `pending_order` while its order has no operative version or its
   clause sits on a revision that is not in force.
6. **Every foreign key cascades.** Deleting a case has to remove versions,
   clauses, requirements and the entries they point at in whatever order
   Postgres chooses. The write-once guards refuse every delete while the
   case exists, so a cascade can only start from a deleted case.
7. **Audit rows are written.** Phase 0 hardening added `audit_events` rows
   for case actions; phase 2 adds `case.order.recorded`,
   `case.order.revised`, `case.requirement.recorded`,
   `case.requirement.revised` and `case.stage.claimed`, with identifiers and
   enumerated values only.
8. **Routes.** As outlined, except that requirements are read through
   `GET /cases/:caseId/board` only; there is no separate list route.
9. **UI.** The case page has an "Orders and requirements" section: orders
   with each version's standing and clause diff, a table of requirements by
   stage, a detail panel with the terms and every claim, confirm and dispute
   on another side's statements, and forms to record an order (pasted
   conditions are split into numbered clauses), add a requirement from a
   clause, and claim a stage. New statements default to "My side only".

## Decisions (2026-12-10)

The product owner asked for the recommended answer to each question. All
are built as stated and can be revisited.

1. **An order is in force without a court member only by agreement.** Court
   side wrote or confirmed it: entered. No court side has members and every
   other side has confirmed it with no live dispute: agreed. A filed copy of
   the signed order is shown as evidence but does not by itself make a
   version operative, because what the order *says* is the thing sides may
   dispute.
2. **Stages need not happen in order.** Out-of-order progress is recorded
   and reported as `gaps`; phase 3 turns gaps into flags.
3. **Requirements outside an order are allowed** with basis `case_plan`,
   `statute`, `agreement` or `other`, and count the same on the board.
   Scoring (phase 6) can weigh them separately by basis.
4. **Silence is never consent.** An unanswered claim stays `claimed`;
   phase 3 will raise a "pending response" flag after a set number of days.
5. **Recurring requirements are occurrences** of one requirement (a date or
   period key on each claim), each with its own five claimed stages. Phase 4
   may add visit and test records that roll up into these claims.
6. **Agency duties use the same six stages.** For a duty the order places on
   the agency, `communicated` usually reads "the order itself told them".
7. **Audit log: yes,** for every phase 2 write (see "As built", item 7).
8. **Private drafts are visible to the drafting side only,** as for every
   private entry. An attorney-only area narrower than the client's side
   needs a new visibility value and is left for the privilege review the
   blueprint already calls for before shared use.

## Open questions (resolved)

The questions below are kept as they were asked; the answers are in
"Decisions" above.

Each has a default the design already takes.

1. **Who can make an order "entered" without a court member?** Default: only
   a court side, or every other side agreeing (`agreed`). Alternative: an
   order backed by a confirmed phase 1 document of the signed order counts as
   entered even if a side disputes what it says.
2. **Must stages happen in order?** Default: no; out-of-order progress is
   recorded and shown as a gap. Alternative: block a claim on a later stage
   until the earlier ones are claimed.
3. **Requirements that are not in an order** (case-plan goals, statutory
   duties such as reasonable efforts, agreements at a staffing). Default:
   allowed, with `clause_id` null and a `basis` field in the terms. Should
   they count the same on the board and in scoring?
4. **Silence as consent.** If the other side never answers a claim, does it
   ever become `confirmed`? Default: no; it stays `claimed` and phase 3
   raises a "pending response" flag after N days. If yes, what is N, and does
   it differ for a court?
5. **Recurring requirements.** Weekly visits and random tests as
   occurrences of one requirement, or as separate visit and test records in
   phase 4 that roll up into the stage claims? Default: occurrences in phase 2,
   revisited in phase 4.
6. **Agency duties.** The blueprint's six stages read naturally for a parent's
   condition. Do agency duties (make a referral, arrange visits, give written
   notice of a suspension) use the same six stages, or a shorter set?
   Default: the same six, with `communicated` meaning "the agency was told of
   its duty", usually satisfied by the order itself.
7. **Audit log.** Should phase 2 also write `audit_events` for phase 0 and 2
   actions, or is the append-only record enough until the export work in
   phase 6?
8. **Who sees private drafts of requirements?** Default: the drafting side
   only, as for every private entry. An attorney's privileged work area may
   need to be narrower than the client's whole side (attorney only, not the
   parent), which phase 0 cannot express.
