# Branches: `main` and the cleanup of 11 December 2026

`main` is NORA's canonical branch. This page records how the repository got
there and what is left to tidy.

## Done

- **NORA work is on `main`.** The integration branch `feat/nora-case-parties`
  (phases 0-6, pack editor, managed models, alpha notices, search,
  enrichment, case types, timeline and proof, record status, request gaps,
  ingestion hygiene) was merged into `main` by PR #24. No history was
  rewritten.
- **PR #2** (Wisconsin CHIPS pack against `main`) is closed: its content came
  in through the integration branch.
- **Old branches are archived and deleted.** 83 branches from before NORA
  started (July to November 2026: mirrored upstream PRs `olp-pr/`, tool-made
  `claude/` and `codex/` branches, review-fix and `-restored` copies) were
  archived on the branch `archive/pre-nora-branches`, then deleted along with
  41 branches already merged into the integration branch.

The archive branch has one commit whose parents are the last commits of the
83 old branches. Its message lists each branch name with its commit id. To
bring one back:

```bash
git push origin <commit id>:refs/heads/<branch name>
```

## Still to do

| Branch | Plan |
| --- | --- |
| `feat/nora-case-parties` | Now identical to `main`. Keep until the VM deploy tracks `main`, then delete. |
| `chore/scrub-real-case-data`, `docs/nora-general-litigation-framing`, `feat/docket-split-eval`, `feat/nora-case-assistant`, `feat/nora-case-page-order`, `feat/nora-litdb-phase-e`, `feat/nora-ingest-hygiene`, `feat/nora-record-status`, `feat/nora-request-gaps` | Merged into `main`. Delete. |
| `feat/wi-chips-jurisdiction-pack`, `feat/nora-case-tracks` | Superseded copies (PR #2's pack commit and the pre-rebase phases 3-4); the content is on `main`. Added to `archive/pre-nora-branches`, then delete. |
| `fix/invite-alpha-signup-ux` | Two auth commits from 3 December (invite-only sign-up, recovery/invite callback). Opened as a draft PR against `main` for review; not merged. |
| `dependabot/*` | Leave to Dependabot; it rebases or replaces them against `main`. |
| The VM checkout | Switch `/srv/nora/mike` from `feat/nora-case-parties` to `main` at the next deploy (see [deploy/vm/README.md](../deploy/vm/README.md)). |

From here on, branches follow [CONTRIBUTING.md](../CONTRIBUTING.md#nora-branches):
short-lived, cut from `main`, deleted once merged.
