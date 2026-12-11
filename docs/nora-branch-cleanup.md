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
| `feat/nora-case-parties` | Merged into `main`. Retarget anything still aimed at it (PR #28), then delete. |
| `feat/nora-record-status`, `feat/nora-request-gaps`, `feat/nora-ingest-hygiene` | Merged (PRs #21-23). Delete. |
| `feat/wi-chips-jurisdiction-pack` | PR #2 closed, content on `main`. Delete. |
| `feat/nora-case-tracks` | Pre-rebase copy of phases 3-4; the rebased commits are on `main`. Delete after a quick tree check. |
| `fix/invite-alpha-signup-ux` | Two unmerged commits from 3 December. Open a PR against `main` if the sign-up fix is still wanted, otherwise delete. |
| `dependabot/*` | Delete; Dependabot opens fresh ones against `main`. |
| The VM checkout | Switch `/srv/nora/mike` from `feat/nora-case-parties` to `main` at the next deploy (see [deploy/vm/README.md](../deploy/vm/README.md)). |

From here on, branches follow [CONTRIBUTING.md](../CONTRIBUTING.md#nora-branches):
short-lived, cut from `main`, deleted once merged.
