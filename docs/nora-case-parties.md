# Case parties, party roles and practice areas

Phase U1 of the universal litigation core (see
[`nora-product-scope.md`](nora-product-scope.md)). NORA One serves
self-represented litigants in every practice area, so a case has to say who
is in it in terms that fit any matter: a tenant and a landlord, a borrower
and a lender, a parent and an agency.

Migration: `backend/migrations/20261211_11_nora_case_parties.sql`.

## What changed

| Piece | Where | What it does |
| --- | --- | --- |
| More case types | `cases.caseTypes.ts` `CASE_TYPES`, `nora_cases_case_type_check` | Adds `consumer`, `criminal_defense`, `probate`, `employment`, `civil_rights`, `small_claims`, `administrative`, `appeal`, `post_judgment` beside the first six. Every practice area has at least one case type. |
| Practice area | `PRACTICE_AREAS`, `practiceAreaOf(caseType)` | Derived from the case type in code, never stored, so the two cannot disagree. It orders the suggested party roles and will select practice-area modules later. |
| Side role | `nora_case_sides.party_role` | What a side is in the proceeding: plaintiff, defendant, petitioner, respondent, appellant, appellee, creditor, debtor, tenant, landlord, employee, employer, guardian ad litem, agency, court, other. Null until set. |
| Parties | `nora_case_parties` | A named person, organization or government body on a side, **with or without an account**. Removed rows stay, with who removed them. |
| API | `cases.parties.ts`, routes in `cases.routes.ts` | `GET /cases/:id/parties`, `POST /cases/:id/parties`, `DELETE /cases/:id/parties/:partyId`, `PUT /cases/:id/sides/:sideId/role`; `POST /cases` accepts `party_role`; `GET /cases/:id` returns each side's `party_role`. |
| UI | `CaseParties.tsx`, new-case form | A Parties section on the case page (list per side, add, remove, set an empty side's role) and "Your part in the case" when opening a case. |

## Rules

- **Who reads parties:** every active member of the case. Party names are
  part of the shared record, like a caption.
- **Who names parties and sets a side's role:** the side's own active
  members, or any active member of the case while the side has no members
  (an opponent who is not on NORA). Once someone joins that side, it speaks
  for itself. The rule is `nora_case_side_writable` in the database; the UI
  only avoids offering what will be refused.
- **Who removes a party:** the person who named it, or anyone who may write
  to its side.
- Nothing is open to browser roles: the table has RLS on, no policies, and
  every function is revoked from `public`, `anon` and `authenticated`.

## Existing cases

Nothing they show changes. Stored side kinds (`parent`, `agency`, `child`,
`court`) keep their ids and their place in the isolation rules. Existing
sides get the role their kind meant in the CHIPS cases they were made for:
`parent` → respondent, `agency` → petitioner, `child` → guardian ad litem,
`court` → court. Existing cases have no party rows until someone adds one.
`nora_create_case` is unchanged; the app sets the creator's side role with
`nora_set_case_side_role` right after creating the case.

## Proofs

- `src/__tests__/sql/nora-case-parties.upgrade.sql`: a case made before the
  migration keeps its seat and gets the respondent role; older callers still
  create cases; unknown case types and roles are refused.
- `src/__tests__/sql/nora-case-parties.isolation.sql` (in the schema-drift
  workflow): naming, removing and role-setting rules for own side, empty
  side, other side, removed member and outsider; no access for browser roles.
- `src/__tests__/noraCaseParties.migration.test.ts`: migration carried by
  `schema.sql`, id lists match the backend, nothing opened to clients.
- `src/__tests__/integration/cases.parties.supabase.test.ts`: the service
  through PostgREST on a real stack.

## Next in U1

Pack-supplied vocabulary (order kinds, requirement categories, party-role
labels per practice area), then moving the CHIPS tracks into a practice
module. Both are code changes on top of this one.
