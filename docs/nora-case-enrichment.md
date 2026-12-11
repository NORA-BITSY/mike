# Case enrichment and the per-case JSONL export

Enrichment records findings in a case's documents (people, courts, dates,
case numbers, citations, statutes, document type and, optionally, key
facts), each with the document, page and exact words it rests on. The
export writes a case's shared documents, their passages and those findings
to one sealed JSON Lines file.

Status: **phase 2 of the search and enrichment plan**, built on case search
(docs/nora-case-search.md). Backend and API only; there is no page for it
yet. Not deployed. Marketing copy does not describe it.

## What is verified, and what is not

| Claim | Verified? | How |
|---|---|---|
| A finding's quote is in the document's text on the page it names | **Yes** | The quote must equal the stored passage text at the stated offset. Checked in `lib/enrichment/verify.ts`, again in `nora_replace_case_document_enrichment`, and again by a trigger on `nora_case_enrichment_items` that refuses any other row. |
| The page's text layer matches what the page shows | No | Passages come from the PDF's text layer or its OCR copy. An OCR misreading is quoted faithfully. |
| The value is the right reading of the quote | No | "2099-03-03" read from "March 3, 2099" is a rule's reading; a model's "key fact" is its summary of the quote. The quote is the evidence, the value is not. |
| A finding is complete (nothing was missed) | No | Rules are narrow on purpose (below). |
| The export has not been changed since it was made | **Yes**, if you check the seal | SHA-256 over every line; Ed25519 signature when `MANIFEST_SIGNING_KEY` is set. |
| The export came from this deployment | Only with the deployment's public key | `GET /manifest-signing-key` (as for project and report exports); a key copied from the file proves nothing. |

The source text a quote is checked against is the search passage: the
page's text with runs of white space made single spaces. A quote may not
cross a page.

## How findings are made

| Step | Where |
|---|---|
| After search indexes a document, `case.enrich` is queued | `handleCaseSearchIndex` → `queueCaseEnrichment` |
| Rules read each passage | `lib/enrichment/rules.ts` |
| Optional model pass reads passages, six at a time | `lib/enrichment/model.ts` |
| Quotes are checked; repeats from overlapping passages dropped | `lib/enrichment/verify.ts` |
| One call replaces a document's findings from one pass, counting refusals | `nora_replace_case_document_enrichment` |

Re-indexing a document replaces its passages; its findings go with them
(foreign key cascade) and its enrichment index rows are dropped by a
trigger, so the next run redoes the work. A pass is skipped when it already
ran on the same file bytes with the same rules version (`RULES_VERSION`) or
prompt version (`MODEL_PASS_VERSION`). Backfill for documents indexed before
enrichment existed, or after a rules change:

```bash
node dist/jobs/backfillCaseSearch.js --enrichment --limit=5000
```

### Rules (always on, nothing leaves the server)

| Kind | What the rules read |
|---|---|
| `case_number` | CCAP-style numbers (`2024JC000051`, `2099 JC 412`), normalized to 4+2+6 |
| `date` | "March 3, 2099", "3/2/2099", "03-02-99"; impossible dates dropped; value is ISO |
| `court` | Circuit Court (optionally "for X County"), Court of Appeals (with district), Supreme Court |
| `statute` | Federal and state codes (`42 U.S.C. § 671(a)(15)`, `Minn. Stat. § 260C.301`, `Cal. Welf. & Inst. Code § 300`, `750 ILCS 5/602.7`, …). A bare `§ 48.355` (or `s. 48.363` in Wisconsin and Florida) is read as the case's own state; `detail.assumed` says so. See [nora-citations.md](nora-citations.md). |
| `citation` | Federal, regional and state reporters and public-domain cites in many states (`2006 WI 93`, `2011 IL App (1st) 101234`, `2019-Ohio-1234`, `750 N.W.2d 293 (Minn. Ct. App. 2008)`). `detail` holds the jurisdiction, reporter, pin, year and case name when the text gives them. See [nora-citations.md](nora-citations.md). |
| `person` | Only a name right after a title or role: Judge, Hon., Attorney, Commissioner, Guardian ad Litem/GAL, Caseworker, Dr., Mr., Ms., Mrs. The role goes in `detail.role`. |
| `document_type` | A title phrase starting in the first 140 characters of page 1 (order, proposed order, motion, petition, notice, report, permanency plan, transcript, declaration, letter, invoice) |

Not done, and why: there is no general name recogniser (GLiNER-style NER
was judged too heavy to add beside the embedding model on the 7.6 GB VM,
and names without a title are a privacy-sensitive guess), and Eyecite is a
Python library, so citations are rules in TypeScript (lib/citations). The jurisdiction pack's own
document-type classifier (phase 5) is richer than the title rule here and
stays the source of truth for a document's type in the case record; the
enrichment `document_type` is a quoted hint.

### Model pass (off by default)

`NORA_ENRICHMENT_MODEL=on` adds a second pass on the **NORA Quick** managed
model (PR 14), only when `NORA_MANAGED_MODELS` is on and the server has a
key for one of its chain members. It adds `key_fact` findings and may add
the other kinds. The model must quote; a finding whose quote is not in the
passage it named is refused and counted. Re-spaced quotes are matched (the
stored quote is then the passage's own text); a changed word, letter case
or punctuation mark is not. At most 60 passages per document go to the
model.

**It sends case text, including each side's private documents, to the
model provider** that serves NORA Quick. Pat allowed this on 2026-12-11, on
the condition that it stays off until the server has a key for a provider
that does not train on the data (Amazon Bedrock or similar). Do not set
`NORA_ENRICHMENT_MODEL=on` before that key is in place, and keep the privacy
policy (`/privacy`) in step when it is switched on.

## Who sees what

- **Findings** (`GET /cases/:caseId/enrichment?kind=&document=`): exactly the
  documents search shows the reader: a current member, shared documents and
  their own side's, not withdrawn, split bundles through their parts.
  `nora_case_visible_documents` holds that rule once for enrichment and
  export.
- **Export** (`GET /cases/:caseId/export/collection`): by default **shared
  documents only**, for every reader, so a file handed to the other side
  tells them nothing they could not already see. With
  `?include_private=true`, which the person must choose at export time, the
  file also holds **their own side's** private documents, their passages and
  findings; never another side's. Such a file is named `…-with-private.jsonl`,
  its sealed manifest says `scope: "shared_and_own_side_private"` and
  `private_material.included: true` with the side and the number of private
  documents, and each private document record carries `visibility: "side"`.
  The builder refuses to write a private document without the opt-in, or one
  of another side. Audited as `case.collection.exported` with kind `jsonl` or
  `jsonl_with_own_private`.

`backend/src/__tests__/sql/nora-case-enrichment.isolation.sql` proves both
with identical text and identical findings on every document: other cases,
other sides' private documents, withdrawn filings and removed members never
appear, the default export holds the same shared set for both sides, an
opted-in export adds only the exporter's own side's private documents, and a
direct
insert with a false quote, a moved offset, or another document's passage is
refused. It runs in the schema-drift workflow.

## The export file

`case-<number>-<date>.jsonl`, one canonical JSON object per line (keys
sorted), in this order:

| `record` | Fields |
|---|---|
| `manifest` | `export_schema: "nora-case-export/1"`, `follows: "nora-collection-export/2"`, case id/number/title, `exported_at`, `scope` (`shared_documents_only` or `shared_and_own_side_private`), `private_material`, counts, a note on what is verified |
| `document` | id, title, filed_on, side_id, visibility (`shared` or `side`), content_sha256 |
| `chunk` | id (`chunk:<passage id>`), document_id, ordinal, text, locator (`page 3`), page_start, page_end |
| `entity` | id, label, normalized, type (a finding kind), mentions_count |
| `mention` | id, entity_id, chunk_id, document_id, page, quote, start_char, end_char, method, source, model, confidence (null), detail |
| `claim` | a `key_fact`: claim_text, status `source_asserted`, and the mention's quote fields |
| `attribute` | a `document_type`: name, value, and the quote fields |
| `seal` | export_schema, record_count, records_sha256, digest, signature |

Record shapes follow LocalRAG Studio's `nora-collection-export/2` (MIT,
NORA-BITSY/localrag-studio): `chunk`, `entity`, `mention` and `claim` keep
its field names. No code was copied. Differences: one file, not a zip of
`*.jsonl` files; no original files, embeddings, relations or review
records; a page on every quoted record; and the seal.

**The seal.** `records_sha256` is SHA-256 over the exact bytes of every line
before the seal, each with its newline. `digest` is SHA-256 over the
canonical JSON of `{export_schema, record_count, records_sha256}`, and
`signature`, when the deployment has `MANIFEST_SIGNING_KEY`, is the same
Ed25519 signature the report and project exports use
(`lib/manifestSigning.ts`). `verifyCaseExportJsonl` in
`lib/enrichment/export.ts` checks the hash, digest and signature, and that
every quote is in its chunk at the stated characters.

## Measured on made-up pages (2026-12-11)

`backend/scripts/case-enrichment-eval/` holds six invented pages with a hand
list of 38 findings. `npx tsx scripts/case-enrichment-eval/run.ts` (no
database, no model):

| Kind | Precision | Recall |
|---|---|---|
| case_number, citation, court, date, statute, document_type | 1.00 | 1.00 |
| person | 1.00 | 0.78 (missed two names with no title before them) |
| all | 1.00 | 0.94 |

- Rules on six pages: about 5 ms. Every rule quote passed the check.
- Altered quotes (offset moved by one, a character added, a letter or digit
  changed): 97 of 97 refused. Re-spaced quotes: 28 of 28 located exactly.
- Export of the sample: 74 lines, 17 KB; every one of 73 one-character edits
  was caught by the seal.
- On the ten search-sample documents, which have few entities, the rules
  read 6 document types, all correct, and left 4 untyped.

These pages were written by the same person who wrote the rules, and two
rule gaps found on them were fixed before the numbers above (titles
Mr./Ms./Mrs.; an upper-case "COURT REPORT"). They show the rules behave as
designed, not how they do on real dockets. Before quoting accuracy, label
real (consented) pages. The model pass has no measured numbers: there was no
provider key to run it with.

## Limits and open questions

- Offsets are in characters as Postgres counts them; JavaScript counts
  UTF-16 units. A passage with a character outside the Basic Multilingual
  Plane (an emoji) before a quote makes the database refuse that finding.
  It is counted as refused, never stored wrong.
- An enrichment job that is already running when the document is re-indexed
  can record its pass as done with fewer findings. Indexing the document
  again, or bumping `RULES_VERSION` and running the backfill, redoes it.
- No page shows findings yet; the API is ready for one.
- Decided by Pat (2026-12-11): the model pass may send case text once a
  no-training provider key exists; a side may opt in to its own private
  documents in its own export.
- No page offers the opt-in yet. When one is built, the checkbox should be
  off by default and warn that the file must not go to another side.
