# Documentation

## NORA One

Design docs for NORA One's case workspace, in build order. Each ends with the
decisions taken or still open.

- [Product scope](nora-product-scope.md) — NORA One is a litigation
  workbench for self-represented litigants in every practice area; CHIPS is
  one use case. Read before designing or naming anything.
- [Cases](cases.md) — the shared, two-sided case record at the core
- [Parties and practice areas](nora-case-parties.md) — party roles, parties
  without accounts, case types for every practice area
- [Case vocabulary](nora-case-vocabulary.md) — order kinds and duty categories
  for every practice area, and how a pack chooses what a case offers
- [Practice modules](nora-practice-modules.md) — where practice-area specifics
  such as the child-welfare tracks live, and how to add an area
- [Phase 2: requirements](phase2-requirements.md) — orders, clauses and stage claims
- [Phase 3: manifest and flags](phase3-manifest-flags.md)
- [Phase 4: tracks](phase4-tracks.md) — visitation, permanency, barriers, assistance, communications
- [Phase 5: docket loading](phase5-docket-loading.md) — splitting and classifying a docket
- [Phase 6: reports and scoring](phase6-reports-scoring.md)
- [Jurisdiction packs](jurisdiction-packs.md) and the [pack editor](jurisdiction-pack-editor.md)
- [Case types](nora-case-types.md)
- [Case search](nora-case-search.md) and [case enrichment](nora-case-enrichment.md)
- [Timeline and proof report](nora-case-timeline-proof.md)
- [Court record status](nora-record-status.md), [records requests](nora-request-gaps.md) and [ingestion hygiene](nora-ingest-hygiene.md)
- [Citations in any US state](nora-citations.md) and [email import (design only)](nora-email-import.md)
- [Case assistant rail](nora-case-assistant.md)
- [Managed models](nora-managed-models.md) and [usage billing design](nora-usage-billing.md)
- [Branches: main and the cleanup](nora-branch-cleanup.md)
- [Deploying on the VM](../deploy/vm/README.md) and the [marketing site](../website/README.md)

These stay at the top of `docs/` because merged migrations point at them by
path, and migrations cannot change once merged.

## Run and deploy Mike

- [Local development](local-development.md) — Docker Compose, local services,
  registration, Ollama, and first-run setup
- [Manual and production deployment](deployment.md) — managed infrastructure,
  environment variables, database upgrades, and deployment safety
- [Troubleshooting](troubleshooting.md) — common local and production problems
- [Safe local testing](safe-local-testing.md) — disposable resources, synthetic
  documents, and secret handling

## Features and clients

- [Organization offboarding](organization-offboarding.md) — member removal,
  account deletion, shared-work transfer and owner-only recovery
- [MCP connectors](connectors.md) — hosted presets, custom servers, OAuth,
  redirect URIs, and Slack/Google deployment setup
- [Scoped memory](memory.md) — app and project Markdown memory, permissions,
  asynchronous learning, deletion, and operations
- [Google Workspace](google-workspace.md) — Drive, Gmail, and Calendar
  connectors: setup, permissions, approvals, limits, and acceptance tests
- [CourtListener integration](courtlistener.md) — live US case-law tools and
  optional bulk data
- [Web search](web-search.md) — provider search and search services, page
  reading, keys, and safety
- [Subagents](subagents.md) — delegated tasks, what they may do, approvals,
  and limits
- [Tool-call validation](tool-call-validation.md) — schema checks on the
  model's tool calls
- [run_script](run-script.md) — scripted, sandboxed lookups across many
  documents in one model step
- [Microsoft Word add-in](../word-addin/README.md) — concise setup and command
  reference
- [Word add-in development and deployment](word-addin-development.md) — manual
  setup, sideloading, builds, storage behavior, testing, and troubleshooting
- [Tamper-evident exports](tamper-evident-exports.md) — document hashes and
  optional signed manifests

## Backend

- [Cases](cases.md) — a record shared by opposing sides: sides, members,
  invitations, append-only entries, and where each rule is enforced
- [Backend architecture](backend-architecture.md) — domain modules over a
  shared kernel: module anatomy, the service contract, the layering rules, and
  the fitness test that enforces them

## Frontend

- [Design system](design-system.md) — color/typography/spacing tokens, the shared
  `components/ui` primitives, and the accessibility baseline

## Testing and CI

- [End-to-end tests in CI](e2e-ci.md)
- [Backend unit-test coverage](testing-coverage.md)
- [Frontend unit-test coverage](frontend-testing.md)
- [Mutation testing and the SSE load harness](test-depth.md)

## Open-source acknowledgments

- [Open-source credits](../CREDITS.md) — the libraries, tools, and
  infrastructure behind Mike

## Historical design and investigation notes

These files preserve the context of completed work. They are not current setup
or architecture guidance.

- [Legal workflows design spec](superpowers/specs/2026-06-29-legal-workflows-design.md)
- [Word add-in assistant scroll-jump report](word-addin-chat-scroll-report.md)

Contribution and disclosure policies live in [CONTRIBUTING.md](../CONTRIBUTING.md)
and [SECURITY.md](../SECURITY.md).
