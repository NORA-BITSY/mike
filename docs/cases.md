# Cases: a record shared by opposing sides

A case is any legal matter worked on by people who are opposed to each
other: a tenant and a landlord, a borrower and a lender, a parent and a
child-welfare agency, with advocates and a court around them. NORA One serves
self-represented litigants in every practice area (see
[`nora-product-scope.md`](nora-product-scope.md)); the case model below is
the universal core, and nothing in it is specific to one kind of case. The
people in a case need one record they can all see, and each needs somewhere
the others cannot see. This page
is the reference for how the `cases` module holds that line.

Status: **phase 0**. Membership, invitations and the two-sided record exist
in the backend, every change is in the audit log, and the web app has a basic
`/cases` page to open a case, answer invitations, see its sides and invite
people. Entries have no screen yet. Documents, the required-document
manifest, flags and scoring come in later phases and attach to the same
model.

Phase 2 (court orders, the requirements drawn from them, and the six stages
each side claims, confirms or disputes) builds on the record described here
without changing its rules: see [`phase2-requirements.md`](phase2-requirements.md).

## Why not a project

A project assumes one trusted group. Its roles (`owner`, `editor`, `viewer`)
say how much a person may do, and everyone who can open a project can read
all of it. A case needs to say *whose* something is, and to keep some of it
from people who can otherwise open the case. So a case has its own
membership model and does not reuse `lib/access.ts` or `lib/permissions.ts`.

## The model

| Thing | Table | What it is |
|---|---|---|
| Case | `nora_cases` | Title, jurisdiction pack id (`us-wi`), case number, `active` or `closed` |
| Side | `nora_case_sides` | A group that speaks with one voice: "Tenant", "Landlord", "Plaintiff", "Father", "Department", "Guardian ad litem", "Court". Kind is `parent`, `agency`, `child` or `court`: stored ids from the first (child-welfare) build, shown in the app as individual party, agency/company/organization, child or protected person, and court |
| Member | `nora_case_members` | One person on one side, with a role and an `is_admin` flag |
| Invitation | `nora_case_invitations` | A pending offer of a seat, addressed by email. Grants nothing until accepted |
| Entry | `nora_case_entries` | One statement by one side. `shared` (every side reads it) or `side` (only the authoring side) |
| Response | `nora_case_entry_responses` | Another side's `confirm`, `dispute` or `comment` on a shared entry |

Two parents are two sides. They may be opposed to each other as well as to
the agency, so "parent" is a kind of side, not a side.

Roles and the kinds of side they fit:

| Side kind | Roles |
|---|---|
| `parent`, `child` | `party`, `counsel`, `advocate` |
| `agency` | `staff`, `supervisor`, `counsel` |
| `court` | `judicial_officer`, `clerk` |

## The rules, and where each is enforced

Every table has row-level security enabled with no policies, and `anon` and
`authenticated` hold no privileges, like the rest of the schema. The backend
reaches them with the service role. Because the service role can do anything,
the rules below are held **in the database**, so one missed filter in a
service function is not enough to cross a side.

| Rule | Enforced by |
|---|---|
| A person is on at most one side of a case, for the life of the case | `unique (case_id, user_id)`; removal sets `removed_at` and keeps the row; the identity trigger refuses deletes and any change of case, side or person |
| A role must fit its side's kind | `nora_case_guard_role` trigger on members and invitations |
| A side with members is added to only by its own admins | `nora_invite_to_case` |
| Joining needs consent and a confirmed email address | `nora_accept_case_invitation`; `requireAuth` leaves `userEmail` empty until the address is confirmed |
| An entry is written under the author's own side | `nora_case_entries_guard` (insert): the author must be a current member of the entry's side. `nora_add_case_entry` takes no side at all |
| The record is append-only | `nora_case_entries_guard` (update, delete): only a one-time withdrawal changes a row; a correction is a new entry with `supersedes_id` |
| An entry is superseded only by its own side, once, at the same visibility | Insert guard plus a unique index on `supersedes_id` |
| A side cannot confirm or dispute its own entry | `nora_case_entry_responses_guard` |
| Nothing is said in response to a private entry | Same guard; to another side it is "no such entry" |
| A reader gets shared entries plus their own side's private ones | `nora_case_entries_for(case, reader)`, the only read path for entries |
| A removed member reads nothing | The `_for` functions join on current membership |
| A closed case takes no new entries | `nora_add_case_entry` |

The service (`backend/src/modules/cases/cases.service.ts`) adds three things:
payload validation before any query; one gate, `requireMembership`, that
turns "not on this case" into 404 before anything else is read; and the
mapping of database refusals to HTTP-shaped results without forwarding the
database's message. It never queries `nora_case_entries` or
`nora_case_entry_responses` directly, and a unit test fails if it starts to.

## HTTP surface

All routes need a signed-in user.

| Method and path | Does |
|---|---|
| `GET /cases` | Cases the caller is on, with their side and role |
| `POST /cases` | Open a case: `title`, `jurisdiction`, `case_number`, `side_kind`, `side_label`, `role`. The creator is admin of that side |
| `GET /cases/invitations` | Open invitations addressed to the caller |
| `POST /cases/invitations/:id/accept`, `/decline` | Answer one |
| `GET /cases/:caseId` | Sides, current members, and pending invitations to the caller's side or sent by the caller |
| `POST /cases/:caseId/invitations` | Invite `email` as `role` to the caller's side (default), to an empty side (`side_id`), or to a new one (`new_side: { kind, label }`) |
| `DELETE /cases/:caseId/invitations/:id` | Cancel a pending invitation |
| `DELETE /cases/:caseId/members/:memberId` | Remove a member of the caller's side, or leave |
| `GET /cases/:caseId/entries` | The record as the caller's side may see it, each entry with its responses |
| `POST /cases/:caseId/entries` | Add an entry: `visibility`, `kind`, `text`, optional `occurred_on`, optional `supersedes_id` |
| `POST /cases/:caseId/entries/:entryId/withdraw` | Withdraw one of the caller's side's entries. It stays, marked |
| `POST /cases/:caseId/entries/:entryId/responses` | `response` (`confirm`, `dispute`, `comment`) and `text` |
| `GET /cases/:caseId/documents` | The case's documents as the caller's side may see them, with file facts (pages, pages without text, hash, source) |
| `POST /cases/:caseId/documents` | File one of the caller's uploaded documents: `document_id`, `visibility`, optional `title`, optional `filed_on` |
| `GET /cases/:caseId/documents/:id/file` | Stream the file as filed; `?rendition=searchable` serves the OCR copy when there is one |
| `GET /cases/:caseId/record-status`, `POST /cases/:caseId/documents/:id/record-events` | What the court did with each document: proposed, declined, entered, stayed, vacated, appealed ([`nora-record-status.md`](nora-record-status.md)) |
| `GET /cases/:caseId/search?q=` | Page-cited search over the documents the caller may see ([`nora-case-search.md`](nora-case-search.md)) |
| `GET /cases/:caseId/duplicates` | Possible copies among the documents the caller may see ([`nora-ingest-hygiene.md`](nora-ingest-hygiene.md)) |
| `POST /cases/:caseId/imports/dropbox/dry-run` | What a Dropbox import would do, without doing it ([`nora-ingest-hygiene.md`](nora-ingest-hygiene.md)) |
| `POST /cases/:caseId/documents/:id/withdraw` | Withdraw one of the caller's side's filings. It stays, marked |
| `POST /cases/:caseId/documents/dropbox-import` | Queue Dropbox files by id (`file_ids`, `visibility`, optional `filed_on`); one job per file |
| `GET /cases/:caseId/imports` | The caller's own imports into the case, with a static code for each failure |

The Dropbox connection itself is per user, under
`/user/integrations/dropbox` (status, `oauth/start`, the callback relay,
`folder?path=&cursor=` to browse, `DELETE` to disconnect).

## Documents (phase 1)

`backend/migrations/20261210_01_nora_case_documents.sql`. A case document is
filed by one side and is `shared` (every side) or `side` (the filing side
only), the same rule as an entry, and is read only through
`nora_case_documents_for(case, reader)`.

The file is an ordinary `documents` row, so upload validation, the PDF
rendition, OCR and the text index all apply. Filing hands it to the case:
`nora_file_case_document` takes a ready document the caller uploaded (not
in a project or workflow), clears its owner, organization and folders, and
sets `library_kind = 'case_file'`. No generic document route grants access
to such a row, so the case is the only way to it, and it no longer appears
in anyone's library. Triggers then hold the line for every writer:

- a filing is written by a current member of its side, for a case-owned
  document, and is append-only except a one-time withdrawal;
- a case-owned document cannot be given back to a person, a project or a
  library, and once filed cannot change version or be deleted while the case
  exists;
- the filed version's bytes (`storage_path`, `content_sha256`, type) cannot
  change and the version cannot be deleted. A searchable rendition may still
  be added, because it is derived from the bytes and does not replace them;
- a side files the same bytes once (unique on case, side and SHA-256 among
  live filings). Two sides may file the same bytes.

**OCR.** When a PDF has pages without a text layer, the upload worker runs
OCRmyPDF (`backend/src/lib/ocr.ts`, `--skip-text`, so only those pages are
recognised) and stores the result as the version's PDF rendition. The
uploaded bytes stay the file of record and keep their hash; the text index
reads the searchable copy. Without `ocrmypdf` installed, or with
`PDF_OCR=off`, uploads behave as before and the page count flags what still
needs OCR. The backend image installs `ocrmypdf` and `tesseract-ocr-eng`.
`PDF_OCR_LANGUAGES` and `PDF_OCR_TIMEOUT_MS` tune it.

**Case-number check.** OCRmyPDF was chosen over PaddleOCR and Docling in a
bake-off on 30 documents of the private CHIPS test docket: it matched PaddleOCR on
plain text at a quarter of the CPU time, but missed the case number on 5 of
22 scans (typically reading `2099JC000451` as `20993C000451`) where
PaddleOCR missed 1. So every filing queues a `case.document_check` job
(`backend/src/modules/cases/cases.checks.ts`). It reads the searchable
copy's text and records, in `nora_case_document_checks`, whether the case's
own number appears as printed (`matched`), only with look-alike characters
in place (`corrected`, with what was read; `backend/src/lib/caseNumber.ts`
lists the look-alikes), or not at all (`not_found`). The text and the file
are not changed. A case without a number is not checked. The list shows a
flag for `corrected` and `not_found`; the source details say what was read.
Readers see a check only beside a document `nora_case_document_checks_for`
already shows them.

When the text layer does not show the number as printed and
`PDF_OCR_SECOND_PASS=paddleocr`, the job reads the first pages
(`PDF_OCR_SECOND_PASS_PAGES`, default 2) again with PaddleOCR through
`backend/scripts/ocr_second_pass.py` and keeps that reading when it does
better (`engine = 'paddleocr'`). PaddleOCR is not in the backend image: the
operator installs `paddleocr` 3.x and `pypdfium2` into a Python and sets
`PDF_OCR_SECOND_PASS_PYTHON`. It takes about 20 seconds a page on CPU, which
is why it reads only the first pages and only after a failed check. Docling
is not used for OCR; it is a candidate for layout and tables in the
splitter and extraction work.

**Dropbox.** `backend/src/lib/integrations/dropbox.ts` is a read-only,
per-user connection (OAuth code flow with PKCE and an offline refresh token,
tokens encrypted in `user_dropbox_connections`). The operator sets
`DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET` and registers the redirect URI
that `GET /user/integrations/dropbox` reports; the worker needs
`api.dropboxapi.com` and `content.dropboxapi.com`. An import names files by
Dropbox id only. Each file is one `case.dropbox_import` job that re-checks
membership, downloads the PDF, verifies it against Dropbox's content hash,
skips bytes the side already filed, OCRs it like an upload, and files it
with `source = 'dropbox'` and the file id as `source_ref`. Phase 1 imports
PDFs only.

## Audit

Every successful change writes one row to `audit_events` in the acting
user's own history (`backend/src/modules/cases/cases.audit.ts`), with
`surface = 'case'`:

| Action | When |
|---|---|
| `case.created` | A case is opened |
| `case.invite.created`, `.accepted`, `.declined`, `.cancelled` | An invitation changes |
| `case.member.removed`, `case.member.left` | Someone is taken off a side, or leaves |
| `case.entry.added`, `.withdrawn`, `.responded` | The record changes |
| `case.document.filed`, `.withdrawn`, `.import_started` | A document is filed (upload or Dropbox), withdrawn, or an import is queued |

A row's `title` is the case title (none for a decline: the decliner is not
on the case) and its `detail` holds only ids and enumerated values: case,
side, member, invitation, entry, response, role, side kind, visibility,
entry kind, response kind. It never holds the text of an entry or response,
or an invitee's address. Rows carry no `org_id` or `project_id`, so they
appear in the person's My activity and never in an organization's audit
log. A refused action writes nothing, and a failed audit write never fails
the action.

## Web app

`/cases` (`frontend/src/app/components/cases/CasesOverview.tsx`) lists the
caller's cases and open invitations and opens a new case.
`/cases/:caseId` (`CaseWorkspace.tsx`) shows the sides, who is on each by
role, the caller's side's pending invitations, and, for a side admin, a form
to invite to their own side, an empty side or a new one, and the case's
documents (`CaseDocuments.tsx`): a list with a source inspector (file, pages,
pages without text, who filed it, who can see it, source, SHA-256), upload,
and a Dropbox picker. New documents default to the caller's side only. No email is sent:
an invitee finds the invitation under Cases once signed in with that
confirmed address.

## Testing

- `backend/src/__tests__/sql/nora-cases.isolation.sql` is the behavioural
  proof. It plays a father and his lawyer, a caseworker, a mother and an
  outsider through 45 expectations against a real Postgres, inside a
  transaction that is rolled back:

  ```bash
  psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-cases.isolation.sql
  ```

  It prints `nora-cases.isolation: ok` when every expectation holds. It runs
  in `.github/workflows/schema-drift.yml` after the fresh-install check.
- `backend/src/__tests__/integration/cases.supabase.test.ts` drives the
  service through PostgREST with a parent and a caseworker on a real stack
  (`npm run test:stack --prefix backend`): each sees the record their side
  may see, and every change leaves an audit row without entry text.
- `backend/src/__tests__/noraCases.migration.test.ts` checks, without a
  database, that `schema.sql` carries the migration verbatim and that every
  table and function is closed to client roles.
- `backend/src/modules/cases/__tests__/cases.service.test.ts` covers the
  service: validation, the gate, error mapping, the audit rows, and that the
  role table in TypeScript matches the SQL rule.
- `backend/src/__tests__/sql/nora-case-documents.isolation.sql` is the
  same kind of proof for documents (filing, reading by side, fixed bytes,
  withdrawal, duplicates, removed members, client roles), run the same way
  and in the same workflow. `noraCaseDocuments.migration.test.ts`,
  `cases.documents.test.ts`, `cases.checks.test.ts`, `lib/ocr.test.ts`,
  `lib/ocrSecondPass.test.ts`, `lib/caseNumber.test.ts` and
  `lib/integrations/__tests__/dropbox.test.ts` cover the rest without a
  database. The documents proof also covers who reads which case-number
  check.
- `frontend/src/app/components/cases/*.test.tsx` cover the two pages, and
  `caseLabels.test.ts` keeps the form's role table equal to the backend's.

## Known limits

1. **A side's identity is asserted, not verified.** Whoever is invited first
   onto a new "Department" side becomes its admin. Nothing proves that the
   address belongs to the agency. The record shows who created each side.
   Verification (agency domain, court confirmation) is a later decision.
2. **Member lists carry user ids, not names or addresses.** Showing who is on
   another side needs a decision about how much of a profile opposing parties
   see.
3. **Documents are PDFs and filed whole.** Uploads accept what the upload
   pipeline accepts; Dropbox imports take PDFs only. Splitting a combined
   scan into its documents, and linking entries to documents, come later.
   A deleted case leaves its document rows and files behind (there is no
   delete route yet), and a refused import may leave its stored bytes for
   the orphan sweep.
4. **Deleting a case deletes its record.** There is no route for it; the
   cascade exists for account and data-retention workflows that are not
   designed yet. A legal record probably wants an export-then-seal step first.
5. **Invitations send no email.** The invitee must sign in and open Cases.
6. **One admin rule only.** A side with other members must keep an admin; a
   sole member may leave and strand the side's private entries.
