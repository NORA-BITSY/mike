# Phase 4: visitation, permanency, barriers, assistance and communications

Status: **built 2026-12-10** on branch `feat/nora-case-tracks`
(migration `20261210_06_nora_case_tracks.sql`), stacked on phase 3
(`feat/nora-case-manifest-flags`).

## What phase 4 has to prove

Open a case and see, from the shared record and without anyone compiling it:

- whether visitation is going ahead, suspended or restricted, since when, on
  whose authority, and which visits were missed and whose doing it was;
- the permanency goal, how it changed, how long the child has been out of
  home, and how far the conditions for return have got;
- each barrier a side has raised, whether it is substantiated, and whether
  help offered against it actually removed it;
- each offer of help and what became of it;
- each message between sides and whether a reply it asked for came.

And raise flags where the record shows a problem, in the same list and with
the same resolutions as every other flag.

## Design rules (unchanged)

1. **Every statement is a `nora_case_entries` row**, under its author's side,
   shared or private, append-only, corrected by supersession, answered with
   phase 0 confirm and dispute.
2. **Derived state is computed, never stored.** Visitation status, suspension
   length, goal history, substantiation, whether a barrier is addressed, what
   awaits a reply: all computed on every read in `cases.tracks.ts` (pure).
3. **Side separation is enforced in the database and proved by an isolation
   script** (`src/__tests__/sql/nora-case-tracks.isolation.sql`).

## The record

Seven entry kinds; no new table. Five are new; `barrier` and `assistance`
existed as free text since phase 0 and are now structured when the body has a
`category` (free-text ones stay valid and are not on the tracks).

| Kind | Says | Key body fields |
|---|---|---|
| `visit` | One visit and what happened | `visit_key` (the date, or `date.N` for a second visit that day), `on`, `status` (held, partly_held, cancelled, no_show), `cause` unless held (parent, agency, provider, placement, child, suspension, court, other), minutes, supervision, `requirement_id` |
| `visitation_change` | Visitation suspended, restricted, expanded or reinstated | `change`, `effective_on`, `ends_on`, `authority` (court_order, agency_decision, agreement, other), `reason` (required to suspend or restrict), `order_id`, `notice_given_on` |
| `permanency_goal` | The goal as set by an order or plan | `goal`, `concurrent_goal`, `set_on`, `source` (court_order, permanency_plan, case_plan, staffing, other), `order_id` |
| `barrier` | Something in the way of a requirement | `category`, `text`, `raised_on`, `status` (open, resolved), `requirement_ids`, `assistance_needed` |
| `assistance` | Help offered | `category`, `text`, `offered_on`, `to_side_id`, `barrier_ids`, `requirement_ids` |
| `assistance_outcome` | What became of an offer | `assistance_id`, `outcome` (accepted, declined, provided, not_provided, unusable), `on`, `reason` |
| `communication` | One message between sides | `channel`, `sent_on`, `to_side_id`, `subject`, `text`, `reply_requested`, `reply_by`, `in_reply_to`, `requirement_ids`, `barrier_ids` |

Every kind may cite case documents as `evidence`.

### What the database enforces

`nora_case_entries_kind_guard` (extended) shape-checks every body above on
every insert path, including the generic `nora_add_case_entry`, and checks
every reference a body makes (`requirement_id(s)`, `order_id`,
`barrier_ids`, `assistance_id`, `in_reply_to`): the referenced record must be
on the same case, of the right kind, live, visible to the writing side, and
shared if the new entry is shared. The refusal is the same whether the record
is missing or merely hidden, so it never tells a side that another side's
draft exists. A correction keeps its subject: the same visit (`visit_key`),
the outcome of the same offer, structured for structured.
`nora_add_case_track_entry` checks the caller's seat and cited documents and
writes through `nora_add_case_entry`.

## How the tracks are derived (`cases.tracks.ts`)

Each statement belongs to a correction chain; its **root** (the first entry)
is the stable id of the thing, so a reference to any entry of the chain
follows it. Only live, shared statements count; the reader's own private
drafts are listed for that side and counted nowhere.

| Track | Rule |
|---|---|
| Visits | Each side's latest statement of a visit. The sides disagree when status or cause differ, or one disputes the other: the visit is "in dispute" and counted in no other bucket. A court side's word is chosen. Totals are kept for all visits and for the pack's visit window (30 days ending on `as_of`). |
| Suspensions | A `suspended` change starts an episode; the next `reinstated` or `expanded` change, or its own `ends_on`, ends it. Length in days runs to the end or to `as_of`. |
| Status | Suspended while a suspension is in effect; else restricted if the last change in effect is a restriction; else active if anything is recorded. |
| Permanency | Goal history by `set_on`. Current goal: the newest; a court side's wins a tie. In conflict when the sides' latest goals differ. "Changed without an order" when the current goal differs from an earlier one and neither names an order nor came from a court order. |
| Time out of home | From the stated `removedOn` and the `placementChanges` items (`out_to_in` ends an episode, `in_to_out` starts one): days out of home in the last 22 months, and the date 15 of the most recent 22 months is reached (42 U.S.C. § 675(5)(E)). Shown for information; no flag. |
| Conditions for return | Live shared phase 2 requirements of category `condition_for_return`, and whether completed or verified is settled. |
| Barriers | Substantiation: disputed if another side disputes it; confirmed if another side confirmed it or a court side raised it; evidenced if it cites a document; else asserted. Addressed when an offer naming it was provided (with no disagreement) or declined. |
| Assistance | Outcomes come in two kinds, response (accepted, declined) and delivery (provided, not provided, unusable). Each side's latest of each kind; sides disagreeing within a kind is a conflict. Accepted also when delivery is provided. |
| Communications | A reply is a message from another side `in_reply_to` it. A date to reply by asks for a reply. |

## Flags

The tracks become checks for the case's jurisdiction pack (new check kind
`track`), so the law stays data and track flags share the manifest's list,
keys and resolutions. Added to `us-wi-chips@0.1.0` (unshipped, edited in
place):

| Rule | When | Flag |
|---|---|---|
| f015 | A suspension in effect names no order | missing, medium (`missing:suspension:<id>:order`) |
| f016 | A suspension in effect has no written notice recorded | missing, low (`...:notice`) |
| f017 | Visits in the window missed for the agency's, a provider's or the placement's reasons | unfinished, medium |
| f018 | Child out of home and no permanency goal on record | missing, medium |
| f019 | Goal changed without a court order | unclear, medium |
| f020 | Open barrier, no help offered, open past the pending window (14 days) | pending, medium, owed by the other side |
| f021 | A requirement not done with an open, substantiated (confirmed or evidenced), unaddressed barrier | **infeasible**, high: the flag type phase 3 left for phase 4, now implemented |
| f022 | Help accepted and not provided past the pending window | pending, medium |
| f023 | A message's reply date passed with no reply | clock, medium |

Also: a message that asked for a reply is a request (phase 3 rule f006,
pending after 14 days); sides disagreeing about a visit, a change, the goal,
a barrier, an offer or a message is a conflict (f014, contradictory, high).
The pack's `suspensions` collection now draws its items from the visitation
track (`fromTrack: "visitation"`), so the existing suspension-review clock
and written-explanation document run off recorded suspensions; whether the
order requires an explanation is still a stated item fact.

## API

| Method and path | Does |
|---|---|
| `GET /cases/:caseId/tracks[?as_of=]` | The five tracks, the flags they raise, and the requirements and orders a statement can point at |
| `POST /cases/:caseId/tracks/:track` | `track` is `visits`, `visitation-changes`, `permanency-goals`, `barriers`, `assistance`, `assistance-outcomes` or `communications`; body as above plus `visibility`, `supersedes_id`, `detail`, `evidence` |

Confirm, dispute and withdraw use the phase 0 entry routes. Each write records
one `case.track.recorded` audit row with the kind and ids only.
`GET /cases/:caseId/manifest` now includes track flags, from the same
evaluation (`evaluateCaseRecord`), so the two views cannot disagree.

## UI

The case page has a "Visits, permanency, barriers, help and messages" section
below the manifest: one segmented control for the five tracks (a dot marks a
track with open flags), each track's open flags, its derived state, every
statement with who said it and who confirmed or disputed it, confirm and
dispute, and a form for each kind of statement. New statements default to
"My side only".

## Decisions taken while building (open to revision)

1. **Visits are their own entries, not stage claims.** Phase 2 decision 5 let
   phase 4 choose. A visit record does not change the requirement board;
   `by_requirement` totals sit beside it. Writing stage claims automatically
   would make the system speak for a side.
2. **Evidence alone substantiates a barrier** for the infeasible flag, until
   another side disputes it. The other side can always turn it into a
   contradictory flag by disputing; silence does not leave the barrier
   unproven if a document backs it.
3. **A declined offer addresses the barrier** it named; an offer marked
   "unusable" does not.
4. **The 15-of-22-month date is informational.** It is federal law, not in
   the Wisconsin pack, and the exceptions turn on facts the record does not
   yet hold, so it raises no flag.
5. **Missed visits count against the agency only for agency, provider or
   placement causes**; child, suspension, court and other causes are counted
   separately.

## Not in phase 4

- Expected visit frequency (how many visits an order calls for) is not
  parsed from requirement terms, so the shortfall flag counts visits missed
  for the agency's reasons rather than visits never scheduled.
- Extraction (phase 5) does not yet propose visits, goals or barriers from
  filings or messages.
- Scoring of reasonable efforts across tracks is phase 6.
