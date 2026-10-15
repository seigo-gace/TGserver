#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT='G-ACE Development Platform'
TGS_ROOT='/home/admin1/projects/TGserver'
GW_ROOT='/home/admin1/projects/webhook-gateway'
TGS_LIVE_EXPECTED='6f1cfcaf6d138cf74c8260e56c139446ccc445e1'
GW_LIVE_EXPECTED='224da6f8899d3bffcde527193e9d7fe999c9f17e'
TGS_TARGET='fe1137596ef81cb26860477829785089505e5972'
GW_TARGET='1041c24ab08795a7d94d5fd69714a0be137cf2f9'
BACKUP=''

out() { printf '%s\n' "$1"; }
fail() {
  local message="$1"
  trap - ERR
  out 'VERIFY=FAIL'
  out "ERROR=$message"
  if [ -n "$BACKUP" ]; then out "BACKUP_DIR=$BACKUP"; fi
  out 'SECRET_VALUE_EXPOSED=NO'
  out '========== GACE_RESULT_END =========='
  exit 1
}

trap 'fail "UNEXPECTED_ERROR_LINE_$LINENO"' ERR

read_env() {
  python3 - "$1" "$2" <<'PY'
import sys
from pathlib import Path
p=Path(sys.argv[1]); key=sys.argv[2]
for raw in p.read_text(encoding='utf-8').splitlines():
    line=raw.strip()
    if not line or line.startswith('#') or '=' not in line: continue
    k,v=line.split('=',1)
    if k.strip()==key:
        v=v.strip()
        if len(v)>=2 and v[0]==v[-1] and v[0] in "\"'": v=v[1:-1]
        print(v)
        raise SystemExit(0)
raise SystemExit(1)
PY
}

wait_http_200() {
  local url="$1" i code
  for i in $(seq 1 60); do
    code="$(curl -sS -o /dev/null --max-time 3 -w '%{http_code}' "$url" 2>/dev/null || true)"
    [ "$code" = '200' ] && return 0
    sleep 1
  done
  return 1
}

route_code() {
  curl -sS -o /dev/null --max-time 5 -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "$1" 2>/dev/null || true
}

container_env_has() {
  local id="$1" key="$2"
  [ -n "$id" ] || return 1
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" 2>/dev/null | grep -Eq "^$key=.+$"
}

out '========== GACE_RESULT_BEGIN =========='
out "PROJECT=$PROJECT"
out 'ACTION=CANONICAL_DEVLOG_RUNTIME_ACTIVATE_AND_E2E'

[ "$(id -un)" = 'admin1' ] || fail 'USER_MISMATCH'
[ -d "$TGS_ROOT/.git" ] || fail 'TGS_CHECKOUT_MISSING'
[ -d "$GW_ROOT/.git" ] || fail 'GATEWAY_CHECKOUT_MISSING'
[ -f "$TGS_ROOT/.env" ] || fail 'TGS_ENV_MISSING'
[ -f "$GW_ROOT/.env" ] || fail 'GATEWAY_ENV_MISSING'
command -v docker >/dev/null 2>&1 || fail 'DOCKER_MISSING'
docker compose version >/dev/null 2>&1 || fail 'DOCKER_COMPOSE_MISSING'
command -v openssl >/dev/null 2>&1 || fail 'OPENSSL_MISSING'

TGS_HEAD="$(git -C "$TGS_ROOT" rev-parse HEAD)"
GW_HEAD="$(git -C "$GW_ROOT" rev-parse HEAD)"
[ "$TGS_HEAD" = "$TGS_LIVE_EXPECTED" ] || fail "TGS_LIVE_HEAD_CHANGED=$TGS_HEAD"
[ "$GW_HEAD" = "$GW_LIVE_EXPECTED" ] || fail "GATEWAY_LIVE_HEAD_CHANGED=$GW_HEAD"

mapfile -t TGS_DIRTY < <(git -C "$TGS_ROOT" diff HEAD --name-only | sort)
[ "${#TGS_DIRTY[@]}" -eq 2 ] || fail 'TGS_DIRTY_SET_CHANGED'
[ "${TGS_DIRTY[0]}" = '.tgs-state/topics.json' ] || fail 'TGS_DIRTY_TOPICS_EXPECTED'
[ "${TGS_DIRTY[1]}" = 'storage-registry.json' ] || fail 'TGS_DIRTY_REGISTRY_EXPECTED'
git -C "$GW_ROOT" diff HEAD --quiet || fail 'GATEWAY_TRACKED_DIRTY'

wait_http_200 'http://127.0.0.1:3000/health' || fail 'TGS_PRE_HEALTH_FAILED'
wait_http_200 'http://127.0.0.1:7373/healthz' || fail 'GATEWAY_PRE_HEALTH_FAILED'

git -C "$TGS_ROOT" fetch --quiet --no-tags origin refs/heads/main
TGS_REMOTE="$(git -C "$TGS_ROOT" rev-parse FETCH_HEAD)"
[ "$TGS_REMOTE" = "$TGS_TARGET" ] || fail "TGS_REMOTE_HEAD_MISMATCH=$TGS_REMOTE"
git -C "$GW_ROOT" fetch --quiet --no-tags origin refs/heads/main
GW_REMOTE="$(git -C "$GW_ROOT" rev-parse FETCH_HEAD)"
[ "$GW_REMOTE" = "$GW_TARGET" ] || fail "GATEWAY_REMOTE_HEAD_MISMATCH=$GW_REMOTE"

GW_BULK_URL="$(read_env "$GW_ROOT/.env" DEST_TGSERVER_ZERO_BULK_URL || true)"
GW_INTERNAL_TOKEN="$(read_env "$GW_ROOT/.env" INTERNAL_EVENT_API_TOKEN || true)"
GW_CF_ID="$(read_env "$GW_ROOT/.env" DEST_TGSERVER_ZERO_CF_ACCESS_CLIENT_ID || true)"
GW_CF_SECRET="$(read_env "$GW_ROOT/.env" DEST_TGSERVER_ZERO_CF_ACCESS_CLIENT_SECRET || true)"
if [ -z "$GW_BULK_URL" ]; then
  command -v gh >/dev/null 2>&1 || fail 'GATEWAY_ZERO_URL_GH_MISSING'
  ZERO_BASE="$(gh variable get LEGACY_TGSERVER_URL --repo seigo-gace/TGserver 2>/dev/null || true)"
  [ -n "$ZERO_BASE" ] || fail 'GATEWAY_ZERO_URL_VARIABLE_UNAVAILABLE'
  GW_BULK_URL="${ZERO_BASE%/}/ingest/bulk"
  unset ZERO_BASE
fi
[ -n "$GW_INTERNAL_TOKEN" ] || fail 'GATEWAY_INTERNAL_TOKEN_MISSING'
[ -n "$GW_CF_ID" ] || fail 'GATEWAY_CF_ACCESS_ID_MISSING'
[ -n "$GW_CF_SECRET" ] || fail 'GATEWAY_CF_ACCESS_SECRET_MISSING'

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP="/home/admin1/backups/canonical-devlog-$STAMP"
mkdir -p "$BACKUP/tgserver" "$BACKUP/gateway"
chmod 700 "$BACKUP" "$BACKUP/tgserver" "$BACKUP/gateway"
cp -a "$TGS_ROOT/.tgs-state/topics.json" "$BACKUP/tgserver/topics.json"
cp -a "$TGS_ROOT/storage-registry.json" "$BACKUP/tgserver/storage-registry.json"
cp -a "$TGS_ROOT/.env" "$BACKUP/tgserver/.env"
cp -a "$GW_ROOT/.env" "$BACKUP/gateway/.env"
TOPICS_SHA="$(sha256sum "$BACKUP/tgserver/topics.json" | awk '{print $1}')"
REGISTRY_SHA="$(sha256sum "$BACKUP/tgserver/storage-registry.json" | awk '{print $1}')"
printf 'tgs_old=%s\ngateway_old=%s\ntgs_target=%s\ngateway_target=%s\n' "$TGS_HEAD" "$GW_HEAD" "$TGS_TARGET" "$GW_TARGET" > "$BACKUP/source-heads.txt"

git -C "$TGS_ROOT" restore --source=HEAD --staged --worktree -- .tgs-state/topics.json storage-registry.json
git -C "$TGS_ROOT" diff HEAD --quiet || fail 'TGS_CLEANUP_FAILED'
git -C "$TGS_ROOT" switch -C runtime/canonical-devlog-20261007 "$TGS_TARGET" >/dev/null
cp -p "$BACKUP/tgserver/topics.json" "$TGS_ROOT/.tgs-state/topics.json"
cp -p "$BACKUP/tgserver/storage-registry.json" "$TGS_ROOT/storage-registry.json"
[ "$(sha256sum "$TGS_ROOT/.tgs-state/topics.json" | awk '{print $1}')" = "$TOPICS_SHA" ] || fail 'TOPICS_RESTORE_HASH_MISMATCH'
[ "$(sha256sum "$TGS_ROOT/storage-registry.json" | awk '{print $1}')" = "$REGISTRY_SHA" ] || fail 'REGISTRY_RESTORE_HASH_MISMATCH'

git -C "$GW_ROOT" switch -C runtime/canonical-devlog-20261007 "$GW_TARGET" >/dev/null

TOKEN="$(openssl rand -hex 32)"
BEARER="Bearer $TOKEN"
CANONICAL_BEARER="$BEARER" BULK_URL="$GW_BULK_URL" python3 - "$TGS_ROOT/.env" "$GW_ROOT/.env" <<'PY'
import os, sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

tgs=Path(sys.argv[1]); gw=Path(sys.argv[2])
bearer=os.environ['CANONICAL_BEARER']
bulk=os.environ['BULK_URL']
parts=urlsplit(bulk)
if parts.scheme not in ('http','https') or not parts.netloc or parts.query or parts.fragment:
    raise SystemExit('INVALID_EXISTING_ZERO_URL')
dev_url=urlunsplit((parts.scheme,parts.netloc,'/internal/development/events','',''))

def set_key(path,key,value):
    lines=path.read_text(encoding='utf-8').splitlines()
    out=[]; done=False
    for line in lines:
        if line.startswith(key+'='):
            if not done:
                out.append(key+'='+value); done=True
            continue
        out.append(line)
    if not done: out.append(key+'='+value)
    path.write_text('\n'.join(out)+'\n',encoding='utf-8')

set_key(tgs,'TGS_DEVELOPMENT_EVENT_AUTHORIZATION',bearer)
set_key(gw,'DEST_TGSERVER_ZERO_BULK_URL',bulk)
set_key(gw,'DEST_TGSERVER_DEVELOPMENT_EVENTS_URL',dev_url)
set_key(gw,'DEST_TGSERVER_DEVELOPMENT_EVENT_AUTHORIZATION',bearer)
PY
chmod 600 "$TGS_ROOT/.env" "$GW_ROOT/.env"
unset TOKEN BEARER GW_CF_ID GW_CF_SECRET GW_INTERNAL_TOKEN GW_BULK_URL

(cd "$TGS_ROOT" && docker compose config --quiet) || fail 'TGS_COMPOSE_CONFIG_FAILED'
(cd "$GW_ROOT" && docker compose config --quiet) || fail 'GATEWAY_COMPOSE_CONFIG_FAILED'

if ! (cd "$TGS_ROOT" && docker compose build tgs > "$BACKUP/tgs-build.log" 2>&1); then fail 'TGS_BUILD_FAILED'; fi
out 'TGS_BUILD=PASS'
if ! (cd "$GW_ROOT" && docker compose build api worker > "$BACKUP/gateway-build.log" 2>&1); then fail 'GATEWAY_BUILD_FAILED'; fi
out 'GATEWAY_BUILD=PASS'

if ! (cd "$TGS_ROOT" && docker compose up -d --no-deps --force-recreate tgs > "$BACKUP/tgs-up.log" 2>&1); then fail 'TGS_RECREATE_FAILED'; fi
wait_http_200 'http://127.0.0.1:3000/health' || fail 'TGS_POST_HEALTH_FAILED'
TGS_ROUTE="$(route_code 'http://127.0.0.1:3000/internal/development/events')"
[ "$TGS_ROUTE" = '401' ] || fail "TGS_DEV_EVENT_ROUTE_UNEXPECTED=$TGS_ROUTE"
out 'TGS_RUNTIME=PASS'

if ! (cd "$GW_ROOT" && docker compose up -d --no-deps --force-recreate api worker > "$BACKUP/gateway-up.log" 2>&1); then fail 'GATEWAY_RECREATE_FAILED'; fi
wait_http_200 'http://127.0.0.1:7373/healthz' || fail 'GATEWAY_POST_HEALTH_FAILED'
GW_ROUTE="$(route_code 'http://127.0.0.1:7373/internal/events')"
[ "$GW_ROUTE" = '401' ] || fail "GATEWAY_INTERNAL_ROUTE_UNEXPECTED=$GW_ROUTE"

TGS_CONTAINER_ID="$(docker ps --filter 'label=com.docker.compose.project=TGserver' --filter 'label=com.docker.compose.service=tgs' --format '{{.ID}}' | head -n1)"
if [ -z "$TGS_CONTAINER_ID" ]; then
  TGS_CONTAINER_ID="$(docker ps --filter 'label=com.docker.compose.service=tgs' --format '{{.ID}}' | head -n1)"
fi
[ -n "$TGS_CONTAINER_ID" ] || fail 'TGS_CONTAINER_NOT_FOUND'
container_env_has "$TGS_CONTAINER_ID" TGS_DEVELOPMENT_EVENT_AUTHORIZATION || fail 'TGS_DEV_EVENT_AUTH_NOT_IN_CONTAINER'

GW_WORKER_ID="$(docker ps --filter 'label=com.docker.compose.project=webhook-gateway' --filter 'label=com.docker.compose.service=worker' --format '{{.ID}}' | head -n1)"
[ -n "$GW_WORKER_ID" ] || fail 'GATEWAY_WORKER_NOT_FOUND'
container_env_has "$GW_WORKER_ID" DEST_TGSERVER_DEVELOPMENT_EVENTS_URL || fail 'GATEWAY_DEV_EVENT_URL_NOT_IN_CONTAINER'
container_env_has "$GW_WORKER_ID" DEST_TGSERVER_DEVELOPMENT_EVENT_AUTHORIZATION || fail 'GATEWAY_DEV_EVENT_AUTH_NOT_IN_CONTAINER'
DEST_STATE="$(docker exec "$GW_WORKER_ID" node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync('/app/config/webhooks.json','utf8'));process.stdout.write(j.destinations.some(x=>x.id==='tgserver-development-events')?'PRESENT':'MISSING')" 2>/dev/null || true)"
[ "$DEST_STATE" = 'PRESENT' ] || fail 'GATEWAY_DESTINATION_MISSING'
out 'GATEWAY_RUNTIME=PASS'

[ "$(git -C "$TGS_ROOT" rev-parse HEAD)" = "$TGS_TARGET" ] || fail 'TGS_POST_HEAD_MISMATCH'
[ "$(git -C "$GW_ROOT" rev-parse HEAD)" = "$GW_TARGET" ] || fail 'GATEWAY_POST_HEAD_MISMATCH'
[ "$(sha256sum "$TGS_ROOT/.tgs-state/topics.json" | awk '{print $1}')" = "$TOPICS_SHA" ] || fail 'TOPICS_POST_DEPLOY_CHANGED'
[ "$(sha256sum "$TGS_ROOT/storage-registry.json" | awk '{print $1}')" = "$REGISTRY_SHA" ] || fail 'REGISTRY_POST_DEPLOY_CHANGED'
out 'RUNTIME_STATE_PRESERVED=PASS'

SESSION="canonical-live-$(date -u +%Y%m%dT%H%M%SZ)"
EVENT_FILE="$BACKUP/canonical-event.json"
OUTBOX="$BACKUP/devlog-outbox.sqlite"
python3 - "$TGS_ROOT" "$EVENT_FILE" "$SESSION" <<'PY'
import datetime, json, pathlib, sys
root=pathlib.Path(sys.argv[1]); event_file=pathlib.Path(sys.argv[2]); session=sys.argv[3]
sys.path.insert(0,str(root/'collector'))
import devlog_producer as p
event={
 'schema':p.SCHEMA,
 'occurred_at':datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z'),
 'source_surface':'runtime',
 'session_id':session,
 'sequence':1,
 'project':{'repository':'seigo-gace/TGserver','stream':'default'},
 'log_domain':'development',
 'event_type':'RUNTIME_VERIFY',
 'severity':'info',
 'summary':'Canonical Development Event live E2E after source currentization',
 'outcome':'PASS',
 'privacy':{'redacted':True},
}
event['event_id']=p.compute_event_id(event)
p.validate_event(event)
event_file.write_text(json.dumps(event,ensure_ascii=False,sort_keys=True)+'\n',encoding='utf-8')
event_file.chmod(0o600)
PY
EVENT_ID="$(python3 - "$EVENT_FILE" <<'PY'
import json,sys
print(json.load(open(sys.argv[1],encoding='utf-8'))['event_id'])
PY
)"
case "$EVENT_ID" in (*[!a-f0-9]*|'') fail 'EVENT_ID_INVALID';; esac
[ "${#EVENT_ID}" -eq 64 ] || fail 'EVENT_ID_LENGTH_INVALID'

GW_INTERNAL_TOKEN="$(read_env "$GW_ROOT/.env" INTERNAL_EVENT_API_TOKEN || true)"
[ -n "$GW_INTERNAL_TOKEN" ] || fail 'GATEWAY_INTERNAL_TOKEN_LOST'
PRODUCER_OUT="$(DEVLOG_GATEWAY_URL='http://127.0.0.1:7373/internal/events' DEVLOG_GATEWAY_TOKEN="$GW_INTERNAL_TOKEN" DEVLOG_GATEWAY_SOURCE_ID='gace-devlog-relay' python3 "$TGS_ROOT/collector/devlog_producer.py" --outbox "$OUTBOX" --input "$EVENT_FILE" 2>&1)" || fail 'DEVLOG_PRODUCER_SEND_FAILED'
printf '%s\n' "$PRODUCER_OUT" | grep -Fxq 'GATEWAY_DURABLE_ACCEPTED=1' || fail 'GATEWAY_DURABLE_RECEIPT_NOT_CONFIRMED'
out 'PRODUCER_GATEWAY_DURABLE=PASS'

sleep 3
SQL="SELECT (SELECT count(*) FROM events WHERE source_id='gace-devlog-relay' AND provider_event_id='$EVENT_ID')::text || '|' || (SELECT count(*) FROM deliveries d JOIN events e ON e.id=d.event_id WHERE e.source_id='gace-devlog-relay' AND e.provider_event_id='$EVENT_ID')::text || '|' || (SELECT count(*) FROM delivery_outbox o JOIN deliveries d ON d.id=o.delivery_id JOIN events e ON e.id=d.event_id WHERE e.source_id='gace-devlog-relay' AND e.provider_event_id='$EVENT_ID')::text || '|' || COALESCE((SELECT string_agg(DISTINCT d.status, ',') FROM deliveries d JOIN events e ON e.id=d.event_id WHERE e.source_id='gace-devlog-relay' AND e.provider_event_id='$EVENT_ID'),'NONE');"
DB_ROW="$(cd "$GW_ROOT" && printf '%s\n' "$SQL" | docker compose exec -T postgres sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At')" || fail 'GATEWAY_DB_READBACK_FAILED'
IFS='|' read -r EVENT_COUNT DELIVERY_COUNT OUTBOX_COUNT DELIVERY_STATUS <<< "$DB_ROW"
[ "$EVENT_COUNT" = '1' ] || fail "GATEWAY_EVENT_COUNT=$EVENT_COUNT"
[ "$DELIVERY_COUNT" = '1' ] || fail "GATEWAY_DELIVERY_COUNT=$DELIVERY_COUNT"
[ "$OUTBOX_COUNT" = '1' ] || fail "GATEWAY_OUTBOX_COUNT=$OUTBOX_COUNT"

out "CANONICAL_EVENT_ID=$EVENT_ID"
out "GATEWAY_EVENT_COUNT=$EVENT_COUNT"
out "GATEWAY_DELIVERY_COUNT=$DELIVERY_COUNT"
out "GATEWAY_OUTBOX_COUNT=$OUTBOX_COUNT"
out "GATEWAY_DELIVERY_STATUS=$DELIVERY_STATUS"
out "BACKUP_DIR=$BACKUP"
out 'SECRET_VALUE_EXPOSED=NO'
out 'VERIFY=CANONICAL_DEVLOG_ACTIVATION_GATEWAY_DURABLE_PASS'
out 'EXIT_CODE=0'
out "PROJECT_END=$PROJECT"
out '========== GACE_RESULT_END =========='
