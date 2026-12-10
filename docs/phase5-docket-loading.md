# Phase 5: loading a docket in bulk

Status: **built 2026-12-10** on branch `feat/nora-docket-loading`
(migration `20261210_07_nora_case_docket_load.sql`), stacked on
`feat/nora-case-parties` (phases 0 to 4).

## What phase 5 has to prove

A side files its whole docket at once (an upload, or a Dropbox folder through
the phase 1 import) and, without typing each filing by hand, gets back: where
each document in a bundle starts and ends, which of the jurisdiction pack's
document types each one is, and the facts each one states on its face. None
of it counts until a person on that side says so.

## The pipeline (`backend/src/lib/docket/`)

Pure functions over page texts (pdf.js, the searchable copy when there is
one). `analyzeDocket(pack, pageTexts, { model })` runs the three steps and
writes nothing.

1. **Split** (`splitter.ts`, `pageSignals.ts`). Rules over each neighbouring
   page pair, strongest first:
   1. the clerk's e-filing stamp (`Case 2024JC000051 Document 116 Filed ...`):
      any shared docket number means the same filing (a filing that attaches
      an earlier one carries both stamps);
   2. `Page k of n` right after `Page k-1 of n` continues;
   3. `Page 1 of n`, or a Wisconsin circuit court caption near the top, starts
      a document;
   4. a different printed court form in the footer starts one, the same form
      continues;
   5. the page before was `Page n of n` starts one; a blank page continues.

   A pair no rule decides is left open. With a boundary model configured the
   model decides it; without one it continues the document before it.
2. **Classify** (`classifier.ts`). The court form printed in the footer
   (`JC-1611T, 11/23 ...`, never a form number in running text) against the
   pack's form numbers and its new `recognize.forms` hints; otherwise the
   heading against the pack's `recognize.titles`, unless the heading is a
   motion, response, letter or other paper *about* the thing. A court order
   is checked for the court's signature (electronic signature or `DATE
   SIGNED`, or a `BY THE COURT` block on paper the clerk scanned in, and no
   `PROPOSED` watermark). An unsigned order is reported but never proposed as
   the order, because the manifest would then count an order that was not
   entered.
3. **Extract** (`extractors.ts`). Per form, only what the form prints in a
   fixed place: the hearing date line, the signature date, the caption's date
   of birth, the stamp's filing date. Facts that a form's existence states
   (a CHIPS petition means `petitionFiled`) are proposed as such. Checkboxes
   are not read. Per-item types get their item key from the date they name
   (`hearings[2025-01-13]`, `permanencyHearings[2025-11-24]`,
   `placementChanges[2026-02-05]`).

Extractors exist for: CHIPS petition, TPC order, dispositional orders (both
forms), permanency hearing order, notice of hearing, placement change orders,
revision request and order, extension request, TPR petition and order, notice
of appeal, and any IW- (ICWA) form.

## The model step (`boundaryModel.ts`)

Off by default. `DOCKET_SPLIT_MODEL` names a Claude model, through the
provider layer in `src/lib/llm` (so the same keys and settings as the rest of
the app):

| Value | Provider | Credentials |
|---|---|---|
| unset or `off` | none (rules only) | none |
| `claude-...` | Anthropic API | `ANTHROPIC_API_KEY` |
| `bedrock/...anthropic.claude...` | Amazon Bedrock | `AWS_BEARER_TOKEN_BEDROCK`, `BEDROCK_AWS_REGION` or `AWS_REGION` |

Any other model id is refused at start-up. Only the end of one page and the
start of the next (1,500 characters each) are sent, and only for pairs the
rules left open, at most 400 per document. A failed call leaves that pair to
the default. The model is used only by the load job: reading an analysis
never sends a page anywhere. Pat chose Bedrock on 2026-12-10; no Bedrock key
is configured yet, so the model step has not been run or measured.

## What it writes (migration `20261210_07`)

Every statement is still a `nora_case_entries` row, and nothing derived is
stored.

| Finding | Written as | Counted? |
|---|---|---|
| A bundle holds several documents | Each part filed as its own case document: `source = 'split'`, `source_ref = '<bundle id>#pages=3-7'`, same side and visibility as the bundle | It is a filing, like any other |
| What a document is | A private (`visibility = 'side'`) `document_type` entry whose body has `proposed` | No: private entries never count (phase 3) |
| A fact it states | A private `case_fact` entry with `proposed` and evidence (part, page, the words read) | No |

`proposed` holds `by: "docket_load"`, the case document, the job, and the
extractor or classification method with its confidence. A trigger refuses a
`proposed` body on anything but a private fact or document type, so a
proposal can never be shared as it is. `nora_file_case_document` accepts
`split` only from a live bundle the filer's own side filed, keeping its
visibility.

**Adopting** (`nora_adopt_case_proposal`): any member of the proposing side
turns a proposal into the side's shared statement, citing it
(`adopted_from`), and the proposal is withdrawn, in one transaction. From
then on it is an ordinary statement: other sides confirm or dispute it.

A second load of the same document reuses the parts already filed and
proposes nothing the side already says (proposed or stated, same value).

## API

| Method and path | Does |
|---|---|
| `GET /cases/:caseId/documents/:caseDocumentId/analysis` | The split, type and facts the loader would propose for one filed PDF. Computed now, rules only; any side that can see the document |
| `POST /cases/:caseId/docket/load` | Queue one `case.docket_load` job per live PDF the caller's side filed (or those in `case_document_ids`) |
| `GET /cases/:caseId/docket/loads` | The caller's loads with their counts |
| `GET /cases/:caseId/proposals` | The caller's side's open proposals, with document, page and quote |
| `POST /cases/:caseId/proposals/:entryId/adopt` | Adopt one |

Audit rows: `case.docket.load_started`, `case.docket.loaded` (counts and
outcome only, never page text), `case.proposal.adopted`.

## UI

"Docket loading" on the case page (`CaseDocketLoad.tsx`): a button to load
the side's filed PDFs, progress while jobs run, and the open proposals, each
with the document and page it came from, the words read, a confidence and an
Adopt button.

## Measured (2026-12-10)

Splitter, on the hard test set built from the 2024JC000051 docket with
`splitter_testset.py build --group-by-type` (39 test streams, 210 true
boundaries), scored by `splitter_testset.py evaluate` on the output of
`backend/scripts/docket-split-eval.ts`:

| Input | Boundary precision | Boundary recall (95% CI) | F1 | Streams split perfectly |
|---|---|---|---|---|
| As filed (stamps) | 1.00 | 1.00 (1.00 to 1.00) | 1.00 | 100% |
| Stamps stripped, rules only | 0.88 | 0.75 (0.67 to 0.83) | 0.81 | 36% |

Stripped, the rules leave 563 pairs open; misses are mostly short filings
with no caption or page numbering (responses, invoices, letters, exhibits).
That is the case the model step is for. The proposed gate (recall at least
0.97, precision at least 0.90 on stripped input) is **not met** by the rules
alone.

Classifier and extractors, on all 276 real filings, against the clerk's
docket titles (`backend/scripts/docket-classify-eval.ts`; four terse titles
corrected by reading the PDF, listed in the script): 60 filings map to a pack
type; 56 typed correctly, 0 typed wrongly, 4 missed (a garbled scan of the
TPC request, three lab-report exhibits); 4 typed where the title expected
none. Precision 0.93, recall 0.93. No real filing is split into parts. All 8
signed permanency, dispositional, revision and placement orders were told
apart from their proposed copies.

## Not in phase 5

- The model step has not been run: no Bedrock key is available to the build
  environment yet. When it is, run `docket-split-eval.ts --model
  --strip-stamps` against the hard set and record the numbers here.
- `dates` facts (completed permanency reviews and hearings as one list) are
  not proposed: an adopted single date would replace the list.
- Checkboxes (secure or non-secure custody, which parent) are not read.
- Splitting needs `qpdf`, or `pikepdf` (present in the backend image through
  OCRmyPDF). Without either, a multi-document bundle is left whole and
  nothing is proposed for it (`outcome: split_unavailable`).
- A bundle filed by another side is analysed but not split or loaded: a side
  loads only what it filed.
