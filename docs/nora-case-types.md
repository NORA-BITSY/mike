# Case types: from a CHIPS workspace to one for any self-represented case

Status: slice 1 (this design), slice 2 (case type on every case, picker, track
gating) and slice 3 (an unverified eviction pack skeleton) are built on
`feat/nora-case-types`. Everything under "Later slices" is a proposal.
"Decisions for Pat" lists what is still open.

## Why

The workspace was built around one Wisconsin CHIPS matter. The product is now
meant for people handling their own case in any kind of matter: family court,
an eviction, a school dispute, a benefits denial, other civil cases. Most of
the workspace already fits any case. A few parts assume CHIPS. This document
lists those parts, makes the case type a choice made when the case is opened,
and gives a pack layout that adds a new case type with no code change.

## What is CHIPS-specific today

| Area | Where | How it assumes CHIPS | Fate |
| --- | --- | --- | --- |
| Jurisdiction pack | `lib/jurisdictionPacks/packs/us-wi-chips`, `registry.packForJurisdiction` | Packs were chosen by state alone, so every `us-wi*` case got the CHIPS pack. | **Done:** chosen by state and case type. |
| Visitation, permanency, barriers, assistance tracks | `cases.tracks.ts`, `cases.tracking.ts`, `CaseTracks.tsx` (phase 4) | Visits, suspensions, permanency goals and the barrier/assistance pairing are child-welfare concepts. | **Done:** offered to CHIPS cases only. The data model stays. |
| Communications track | same | Generic already: messages, reply-by dates. | Offered to every case type. |
| Side kinds | `nora_case_sides.kind` (`parent`, `agency`, `child`, `court`), `CASE_SIDE_KINDS` | An eviction has a tenant and a landlord; a school case a parent and a district. | Open (decision 2). |
| Roles | `nora_case_members.role` | `staff`, `supervisor` are agency words, but they read well enough elsewhere. | Keep. |
| Pack `Role` type | `types.ts` (`parent`, `agency`, `attorney`, `court`, `any`) | Who a document or clock falls on. The eviction skeleton uses `any`. | Open (decision 2). |
| Order kinds | `ORDER_KINDS` (`temporary_custody`, `dispositional`, `permanency`, ...) | CHIPS order types; `other` covers the rest. | Later: pack-supplied order kinds. |
| Requirement categories | `REQUIREMENT_CATEGORIES` (`condition_for_return`, `testing`, ...) | Mostly CHIPS; `service`, `communication`, `court_action`, `other` are generic. | Later: pack-supplied categories. |
| Stage claims | `cases.board.ts` (`communicated`, `enabled`, `attempted`, `completed`, `verified`) | Generic: they fit any requirement from any order or agreement. | Keep for all. |
| Scoring | pack `scoring` (CFSR OSRI items) | Federal child-welfare review items. Already pack-supplied, so other packs simply leave it out. | Keep as is. |
| Docket classifier and extractors | `lib/docket/*` (`wi.chips_petition`, ...) | Extractors are named for CHIPS documents. Classification reads the pack's `recognize` hints, so other packs bring their own. | Later: extractors keyed by pack. |
| Copy | `NewCaseForm` placeholders ("In re A.B.", "Father"), tracks heading | CHIPS wording. | Partly done (tracks heading follows the case type). Rest in the UI redesign. |

## The model

A case has a **case type**, chosen when it is opened and never changed
(changing it would change which rules the record was read against). The ids:

| id | Shown as | First pack |
| --- | --- | --- |
| `chips` | Child welfare (CHIPS / dependency) | `us-wi-chips` 0.1.0 |
| `family` | Family court | none yet |
| `housing_eviction` | Housing or eviction | `us-wi-eviction` 0.1.0 (draft, unverified) |
| `school_accommodations` | School accommodations | none yet |
| `public_benefits` | Public benefits | none yet |
| `general_civil` | Civil matter (contract, injury, consumer, other) | none (generic workspace only) |

The first candidates follow the sample matters of the earlier NORA Foundation
v2 build (housing, Section 504 school accommodations, benefits).

**Every case type gets the generic workspace:** the shared and private
record, documents (evidence), orders with their clauses and requirements
(orders and compliance), stage claims, flags, the communications track, the
report. **A practice module may add tracks** (see
[nora-practice-modules.md](nora-practice-modules.md)); today only the
child-welfare module does (visitation, permanency, barriers, assistance). A **pack** written for the
case type and the state adds the manifest (which documents the file should
hold), clocks (deadlines) and flag rules. With no pack the case still works;
it shows no manifest and says so.

Generic tracks proposed for later slices, in order of value to a
self-represented person:

1. **Hearings**: date, kind, outcome, who appeared. Every case type has them.
   A pack can name hearing kinds and the clocks they start.
2. **Deadlines**: one list of every due date the case knows (pack clocks,
   requirement due dates, reply-by dates, hearings), with the flag each raises.
   Mostly a view over what exists.
3. **Evidence**: tagging a document, or a part of one, to the requirement,
   fact or statement it supports. Documents exist; the links do not.

## Pack layout for a case type (no code change)

A pack is a directory `packs/<id>/<version>/` with three files, as today
(`docs/jurisdiction-packs.md`). The one new rule: `pack.json` names the case
type it was written for, in `jurisdiction.caseType`, using a case-type id
(the CHIPS pack's `"CHIPS"` is read case-insensitively as `chips`).

```
packs/us-wi-eviction/0.1.0/
  pack.json           stages, facts, documents (with recognize hints),
                      clocks, flag types, optional collections and scoring
  manifest.jdm.json   ZEN decision table: when each document is expected
  flags.jdm.json      ZEN decision table: when a check raises a flag
```

To add a case type's rules for a state, write those files and add three
import lines to `registry.ts`. The pack editor (`/jurisdiction-packs`) can
start a draft from an existing pack. The integrity test checks the result.
What still needs code: a new track, a new check kind, a new derived fact, or a
new case-type id (a constraint in the database).

Verification rules stay as they are. Every authority and requirement carries
a dated verification, and anything not read on the official site is
`partial` or `unverified`. A pack whose entries are unverified is `draft` and
says so on every entry.

## What slice 2 changed

- `nora_cases.case_type` (migration `20261211_04_nora_case_types.sql`),
  `not null default 'chips'`, checked against the six ids. Every existing case
  becomes a CHIPS case, which it is.
- `nora_create_case` takes `p_case_type` (default `chips`). A caller that
  sends nothing gets what it got before. `nora_case_memberships` returns
  `case_type` as its last column.
- `POST /cases` accepts `case_type`; an unknown value is refused.
- `packForJurisdiction(jurisdiction, caseType)` only returns a pack written
  for that case type. A CHIPS case in `us-wi`, `us-wi-dane` or `us-wi-chips`
  still gets `us-wi-chips`.
- Track statements of a CHIPS-only track are refused on other case types.
  `GET /cases/:id/tracks` returns `track_groups`, and the Tracks section shows
  only those.
- The new-case form has a "Kind of case" picker with no default: the form
  will not open a case until one is chosen (Pat's decision 1, 2026-12-11).
  The API still reads a request with no `case_type` as `chips`, so older
  callers keep working. The case list shows the type.

Proof of no behaviour change for existing cases:
`backend/src/__tests__/sql/nora-case-types.upgrade.sql` opens a case the old
way, runs the migration inside the same transaction, and checks that the case
is a CHIPS case and its seat reads exactly as before.

## Slice 3: the eviction skeleton

`us-wi-eviction` 0.1.0 is a **draft** with four documents (notice ending the
tenancy, summons and complaint, proof of service, judgment), one clock (the
return date the summons names, shown, not computed) and only the generic flag
rules. Every entry is `unverified`, cites the statute pages it was drawn from
(Wis. Stat. § 704.17, §§ 799.05 and 799.41, ch. 799) and says it needs
attorney or court-rule verification. It names no form numbers, because none
were checked, and gives no advice. The statute pages were seen only as
search-index excerpts; `docs.legis.wisconsin.gov` and `wicourts.gov` are
blocked in the build environment.

## Decisions for Pat

1. **Default in the picker.** Decided (Pat, 2026-12-11): no default; each
   person chooses. Open follow-up: whether the API should also refuse a
   request without `case_type` once no older caller remains.
2. **Side kinds for other matters.** Recommendation: keep the four stored
   kinds but name them by case type in the UI (for an eviction, "parent"
   shows as "Me" and "agency" as "Other party: landlord or company"). The
   alternative, new stored kinds (`individual`, `opposing_party`,
   `institution`), is cleaner but needs a migration and changes the isolation
   rules.
3. **Which case types to keep.** The six ids above are a starting list.
   Adding one later is one migration. Recommendation: keep all six, so
   "Other civil matter" catches the rest.
4. **Which states first.** Packs are per state. Recommendation: Wisconsin
   first for every type, since that is where the verification work has
   started.
5. **Who verifies packs.** No pack should move past `draft` without a
   licensed attorney or the court's own self-help staff reading it.
   Recommendation: a named reviewer per pack, recorded in the pack.
6. **Next generic track.** Recommendation: hearings, then deadlines, then
   evidence links.
7. **Should the eviction skeleton ship to the alpha?** It is bundled, so a
   Wisconsin eviction case shows its manifest, marked unverified throughout.
   Recommendation: keep it, since every flag it raises says it is unverified.
   The alternative is to hide `draft` packs from cases until reviewed.
