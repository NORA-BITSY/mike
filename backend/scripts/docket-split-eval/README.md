# Docket splitter eval on a made-up docket

```
cd backend
npm run eval:docket-split                      # rules only, half the documents unstamped
npm run eval:docket-split -- --strip-stamps    # no stamps at all
npm run eval:docket-split -- --gate            # exit 1 below precision 0.90 / recall 0.97
```

`--gate` applies the splitter gate, confirmed 2026-12-11: boundary recall at
least 0.97 and precision at least 0.90, on input with half the documents
unstamped (the default `--strip-fraction 0.5`). The rules alone do not pass it
yet (recall 0.931 on the made-up docket); the model step is meant to close the
gap. A splitter change is ready to turn on by default only when the gate passes
on the made-up docket and on the private holdout.

The command builds a fictional docket with `generate.py`, splits its page
streams with `src/lib/docket` and scores the result with
`src/lib/docket/evalScore.ts` (the harness metrics: boundary P/R/F1 with
bootstrap intervals, exact segments, streams split perfectly, recall by
document type). Generation needs `python3` with `reportlab` and `pypdf`;
set `PYTHON` to use another interpreter. The output folder defaults to the
system temp dir and is reused for the same `--seed` (`--regenerate` rebuilds it).

| File | What it is |
| --- | --- |
| `generate.py` | Made-up docket generator. Case 2099JC000451, "J.D.", "Jane Q. Sample", Lakeshore County, forms JD-9xxx. Imitates e-filing stamps, attachments inside a filing vs exhibits filed on their own, filings that attach an earlier stamped filing, court forms, proposed vs signed orders, blank pages; `--scanned-share` adds image-only pages. |
| `profile.json` | Counts only: documents per type and pages per document, share of stamped documents and pages. Taken from one real docket by `profile_from_docket.py`. No titles, names, numbers, dates or text. |
| `profile_from_docket.py` | Makes `profile.json` from a docket folder. Run it privately; review the output before committing. |
| `predict.ts` | Runs the splitter over labelled streams (shared with `../docket-split-eval.ts`). |
| `run.ts` | generate + predict + score; `--json <file>` writes the report. |

`src/lib/docket/__tests__/evalScore.test.ts` checks the scorer against
hand-worked cases and fails if any file here or in the docket test fixtures
names a case number whose year is not 2099, or if `profile.json` holds
anything but counts.

## The real docket stays private

Real case files never go into this repository, redacted or not (decided
2026-12-11). The real docket is a private holdout: build its labelled streams
with the splitter-test-set harness outside the repo, then score them with the
same code:

```
npm run eval:docket-split -- --labels <private dir>/labels.jsonl [--model]
```

Record only the scores. `--model` sends page text to the provider in
`DOCKET_SPLIT_MODEL`.

## How the made-up docket compares

First run (seed 7, 276 documents, test split, 33 streams, rules only):

| Stamps stripped | Made-up docket P / R | Real docket P / R (TS rules) |
| --- | --- | --- |
| none | 1.00 / 0.991 | 1.00 / 1.00 |
| half the documents | 0.971 / 0.931 | 0.929 / 0.938 |
| all | 0.969 / 0.875 | 0.88 / 0.75 |

With half the documents unstamped the made-up docket is about as hard as the
real one. With no stamps at all it is easier, so the private holdout stays the
authority for that case. With stamps kept, the made-up docket misses a few
boundaries where an attached copy of an earlier filing carries the next
document's docket number.

## Spike: doc-split-v1 as a local boundary model (2026-12-11, not adopted)

`docsplit_spike.py` scored the open-weight page-stream splitter
[doc-split-v1](https://huggingface.co/nutrientdocs/doc-split-v1) (Apache-2.0,
ONNX, about 0.95 GB, CPU only, no network) alone and after the TS rules, with
half the documents unstamped. tau was picked on the dev split and is reported
on the test split. Speed: about 0.7 s a page on 4 CPU cores.

| Set (test split) | Rules P / R | Model alone P / R | Rules + model P / R |
| --- | --- | --- | --- |
| Made-up docket (seed 7) | 0.971 / 0.931 | 0.594 / 0.630 | 0.922 / 0.935 |
| Private real holdout | 0.929 / 0.938 | 0.515 / 0.748 | 0.833 / 0.952 |

Neither variant meets the gate, and both lose precision for little recall.
Rules + Sonnet 4.6 on Bedrock scored 0.946 / 1.00 on the same holdout. Not
adopted; the script stays so the comparison can be rerun on a future model.
