# Ingestion hygiene: input hashes, possible copies, Dropbox dry run

Phase C of the litigation-repo convergence plan. Three small pieces that pay
off as soon as people bring whole dockets and folders into a case:

1. **Input hashes.** Derived outputs re-run only when an input changed.
2. **Possible copies.** Near-duplicate and attached-copy findings between a
   case's documents.
3. **Dropbox dry run.** What an import would do, before it does anything.

The designs are rewritten in TypeScript from earlier private work (the LitDB
MinHash deduplicator, the pre-processing rules on recomputation, and the
cloud inventory script). No code, fixtures or names were copied; every test
uses made-up text.

Migration: `backend/migrations/20261211_10_nora_case_ingest_hygiene.sql`.

## 1. Input hashes

Every derived row records one hash of everything that decided its content
(`src/lib/ingest/inputHash.ts`): SHA-256 over canonical JSON of the stage, the
stage's version string and its inputs. A job computes the expected hash first
and returns `{ outcome: "unchanged" }` without reading the file when the stored
hash is equal.

| Stage | Row | Inputs in the hash |
| --- | --- | --- |
| Search index (`case.search_index`) | `nora_case_document_search_index.input_hash` | file SHA-256, file type, which rendition is read (original or searchable copy), embedding model, passage size and overlap, signature method, `STAGE_VERSIONS.search_index` |
| Case-number check (`case.document_check`) | `nora_case_document_checks.input_hash` | file SHA-256, rendition read, the case's number, whether the second OCR pass is on, `STAGE_VERSIONS.case_number_check` |
| Enrichment, rules pass (`case.enrich`) | `nora_case_document_enrichment_index.input_hash` | file SHA-256, the search index's input hash (so new passages make it stale), `RULES_VERSION` |
| Enrichment, model pass | same table, `source = 'model'` | as above, with `MODEL_PASS_VERSION` |

Rules:

- **Bump the stage version when its code changes its output.** That is the
  only way a code change reaches documents already processed. Passage size,
  the embedding model and the signature method are already in the hash.
- A row with no hash (made before this migration) or a `failed` row is never
  current. After deploying, one backfill re-indexes every document once, which
  also gives each its page signatures: `npm run backfill:case-search`
  (rows without a hash are queued), then `--enrichment` as before.
- An index that should carry embeddings but has none (the model failed) is
  stored without a hash, so the next run or backfill tries the model again.
- The hash is written after the output, in a second statement. If that write
  fails, the stored hash is the old one and no longer matches, so the work is
  done again rather than skipped. Skipping is only ever on an exact match.

**Dropbox re-imports.** The filing record is append-only, so the Dropbox
content hash of each import is kept beside it in `nora_case_document_sources`
(service role only; a guard ties each row to its own Dropbox filing, case and
side). An import job reads the file's metadata, and when this side already
holds a live document imported from bytes with that Dropbox hash, it returns
`{ outcome: "duplicate", downloaded: false }` without downloading. Older
Dropbox filings get their hash the first time a re-import catches them by
SHA-256. Re-importing the same docket therefore downloads nothing, files
nothing and indexes nothing.

## 2. Possible copies

The search index job also stores a MinHash signature for each page with at
least 36 five-word shingles (about 40 words) in
`nora_case_document_signatures` (`src/lib/ingest/nearDuplicates.ts`: 64
permutations, fixed seeds). It reuses the page texts the index already read,
so there is no second PDF read.

`GET /cases/:caseId/duplicates` computes findings when read, over the live
documents the caller may see. `nora_case_document_signatures_for(case, user)`
joins through `nora_case_documents_for`, so another side's private documents
are never compared or revealed, and a signature made from other bytes than the
filing's is ignored. Findings never go stale because none are stored.

| Finding | Meaning |
| --- | --- |
| `same_bytes` | Identical SHA-256. Within one side this cannot happen (the unique index refuses it); across sides it can, and both sides holding the same file is itself a fact on the record. |
| `near_duplicate` | Estimated Jaccard similarity of the whole text ≥ 0.80: a re-stamped re-filing, a scan of the same paper, a proposed and a signed order with the same body. |
| `contained` | At least 80% of the shorter document's text pages match pages of a longer one (page similarity ≥ 0.85), with the page range in the longer one: a filing re-attached as an exhibit, or a packet holding a document also filed on its own. |

A document's signature is the element-wise minimum of its page signatures,
which is exactly the MinHash of all its pages' shingles. Candidates come from
locality-sensitive hashing (16 bands of 4), so work grows with the number of
pages. A bucket shared by more than 40 pages is treated as boilerplate (a
court cover sheet, a blank form) and not expanded. Measured locally on made-up
text: 3,000 pages (300 documents of 10) compare in about 30 ms, and signing
costs about 0.2 ms a page inside the index job.

Findings are hints. Nothing is merged, hidden or withdrawn. The documents
list says "Possible copy" on a document, and the source panel says which
document and which pages.

Known limits: scanned pages without a text layer or OCR copy have no
signature; two short court forms that differ only in names and dates can
score as near duplicates (the similarity is shown); a copy that was re-typed
rather than copied scores lower.

## 3. Dropbox dry run

`POST /cases/:caseId/imports/dropbox/dry-run` with either `{ "file_ids": [...] }`
(the selection an import would take, up to 500) or
`{ "folder": "" | "/path" | "id:...", "recursive": true }` (up to 5000 files).
It reads only Dropbox's listing and this side's own import record. It
downloads, queues and files nothing, and is not audited because it changes
nothing.

Each file gets a verdict (`src/lib/ingest/dropboxInventory.ts`):

| Verdict | Would import? |
| --- | --- |
| `new` | yes |
| `changed_since_import` (same Dropbox file, different bytes) | yes |
| `previously_imported` (same Dropbox file, imported before hashes were kept) | yes; the import's SHA-256 check decides |
| `already_filed` (same file, same bytes) | no |
| `same_bytes_filed` (another file with bytes this side already imported) | no |
| `repeat_in_selection` | no |
| `unsupported_type` (not a PDF), `too_large` (over 100 MB) | no |

Totals give counts and bytes by verdict and by extension, and the number of
malformed names (control characters, leading or trailing spaces, no
extension, reserved characters, paths over 260 characters).
`import_file_ids` lists what an import would take, capped at one batch, with
`over_batch_limit` when there is more. In the import dialog, "Check this
folder first" (or "Check the N selected first") shows the summary, and
"Select the N to import" selects exactly those.

Only Dropbox imports have a Dropbox hash, so a file this side uploaded by hand
is not recognised by the dry run; the import still catches it by SHA-256.

## Not done here

- Re-running the docket splitter only on changed documents: the docket load
  already re-uses filed parts and proposes nothing twice, but it re-reads and
  re-splits the bundle. It can take the same input hash when the splitter's
  model-assisted mode lands.
- A merge or "keep one" action for copies. That changes the record and needs a
  design decision.
