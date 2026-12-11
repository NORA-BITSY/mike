#!/usr/bin/env bash
# NORA dev/alpha backup: Postgres dump + object storage volume, keeps 14 days.
# Expects the compose project name nora-dev (COMPOSE_PROJECT_NAME in the root .env).
# Backups stay on the VM disk under /srv/nora/backups; never commit them.
set -euo pipefail
ts=$(date -u +%Y%m%dT%H%M%SZ); out=/srv/nora/backups/$ts; mkdir -p "$out"
docker exec nora-dev-db-1 pg_dumpall -U postgres | gzip > "$out/postgres.sql.gz"
vol=$(docker inspect nora-dev-storage-1 --format "{{range .Mounts}}{{if eq .Destination \"/data\"}}{{.Name}}{{end}}{{end}}" 2>/dev/null || true)
if [ -n "$vol" ]; then docker run --rm -v "$vol":/data:ro -v "$out":/out alpine tar czf /out/storage.tgz -C /data .; fi
sha256sum "$out"/* > "$out/SHA256SUMS"
find /srv/nora/backups -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
echo "backup ok: $out"; du -sh "$out"
