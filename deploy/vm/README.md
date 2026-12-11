# Deploying NORA on the Lightsail VM

The NORA dev and alpha stack runs on one AWS Lightsail VM from a checkout of
this repository at `/srv/nora/mike`, with the root `docker-compose.yml` plus the
override in this folder. Nothing here holds a secret: keys live in the VM's
untracked `.env` and `backend/.env` files only.

| File | What it does |
| --- | --- |
| `docker-compose.vm.yml` | Binds every published port to 127.0.0.1 and drops the gcloud mount |
| `backup.sh` | Dumps Postgres and the storage volume to `/srv/nora/backups/<UTC time>`, keeps 14 days |
| `smoke-api.sh` | Signed-in API smoke test with a throwaway user that deletes itself |
| `cloudflared-config.example.yml` | Template for the alpha's Cloudflare Tunnel (not active) |
| `alpha.env.example` | Names of the `.env` values to set at alpha go-live (not active) |

## Root `.env` on the VM (untracked)

```bash
COMPOSE_PROJECT_NAME=nora-dev
COMPOSE_FILE=docker-compose.yml:deploy/vm/docker-compose.vm.yml
# ports: FRONTEND_PORT=3100 BACKEND_PORT=3101 GATEWAY_PORT=54331 ...
```

Until the VM's `.env` is switched to this path, it points at an untracked copy
of the same override at the repository root (`docker-compose.vm.yml`). Both
files are identical; once this folder is on the deployed branch, change
`COMPOSE_FILE` to the path above and delete the root copy.

Images are tagged `nora-local/mike-*:dev`. Never build under the upstream
`ghcr.io/...:2.1.0` tags: another stack on the VM uses them.

## Redeploy

```bash
cd /srv/nora/mike
bash deploy/vm/backup.sh                       # 1. back up first
docker tag nora-local/mike-backend:dev nora-local/mike-backend:rollback
docker tag nora-local/mike-frontend:dev nora-local/mike-frontend:rollback
git fetch && git merge --ff-only origin/<deployed branch>   # 2. update
docker compose build backend frontend          # 3. build (~9 min)
docker compose up -d frontend                  # 4. start; db-init applies pending migrations
bash deploy/vm/smoke-api.sh                    # 5. smoke
```

Smoke by hand: frontend `/`, `/cases`, `/jurisdiction-packs` and backend
`/health` should return 200.

Rollback: retag `:rollback` to `:dev`, `docker compose up -d frontend`, and
restore the database from the backup taken in step 1 if a migration ran.

## Not in git, on purpose

- `.env`, `backend/.env` and anything with keys or OAuth secrets.
- `/srv/nora/backups/` (database dumps hold user data).
- The tunnel credentials JSON.
