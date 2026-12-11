#!/usr/bin/env bash
# Throwaway-user API smoke test for the nora-dev stack. Creates a user, checks
# the alpha notice gate, case_type validation and keyword search, then deletes
# the case and the user. Reads keys from the running containers; prints none.
set -uo pipefail
GW=http://127.0.0.1:${GATEWAY_PORT:-54331}; BE=http://127.0.0.1:${BACKEND_PORT:-3101}
KEY=$(docker exec nora-dev-backend-1 printenv SUPABASE_SECRET_KEY)
ANON=$(docker exec nora-dev-frontend-1 printenv NEXT_PUBLIC_SUPABASE_ANON_KEY 2>/dev/null || docker exec nora-dev-backend-1 printenv SUPABASE_PUBLISHABLE_KEY)
EMAIL="smoke-$(date +%s)@example.invalid"; PW="Smoke-$(openssl rand -hex 12)"
uid=$(curl -s -X POST $GW/auth/v1/admin/users -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\",\"email_confirm\":true}" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))')
echo "user created: ${uid:+yes}"
TOK=$(curl -s -X POST "$GW/auth/v1/token?grant_type=password" -H "apikey: $ANON" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\"}" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("access_token",""))')
echo "login: ${TOK:+ok}"
A=(-H "Authorization: Bearer $TOK" -H 'content-type: application/json')
echo "notice before: $(curl -s "${A[@]}" $BE/notices/nora-alpha-v1)"
echo "acknowledge: $(curl -s -o /dev/null -w '%{http_code}' -X POST "${A[@]}" $BE/notices/nora-alpha-v1/acknowledge)"
echo "notice after: $(curl -s "${A[@]}" $BE/notices/nora-alpha-v1)"
echo "bad case_type: $(curl -s -w ' %{http_code}' -X POST "${A[@]}" $BE/cases -d '{"title":"Smoke","jurisdiction":"us-wi","side_kind":"parent","role":"party","case_type":"nope"}')"
resp=$(curl -s -X POST "${A[@]}" $BE/cases -d '{"title":"Smoke","jurisdiction":"us-wi","side_kind":"parent","side_label":"Tenant","role":"party","case_type":"housing_eviction"}')
cid=$(echo "$resp" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("case_id") or d.get("caseId") or (d.get("case") or {}).get("id",""))')
echo "create housing case: ${cid:-FAILED $resp}"
echo "case row: $(docker exec nora-dev-db-1 psql -U postgres -tAc "select case_type from public.nora_cases where id='$cid'" 2>&1)"
echo "search: $(curl -s -w ' %{http_code}' "${A[@]}" "$BE/cases/$cid/search?q=hearing&limit=3" | cut -c1-300)"
# cleanup
docker exec nora-dev-db-1 psql -U postgres -tAc "delete from public.nora_cases where id='$cid'" >/dev/null 2>&1
echo "delete user: $(curl -s -o /dev/null -w '%{http_code}' -X DELETE $GW/auth/v1/admin/users/$uid -H "apikey: $KEY" -H "Authorization: Bearer $KEY")"
