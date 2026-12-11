# Jurisdiction-pack editor

The last phase 6 item from the blueprint. It lets a person change a
jurisdiction pack's documents, clocks, rules, facts, flag types, scoring items
and settings, see what the change breaks, see what it would do to a real case,
and export the result as the next version. Packs themselves are described in
`docs/jurisdiction-packs.md`.

## Design rules

1. **A case only ever runs on a bundled version.** Shipped versions are
   immutable (flags and reports name the version that produced them), so the
   editor never changes what a case is evaluated with. Its output is a version
   directory that goes through a pull request and the pack tests like any other.
2. **Every change is a row; the draft is derived.** A draft is a base version
   plus an append-only list of edits, the way the case record is a list of
   entries. The draft's three files, its problems and its effect on a case are
   computed on every read by replaying the edits; none of them is stored. A
   change of mind is a revert, which is a new edit naming the one it takes back.
   Pack drafts are not case statements, so they live in their own tables, not in
   `nora_case_entries`.
3. **Every edit says why.** A reason is required, so the history reads as a
   change log for whoever reviews the export.
4. **Drafts are private to their author.** Nothing about a draft is visible to
   anyone else, and a preview only runs on a case the author is on, as the
   author's side sees it.

## Data (`20261210_09_nora_pack_drafts.sql`)

| Table | Holds |
|---|---|
| `nora_pack_drafts` | owner, pack id, base version, new version (must differ), note, `discarded_at`. Write-once apart from discarding. |
| `nora_pack_draft_edits` | file (`pack`, `manifest`, `flags`), op (`set`, `remove`, `revert`), RFC 6901 JSON pointer, value, `reverts_id`, reason. Append-only; a revert names an edit of the same draft, once; no edit is added to a discarded draft. |

RLS is on and only the service role has grants; the backend filters by owner.

## Code

- `lib/jurisdictionPacks/drafts.ts`: JSON-pointer set/remove, `replayDraft`
  (base copy, draft version and `draft` status, edits in order, reverted ones
  skipped, an edit that no longer fits reported as rejected rather than
  thrown), `exportFiles` (byte-identical formatting to the repository's files),
  `diffEvaluations` (flags by key, documents and clocks by id and item).
- `lib/jurisdictionPacks/validate.ts`: `validatePack`, the pack-integrity
  checks as a runtime function returning named problems (ids, ZEN compile,
  manifest coverage, flag types and check kinds, clock references, declared
  facts and fields, collections, scoring, verification claims and official
  hosts per state). `packIntegrity.test.ts` now also requires it to return
  nothing for every bundled pack.
- `modules/packs/`: the HTTP surface below. Preview calls the cases facade's
  `evaluateCaseWithDraftPack`, which runs `evaluateCaseRecord` twice, once with
  the bundled pack and once with the draft (same pack id required).
- Frontend: `/jurisdiction-packs` (bundled packs, your drafts, start a draft)
  and `/jurisdiction-packs/drafts/[draftId]` (entries by section, a
  verification form for document requirements and clock authorities, a JSON
  editor for any entry, problems, change history with revert, preview on a
  case, export). Linked from the Cases page.

| Route | Does |
|---|---|
| `GET /jurisdiction-packs` | bundled packs |
| `GET /jurisdiction-packs/:packId/:version` | a bundled version's files |
| `GET/POST /jurisdiction-packs/drafts` | your open drafts; start one (`pack_id`, `base_version`, `version` higher and not bundled, `note`) |
| `GET /jurisdiction-packs/drafts/:id` | edits with state, derived files, problems |
| `POST …/edits` | `file`, `op` (`set`/`remove`), `path`, `value`, `reason`; refused if it does not apply to the draft as it stands, or touches `/id`, `/version`, `/jurisdiction` |
| `POST …/edits/:editId/revert` | take an edit back |
| `POST …/discard` | close the draft |
| `POST …/preview` | `case_id`, `as_of`: what changes for that case; refused while the rule tables have problems |
| `GET …/export` | the version directory's three files and where they go; refused while the draft has any problem |

## Shipping an exported draft

Put the three files in `backend/src/lib/jurisdictionPacks/packs/<id>/<version>/`,
register them in `registry.ts`, and run
`npm test --prefix backend -- src/lib/jurisdictionPacks`. Mark entries
`verified` only after reading them in full on the official site (the editor
and the tests both refuse `verified` without method `official-full-text`).

## Not built

- Sharing a draft with a reviewer, or two people editing one draft.
- A graphical decision-table editor; rule rows are edited as JSON. The
  `.jdm.json` files still open in the GoRules ZEN editor.
- Publishing from the app: a new version ships only through a pull request.
- Official hosts for states other than Wisconsin (`OFFICIAL_HOSTS` in
  `validate.ts`); a second state's pack adds its own.
