# Branch cleanup and the merge into `main`

`main` becomes NORA's canonical branch. Today the NORA work lives on the
integration branch `feat/nora-case-parties`, which is ahead of `main` and
has nothing `main` lacks, so `main` can move forward to it without a merge
commit. Nothing here has been done yet: each step below needs Pat's go-ahead,
because moving `main` and deleting branches change what everyone sees.

Branch counts are from 11 December 2026 (140 branches on GitHub), compared
against `feat/nora-case-parties`.

## Steps

1. **Finish open NORA PRs** into `feat/nora-case-parties` (the record status,
   request gaps and ingest hygiene PRs, then the monorepo layout PR).
2. **Move `main`**: fast-forward `main` to `feat/nora-case-parties`
   (`git push origin feat/nora-case-parties:main`, or a PR from the
   integration branch to `main` merged with "rebase" or "merge" while it is
   still 0 commits behind). No history is rewritten.
3. **Point everything at `main`**: retarget any PR still open against the
   integration branch, switch the VM checkout to `origin/main`
   (`git checkout main && git merge --ff-only origin/main`), and from then on
   cut branches from `main` as in [CONTRIBUTING.md](../CONTRIBUTING.md#nora-branches).
4. **Close PR #2** (Wisconsin CHIPS pack against `main`): its content is
   already in the integration branch.
5. **Delete `feat/nora-case-parties`** once nothing targets it.
6. **Clean up branches** as listed below: delete groups 1 and 3, settle
   group 2 one by one, delete group 4 (already archived, see below).

Group 4 is archived on one branch, `archive/pre-nora-branches` (pushed
11 December 2026). Its single commit has the last commit of every group 4
branch as a parent and lists each branch name with its commit id in the
message, so every commit stays reachable after the branches are deleted. To
bring one back:

```bash
git push origin <commit id>:refs/heads/<branch name>
```

The deletes themselves (groups 1 and 4) are a script that only removes a
branch if it still points at the commit recorded on 11 December, so anything
pushed since is left alone.

## Branches

### 1. Already merged into the integration branch (41)

Every commit on these is already in `feat/nora-case-parties`. Delete them; nothing is lost.

- `claude/upbeat-ride-0wmbbc`
- `codex/folder-grouped-tabular-reviews`
- `dependabot/github_actions/priority-3-actions-9bb51a497a`
- `dependabot/npm_and_yarn/word-addin/priority-2-production-7383fb9cc2`
- `docs/nora-phase2-requirements`
- `docs/pr-601-mistral-review`
- `feat/docket-split-stamp-presence`
- `feat/nora-alpha-banner`
- `feat/nora-case-documents`
- `feat/nora-case-enrichment`
- `feat/nora-case-manifest-flags`
- `feat/nora-case-phase0-hardening`
- `feat/nora-case-reports`
- `feat/nora-case-requirements`
- `feat/nora-case-search`
- `feat/nora-case-timeline-proof`
- `feat/nora-case-types`
- `feat/nora-docket-loading`
- `feat/nora-managed-models`
- `feat/nora-pack-editor`
- `feat/nora-privacy-answers`
- `feat/nora-privacy-page`
- `fix/266-playbook-review-after-stop`
- `fix/825-stopped-subagent-summary`
- `fix/827-keep-edits-on-stop`
- `fix/auth-outage-combined`
- `fix/blank-supabase-failure-code-restored`
- `fix/citation-digit-hyphen-false-verify`
- `fix/citation-line-end-hyphen-narrow`
- `fix/docx-validation-client-and-busy-slot`
- `fix/docx-zip-normalization-memory-caps`
- `fix/keep-approved-connector-action-events`
- `fix/playbook-review-prepare-failures`
- `fix/project-delete-id-batches`
- `fix/spreadsheet-preview-non-zip`
- `fix/stream-blob-downloads`
- `fix/zip-export-case-insensitive-names`
- `olp-pr/backend-integration-tests`
- `olp-pr/durable-queues`
- `refactor/unify-dropdown`
- `review-fixes/pr271-audit-events`

### 2. NORA branches with unmerged commits (6)

| Branch | Commits not in integration | Last commit | Plan |
| --- | --- | --- | --- |
| `feat/nora-request-gaps` | 1 | 2026-12-11 | Open PR: merge, then delete the branch. |
| `feat/nora-record-status` | 1 | 2026-12-11 | Open PR: merge, then delete the branch. |
| `feat/nora-ingest-hygiene` | 1 | 2026-12-11 | Open PR: merge, then delete the branch. |
| `feat/nora-case-tracks` | 12 | 2026-12-10 | Pre-rebase copy of phases 3-4; the linearized commits are merged. Confirm with a tree diff, then delete. |
| `feat/wi-chips-jurisdiction-pack` | 1 | 2026-12-09 | PR #2: its content was cherry-picked into the integration branch. Close PR #2 and delete. |
| `fix/invite-alpha-signup-ux` | 2 | 2026-12-03 | Check whether the alpha sign-up fix is still wanted; open a PR against `main` or delete. |

### 3. Dependabot branches (8)

Delete them. Dependabot opens fresh ones against `main` on its next run.

- `dependabot/npm_and_yarn/word-addin/priority-3-development-376b9ec2dd` (2026-12-01)
- `dependabot/npm_and_yarn/frontend/priority-3-development-13ab41f7e6` (2026-12-01)
- `dependabot/npm_and_yarn/frontend/priority-2-production-07c4772b80` (2026-12-01)
- `dependabot/npm_and_yarn/backend/priority-3-development-167219c15e` (2026-12-01)
- `dependabot/npm_and_yarn/backend/priority-2-production-a03834e811` (2026-12-01)
- `dependabot/npm_and_yarn/word-addin/priority-2-production-b5643c5a7f` (2026-11-30)
- `dependabot/npm_and_yarn/priority-3-development-3609a097bd` (2026-11-30)
- `dependabot/github_actions/priority-3-actions-5a1c2f9b01` (2026-11-30)

### 4. Upstream-era branches (83)

Work from before NORA started (July to November 2026): mirrored upstream PRs (`olp-pr/`), tool-made branches (`claude/`, `codex/`), review-fix and `-restored` copies. None of it is NORA work and none is on `main`. All are archived on `archive/pre-nora-branches`, then deleted.

| Branch | Commits not in integration | Last commit |
| --- | --- | --- |
| `chore/weekly-cleanup-2026-11-30` | 7 | 2026-11-30 |
| `codex/passage-citations` | 1 | 2026-11-24 |
| `claude/nifty-gauss-ef83to` | 1 | 2026-11-19 |
| `fix/courtlistener-ssrf-guard` | 1 | 2026-11-12 |
| `fix/audit-documents-on-stopped-turns` | 5 | 2026-11-11 |
| `fix/822-tabular-chat-stop-during-save` | 5 | 2026-11-11 |
| `fix/provider-conditions-warning` | 20 | 2026-11-10 |
| `fix/extraction-error-kind-over-ipc` | 10 | 2026-11-10 |
| `fix/gateway-stream-errors-restored` | 9 | 2026-11-06 |
| `fix/gateway-stream-errors` | 9 | 2026-11-06 |
| `fix/extraction-error-kind-over-ipc-restored` | 9 | 2026-11-06 |
| `fix/profile-without-key-status-restored` | 7 | 2026-11-06 |
| `fix/profile-without-key-status` | 7 | 2026-11-06 |
| `fix/addin-outside-office-restored` | 7 | 2026-11-06 |
| `fix/addin-outside-office` | 7 | 2026-11-06 |
| `fix/provider-conditions-warning-restored` | 19 | 2026-11-06 |
| `feat/feature-flags-restored` | 18 | 2026-11-06 |
| `fix/upload-storage-public-origin-restored` | 14 | 2026-11-06 |
| `fix/upload-storage-public-origin` | 14 | 2026-11-06 |
| `fix/redis-error-listeners-restored` | 12 | 2026-11-06 |
| `fix/redis-error-listeners` | 12 | 2026-11-06 |
| `fix/node-runtime-upgrade-flow` | 11 | 2026-11-06 |
| `fix/node-engines-floor-restored` | 10 | 2026-11-06 |
| `fix/node-engines-floor` | 10 | 2026-11-06 |
| `refactor/auth-failure-policy-restored` | 1 | 2026-11-06 |
| `refactor/auth-failure-policy` | 1 | 2026-11-06 |
| `fix/hoogvliets-hardening-stack` | 11 | 2026-11-05 |
| `fix/hardening-stack-reauthored` | 11 | 2026-11-05 |
| `fix/sentry-small-causes-restored` | 10 | 2026-11-05 |
| `fix/sentry-small-causes` | 10 | 2026-11-05 |
| `fix/chat-hook-sentry-noise-restored` | 10 | 2026-11-05 |
| `fix/chat-hook-sentry-noise` | 10 | 2026-11-05 |
| `chore/gitleaks-local-secrets-fixture` | 1 | 2026-11-05 |
| `claude/eager-bohr-imk9ef` | 3 | 2026-10-29 |
| `feat/sentry-vocabulary-gaps` | 29 | 2026-10-28 |
| `fix/sentry-upload-cleanup` | 1 | 2026-10-28 |
| `fix/upload-worker-failure-code` | 2 | 2026-10-27 |
| `feat/workflow-evaluation-guide` | 1 | 2026-10-27 |
| `chore/audit-advisories` | 1 | 2026-10-27 |
| `feat/connectors-drive-switch-courtlistener` | 2 | 2026-10-22 |
| `chore/sentry-org-open-legal-products` | 2 | 2026-10-20 |
| `claude/kind-gates-jrt9va` | 10 | 2026-10-20 |
| `feat/playbooks-rebased-main` | 7 | 2026-10-16 |
| `olp-pr/openai-base-url` | 4 | 2026-10-09 |
| `fix/openai-gateway-base-url` | 1 | 2026-10-09 |
| `claude/vigilant-rubin-xxh4di` | 2 | 2026-10-08 |
| `claude/gallant-ride-4dlp8b` | 1 | 2026-10-08 |
| `ci/stress-off-pr-path` | 10 | 2026-10-07 |
| `claude/affectionate-cannon-blwqes` | 37 | 2026-10-06 |
| `fix/sse-stream-idle-deadline` | 3 | 2026-10-06 |
| `claude/keen-hypatia-pqf2y2` | 3 | 2026-10-02 |
| `codex/google-connect-add` | 2 | 2026-09-30 |
| `codex/mac-app-integration` | 35 | 2026-09-28 |
| `codex/mac-local-model-onboarding` | 31 | 2026-09-23 |
| `codex/google-mail-calendar` | 15 | 2026-09-23 |
| `codex/pr434-google-drive-base` | 10 | 2026-09-23 |
| `olp-pr/server-owned-detached-chats` | 5 | 2026-09-22 |
| `olp-pr/server-owned-tabular-generation` | 3 | 2026-09-22 |
| `olp-pr/server-owned-turns` | 1 | 2026-09-21 |
| `olp-pr/service-layers` | 36 | 2026-09-16 |
| `olp-pr/org-access-followup-main-r2` | 23 | 2026-09-15 |
| `olp-pr/connectors` | 27 | 2026-09-12 |
| `feat/organization-access-review-fixes` | 14 | 2026-09-09 |
| `olp-pr/organizations-ui` | 127 | 2026-09-02 |
| `olp-pr/organizations-rbac` | 102 | 2026-09-02 |
| `feat/direct-upload-sessions-review-fixes` | 19 | 2026-08-28 |
| `feat/direct-upload-sessions` | 8 | 2026-08-27 |
| `olp-pr/350-split-3-ask-inputs-text` | 9 | 2026-08-19 |
| `olp-pr/350-split-2-model-routers` | 5 | 2026-08-19 |
| `olp-pr/350-evidence-assets` | 2 | 2026-08-19 |
| `revert-342-ui-quick-action-fixes` | 1 | 2026-08-15 |
| `workflows-refactor-review-fixes-r2` | 52 | 2026-08-13 |
| `olp-pr/security-posture` | 2 | 2026-08-03 |
| `review-fixes/pr185-google-oauth` | 8 | 2026-08-02 |
| `review-fixes/pr274-folder-rows` | 3 | 2026-08-02 |
| `review-fixes/pr194-oauth-metadata` | 3 | 2026-08-02 |
| `review-fixes/pr170-sse-heartbeats` | 3 | 2026-08-02 |
| `review-fixes/pr156-json-logger` | 3 | 2026-08-02 |
| `fix/196-e2e-supabase-roles` | 7 | 2026-07-31 |
| `update-bun-lockfiles` | 1 | 2026-07-23 |
| `assets/pr351-upgrade-fix-2026-09-27` | no shared history | - |
| `olp-pr/347-evidence-markdown-context` | no shared history | - |
| `olp-pr/397-evidence-assets` | no shared history | - |
