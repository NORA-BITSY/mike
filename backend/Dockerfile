FROM node:22-slim AS base

# libreoffice-convert shells out to soffice for doc conversion (see src/lib/convert.ts).
# postgresql-client: docker-compose.yml runs db-init from this image so the
# schema and migrations applied always belong to the same release as the code
# (scripts/migrate.sh needs psql).
# ocrmypdf (with tesseract-ocr-eng) adds a text layer to scanned PDF pages at
# upload (see src/lib/ocr.ts); set PDF_OCR=off to skip it at runtime.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libreoffice util-linux postgresql-client ca-certificates ocrmypdf tesseract-ocr-eng \
  && rm -rf /var/lib/apt/lists/*

FROM base AS build
WORKDIR /app
# .npmrc sets engine-strict: on a stale cached node:22-slim older than the
# engines floor, `npm ci` fails here with "notsup" instead of building an
# image that crashes at boot (MIKE-BACKEND-3R). `docker compose build --pull`
# refreshes the base.
COPY backend/package*.json backend/.npmrc ./
RUN npm ci && npm cache clean --force
COPY backend/ ./
COPY packages/contracts /packages/contracts
# The compose db-init step (schema.sql, migrations/, scripts/migrate.sh are
# already here) also needs the ledger-adoption script for pre-ledger volumes.
COPY docker/db-init/adopt-ledger.sh ./docker/db-init/adopt-ledger.sh
# Compile, then drop the build and test tooling (TypeScript, Vitest, Stryker):
# every entrypoint runs compiled dist/ with production dependencies only.
RUN npm run build && npm prune --omit=dev && npm cache clean --force
# Case search's optional embedding model runs on ONNX Runtime
# (docs/nora-case-search.md). Keep only this platform's CPU runtime: the
# package ships every OS and the CUDA/TensorRT providers (~500 MB).
RUN ort=node_modules/onnxruntime-node/bin/napi-v6 \
  && if [ -d "$ort" ]; then \
       keep="linux/$(node -p process.arch)"; \
       find "$ort" -mindepth 2 -maxdepth 2 -type d | while read -r d; do \
         case "$d" in *"/$keep") ;; *) rm -rf "$d" ;; esac; done; \
       rm -f "$ort"/linux/*/libonnxruntime_providers_cuda.so "$ort"/linux/*/libonnxruntime_providers_tensorrt.so; \
     fi
# Set NORA_EMBEDDING_MODEL_FETCH=on to bake the embedding model's weights
# (~35 MB) and the optional rerank model's (~23 MB) into /app/models at
# build time; otherwise mount them there.
ARG NORA_EMBEDDING_MODEL_FETCH=off
RUN if [ "$NORA_EMBEDDING_MODEL_FETCH" = "on" ]; then \
      node scripts/fetch-embedding-model.mjs /app/models \
      && node scripts/fetch-embedding-model.mjs /app/models Xenova/ms-marco-MiniLM-L-6-v2; \
    fi

# Copy the pruned tree into a fresh runtime so the install layer with dev
# dependencies stays in the build stage.
FROM base AS app
WORKDIR /app
COPY --from=build /app /app
COPY --from=build /packages/contracts /packages/contracts

# --enable-source-maps: every entrypoint in this image (API, worker,
# sync:workflows) reports stack frames as src/*.ts lines, not dist/*.js.
# Release identity: the product version and the commit this image was built
# from (docs/observability.md); Sentry tags events mike@<version>+<sha12>
# unless SENTRY_RELEASE is set. A build without them is mike@0.0.0.
ARG MIKE_VERSION=
ARG GIT_SHA=
# Reporting defaults a fork's published image can bake in (both stay
# overridable at runtime): SENTRY_DISABLED=true for a fork without its own
# Sentry, or the fork's own backend DSN. Keep these separate from runtime
# variables so empty Compose env_file values cannot erase the baked defaults.
ARG SENTRY_DISABLED=
ARG SENTRY_DSN=
ENV NODE_ENV=production NODE_OPTIONS=--enable-source-maps \
    MIKE_VERSION=$MIKE_VERSION GIT_SHA=$GIT_SHA \
    MIKE_BUILD_SENTRY_DISABLED=$SENTRY_DISABLED MIKE_BUILD_SENTRY_DSN=$SENTRY_DSN
EXPOSE 3001
CMD ["npm", "start"]

# Vercel (docs/vercel.md): vercel.json builds `vercel-api` for the API
# service, which runs scripts/vercel-start.sh (database bootstrap and
# Supabase variable mapping) before the server. Vercel does not apply a
# service's `command` to a container service, so the stage sets it.
FROM app AS vercel-api
CMD ["bash", "/app/scripts/vercel-start.sh", "api"]

# The default target stays the plain image every other deployment uses.
FROM app
