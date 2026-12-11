# NORA Foundation

This is the one canonical repository for NORA Foundation: **NORA One**, a
case workspace for people representing themselves in court, plus the
marketing site, deploy files and brand assets around it. It is a fork of
[Mike](https://github.com/open-legal-products/mike), an open-source legal AI
platform, and keeps Mike's layout so upstream fixes can still be merged in.
Everything below "Mike" further down is the upstream README, still accurate
for the app itself.

`main` is the canonical branch. See [Contributing](CONTRIBUTING.md#nora-branches)
for how branches and pull requests work here.

## Where everything lives

| Path | What it is |
| --- | --- |
| `frontend/` | Next.js web app: NORA One's case workspace (`src/app/(pages)/cases`, `components/cases`), jurisdiction pack editor, plus Mike's assistant |
| `backend/` | Express API. NORA case code is in `src/modules/cases/`, `src/modules/packs/`, `src/modules/notices/` and `src/lib/` (`docket/`, `jurisdictionPacks/`, `search/`, `enrichment/`, `ingest/`, `llm/managed.ts`) |
| `backend/src/lib/jurisdictionPacks/packs/` | Jurisdiction packs: rule data per state and case type (`us-wi-chips`, `us-wi-eviction`), one folder per version |
| `backend/migrations/`, `backend/schema.sql` | Database migrations (NORA ones are `2026120*_nora_*`) and the full schema for fresh installs |
| `backend/scripts/` | Migration runner, search backfill, docket splitter evaluation (`docket-split-eval.ts`) |
| `packages/` | Shared TypeScript packages (contracts, UI, client) used by the apps |
| `website/` | Static marketing site for norafoundation.io and its build script |
| `deploy/vm/` | Lightsail VM deploy: compose override, backup and smoke scripts, tunnel template |
| `brand/` | NORA Foundation logos and app icons |
| `docs/` | Design docs and guides. NORA's are listed under "NORA One" in [docs/README.md](docs/README.md) |
| `docker-compose.yml`, `docker/` | Local and VM stack: app, Supabase, storage, Redis, Mailpit |
| `scripts/` | Repository tooling: local stack, audit gate, image publishing |
| `e2e/`, `loadtest/` | Playwright end-to-end tests, SSE load harness |
| `word-addin/`, `desktop/`, `studio-mcp/` | Upstream Mike clients, kept for merges; not used by NORA One today |

### NORA One quick links

- [Cases: a record shared by opposing sides](docs/cases.md), the core design
- [Jurisdiction packs](docs/jurisdiction-packs.md) and the [pack editor](docs/jurisdiction-pack-editor.md)
- [Deploying on the VM](deploy/vm/README.md)
- [Marketing site](website/README.md)
- [Branch cleanup and the merge into `main`](docs/nora-branch-cleanup.md)

Real case files, backups and keys never go in this repository: tests and
fixtures use made-up cases only.

---

# Mike

![Mike](docs/assets/link-image.jpg)

Mike (MikeOSS) is an open-source legal AI platform for document review,
drafting, and legal research.

It combines a Next.js frontend, an Express backend, Supabase Auth/Postgres,
and Cloudflare R2-compatible object storage.

Website: [mikeoss.com](https://mikeoss.com)

![Mike assistant home screen](docs/assets/mike-home.png)

## Features

- Chat with legal documents and open matters
- Review documents and apply suggested edits
- Run reusable assistant and tabular-review workflows
- Organize projects, folders, and a document library
- Verify citations and research US case law with CourtListener
- Work from Microsoft Word with the task-pane add-in
- Run supported language models locally through Ollama

## Quick start

The included Docker Compose stack runs Mike, Supabase, RustFS object storage,
and local email capture without requiring managed infrastructure.

1. Copy the local environment templates:

   ```bash
   cp .env.example .env
   cp backend/.env.example backend/.env
   ```

2. In `backend/.env`, set `DOWNLOAD_SIGNING_SECRET` and
   `USER_API_KEYS_ENCRYPTION_SECRET` to separate values generated with:

   ```bash
   openssl rand -hex 32
   ```

3. Add an Anthropic, Gemini, or OpenAI API key to `backend/.env`, unless you
   plan to use Ollama exclusively.

4. Start the stack. Either run the published images (built once in CI, with
   their Sentry source maps and release) by pinning a version in `.env`:

   ```bash
   echo "MIKE_IMAGE_TAG=$(cat VERSION)" >> .env
   docker compose pull && docker compose up --no-build -d
   ```

   or build everything from this checkout:

   ```bash
   docker compose up --build
   ```

5. Open [http://localhost:3000](http://localhost:3000) and create an account.

To stop, run `npm run stack:down` rather than `docker compose stop`: stopped
containers are never removed on their own and keep images and volumes in use.
See "Stop and clean up" in `docs/local-development.md`.

The bundled credentials and infrastructure are intended for local development
only. See [Local development](docs/local-development.md) for service endpoints,
authentication behavior, Ollama setup, and first-run guidance.

### Deploy on Vercel

To run Mike without Docker or servers of your own, deploy it to Vercel with a
Marketplace Supabase project for the database, sign-in and files. See
[Deploy on Vercel](docs/vercel.md) for the one-click button and its limits.
Open your new deployment as soon as it is ready: its first visitor creates
the first account.

### Telemetry

Mike sends scrubbed error reports (no document content, user identities, or
request data) to the project's Sentry by default. Development builds (`next dev`,
the backend run from source, the add-in's dev server) send nothing unless you
set a DSN yourself. Set `SENTRY_DISABLED=true` to
opt out, or set `SENTRY_DSN` and `FRONTEND_SENTRY_DSN` to use your own. The
backend's structured logs and counters are sent only if you set
`SENTRY_LOGS=on`. Both
take effect at runtime for the published images as well, because browser
reports travel through the Next server. See the
[observability guide](docs/observability.md) for the exact policy, per-runtime
variables, and the [Sentry data audit](docs/sentry-data-audit.md).

## Repository

| Path | Purpose |
| --- | --- |
| `frontend/` | Next.js web application |
| `backend/` | Express API, document processing, and database access |
| `word-addin/` | Microsoft Word task-pane add-in |
| `backend/schema.sql` | Complete schema for fresh databases |
| `backend/migrations/` | Dated migrations for existing deployments |
| `docker-compose.yml` | Local application and infrastructure stack |
| `docs/` | Development, deployment, testing, and feature guides |

## Documentation

- [Documentation index](docs/README.md)
- [Local development](docs/local-development.md)
- [Manual and production deployment](docs/deployment.md)
- [Troubleshooting](docs/troubleshooting.md)
- [MCP connectors](docs/connectors.md)
- [Google Workspace: Drive, Gmail, and Calendar](docs/google-workspace.md)
- [CourtListener integration](docs/courtlistener.md)
- [Microsoft Word add-in](word-addin/README.md)
- [Tamper-evident exports](docs/tamper-evident-exports.md)
- [Safe local testing](docs/safe-local-testing.md)
- [Preset contract templates and publisher credits](docs/preset-templates.md)
- [End-to-end testing and CI](docs/e2e-ci.md)
- [Contributing](CONTRIBUTING.md)
- [Open-source credits](CREDITS.md)
- [Security policy](SECURITY.md)

## System workflows

Mike's system assistant and tabular-review workflows are maintained in the
[`Open-Legal-Products/mike-workflows`](https://github.com/Open-Legal-Products/mike-workflows)
repository. See [Contributing](CONTRIBUTING.md#mike-workflows) for how they are
packaged and synchronized with this application.

## License

Mike is available under the [GNU Affero General Public License v3.0](LICENSE).
Bundled [public contract templates](docs/preset-templates.md#maintaining-the-catalog)
retain their publishers' separate licenses and notices.
