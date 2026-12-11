# Case search: page-cited, keyword and meaning

Search finds passages in the documents on one case and says which page each
came from. Choosing a result opens the document as filed at that page.

Status: **phase 1 of the search and enrichment plan**. Enrichment (quote
verification, JSONL export) is phase 2: docs/nora-case-enrichment.md. Marketing copy does not
describe this feature yet.

## What a reader can find

Exactly what `nora_case_documents_for` already shows them, and nothing else:

- they must be a current member of the case (`removed_at is null`);
- the document is `shared`, or was filed by their own side;
- the document is not withdrawn;
- a bundle that a docket load split into parts is left out in favour of its
  parts, so the same page is not found twice.

The service checks the seat first (`requireMembership`), and the database
function `nora_search_case_passages` applies the rule again inside the
query, before ranking. Passages from another case, or from another side's
private documents, are never candidates, by keywords or by meaning.
`backend/src/__tests__/sql/nora-case-search.isolation.sql` proves this with
identical text and identical embeddings across sides and cases, and runs in
the schema-drift workflow.

## Indexing

| Step | Where |
|---|---|
| Every filing (upload, Dropbox import, each part a docket load files) queues `case.search_index` | `queueCaseSearchIndex` in `cases.documents.ts` |
| The job reads the PDF's pages from the searchable (OCR) copy when there is one | `handleCaseSearchIndex` in `cases.search.ts` |
| Pages become passages of about 220 words (40 overlap); a passage never crosses a page | `lib/search/passages.ts` |
| With the model on, each passage gets a 384-number embedding | `lib/search/embeddings.ts` |
| One transaction replaces the document's passages and its index row | `nora_replace_case_document_passages` |

Indexing never changes the record. A failure to queue is logged and the
filing stands. If the model fails, the document is indexed for keywords
alone. An unreadable PDF or a missing file is recorded as `failed`; a PDF
without a text layer is `no_text`. The job skips a document already
indexed from the same bytes with the same model.

Backfill for documents filed before search existed, or whose index failed:

```bash
npm run backfill:case-search --prefix backend            # up to 2000
node dist/jobs/backfillCaseSearch.js --all --limit=5000   # requeue all; current ones are skipped
```

Switching the model on later and running the backfill with `--all` adds
embeddings to documents indexed for keywords only.

## Ranking

- **Words:** Postgres full text search (`english` configuration) on a stored
  `tsvector`, ranked with `ts_rank_cd`. With the model on, a passage must
  contain every word (web-search syntax, so `"phrases"` and `-exclusions`
  work). With the model off, passages with any of the words also count,
  ranked below those with all of them, so a question in plain words still
  finds something.
- **Meaning:** cosine distance between the query's embedding and each
  passage's, only among passages embedded by the same model.
- **Together:** reciprocal rank fusion of the two top-100 lists (k = 60).

Per-case passage counts are small (thousands), so the vector comparison is
an exact scan narrowed by the case index, not an approximate HNSW index. Add
one only if a single case grows past roughly 100,000 passages.

## The model

`Xenova/bge-small-en-v1.5` (MIT; ONNX, 8-bit quantized, 34 MB), run inside
the backend and worker with `@huggingface/transformers` (Apache-2.0) on ONNX
Runtime's CPU provider. No case text leaves the server. Queries get bge's
retrieval instruction prefix.

| Variable | Default | Meaning |
|---|---|---|
| `NORA_SEARCH_EMBEDDINGS` | `off` | `local` loads the model; anything else is keywords only |
| `NORA_EMBEDDING_MODEL` | `Xenova/bge-small-en-v1.5` | Model id; must give 384 dimensions |
| `NORA_EMBEDDING_MODEL_DIR` | `/app/models` | Where the weights are read from |
| `NORA_EMBEDDING_ALLOW_DOWNLOAD` | `off` | `on` lets the model fetch weights from Hugging Face at first use |

Put the weights in place once with
`node backend/scripts/fetch-embedding-model.mjs <dir>`, or build the image
with `NORA_EMBEDDING_MODEL_FETCH=on` to bake them in. If the model cannot
load, search answers by keywords and tries the model again after five
minutes. The API reports `mode: "keyword"` or `"hybrid"` so the page can say
which.

The Docker image keeps only its own platform's CPU build of ONNX Runtime;
the package otherwise ships every OS and the CUDA/TensorRT providers.

### Measured cost (2026-12-11, 4-core cloud container, Node 22)

| | Resident memory |
|---|---|
| Process without the model | ~70 MB |
| After loading the model | ~290 MB (+220 MB) |
| Peak while embedding 400 passages of 220 words, 8 per batch | ~410 MB (+340 MB) |

Speed: about 16 ms per 220-word passage (a 100-page docket in a few
seconds) and 4–6 ms per query. The model loads in under a second. Both the
API (for queries) and the worker (for indexing) load it, so plan for about
0.6–0.7 GB extra across the two when it is on.

## Search quality on a made-up sample

`backend/scripts/case-search-eval/` holds ten invented case documents and
22 queries with the page that answers each: 10 that use the document's own
words, 12 that ask in other words ("why were my visits stopped"). Run it
against a local stack with `npx tsx scripts/case-search-eval/run.ts`.

| Mode | Queries | hit@1 | hit@5 | MRR |
|---|---|---|---|---|
| Keywords only | own words | 1.00 | 1.00 | 1.00 |
| Keywords only | other words | 0.25 | 0.67 | 0.44 |
| Keywords + meaning | own words | 1.00 | 1.00 | 1.00 |
| Keywords + meaning | other words | 0.75 | 1.00 | 0.88 |
| Keywords + meaning | all 22 | 0.86 | 1.00 | 0.93 |

A sample this small shows direction, not accuracy. Build a labelled set
from real (consented) dockets before quoting numbers.

## API

`GET /cases/:caseId/search?q=…&limit=…` (q 1–300 characters, limit 1–50,
default 20). Not a member: 404, the same as for any foreign case.

```json
{
  "query": "missed visits",
  "mode": "hybrid",
  "results": [
    {
      "case_document_id": "…",
      "title": "Permanency plan",
      "filed_on": "2026-03-02",
      "page": 3,
      "page_end": 3,
      "snippet": "… unable to attend <<visits>> …",
      "matched": ["words", "meaning"],
      "score": 0.0325
    }
  ],
  "coverage": { "visible": 42, "indexed": 40, "embedded": 40, "no_text": 1, "failed": 1 }
}
```

`snippet` is plain text with matched words between `<<` and `>>`; the page
renders them as marks, never as HTML.

## Schema

Migration `20261211_02_nora_case_search.sql`: `vector` extension,
`nora_case_document_passages` (case, document, pages, body, generated
`tsvector`, optional `vector(384)` and its model), and
`nora_case_document_search_index` (one row per indexed document: bytes hash,
status, passage count, model). Both are service-role only with RLS on; the
three functions are revoked from client roles and pin `search_path`.
