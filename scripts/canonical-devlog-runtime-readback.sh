#!/usr/bin/env bash
set -u
set -o pipefail

PROJECT='G-ACE Development Platform'
EXPECTED_TGS='332dd43c9c7a047292fcb90d6ad926befb664bea'
EXPECTED_GATEWAY='1041c24ab08795a7d94d5fd69714a0be137cf2f9'
container_for_service() {
  docker ps --filter "label=com.docker.compose.service=$1" --format '{{.ID}}' 2>/dev/null | head -n1
}

exists_container() {
  [ -n "$1" ] && docker inspect "$1" >/dev/null 2>&1
}

working_dir() {
  if ! exists_container "$1"; then printf 'UNKNOWN'; return 0; fi
  docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$1" 2>/dev/null || printf 'UNKNOWN'
}

git_value() {
  root="$1"; mode="$2"
  if [ -z "$root" ] || [ "$root" = 'UNKNOWN' ] || [ ! -d "$root/.git" ]; then printf 'NOT_PRESENT'; return 0; fi
  case "$mode" in
    head) git -C "$root" rev-parse HEAD 2>/dev/null || printf 'UNKNOWN' ;;
    branch) git -C "$root" branch --show-current 2>/dev/null | head -n1 ;;
    dirty) if [ -n "$(git -C "$root" status --porcelain --untracked-files=no 2>/dev/null)" ]; then printf 'YES'; else printf 'NO'; fi ;;
  esac
}

container_state() {
  if ! exists_container "$1"; then printf 'NOT_PRESENT'; return 0; fi
  docker inspect -f '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}NONE{{end}}' "$1" 2>/dev/null || printf 'UNKNOWN'
}

container_image() {
  if ! exists_container "$1"; then printf 'NOT_PRESENT'; return 0; fi
  docker inspect -f '{{.Config.Image}}' "$1" 2>/dev/null || printf 'UNKNOWN'
}

env_state() {
  id="$1"; key="$2"
  if ! exists_container "$id"; then printf 'CONTAINER_NOT_PRESENT'; return 0; fi
  if docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" 2>/dev/null | awk -v k="$key" 'index($0,k "=")==1 && length($0)>length(k)+1 {found=1} END{exit found?0:1}'; then
    printf 'CONFIGURED'
  else
    printf 'MISSING'
  fi
}

http_code() {
  url="$1"
  if ! command -v curl >/dev/null 2>&1; then printf 'CURL_MISSING'; return 0; fi
  code="$(curl -sS -o /dev/null --max-time 5 -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data '{}' "$url" 2>/dev/null)" || code='NETWORK_ERROR'
  printf '%s' "$code"
}

printf '%s\n' '========== GACE_RESULT_BEGIN =========='
printf 'PROJECT=%s\n' "$PROJECT"
printf 'ACTION=CANONICAL_DEVLOG_RUNTIME_READBACK\n'

TGS_CONTAINER="$(container_for_service tgs)"
GW_API="$(container_for_service api)"
GW_WORKER="$(container_for_service worker)"

tgs_root="$(working_dir "$TGS_CONTAINER")"
gw_root="$(working_dir "$GW_WORKER")"
tgs_head="$(git_value "$tgs_root" head)"
gw_head="$(git_value "$gw_root" head)"

printf 'TGS_CONTAINER=%s\n' "$(exists_container "$TGS_CONTAINER" && echo PRESENT || echo MISSING)"
printf 'TGS_ROOT=%s\n' "$tgs_root"
printf 'TGS_CHECKOUT_HEAD=%s\n' "$tgs_head"
printf 'TGS_EXPECTED_MAIN=%s\n' "$EXPECTED_TGS"
printf 'TGS_HEAD_MATCH=%s\n' "$([ "$tgs_head" = "$EXPECTED_TGS" ] && echo YES || echo NO)"
printf 'TGS_BRANCH=%s\n' "$(git_value "$tgs_root" branch)"
printf 'TGS_TRACKED_DIRTY=%s\n' "$(git_value "$tgs_root" dirty)"
printf 'TGS_STATE=%s\n' "$(container_state "$TGS_CONTAINER")"
printf 'TGS_IMAGE=%s\n' "$(container_image "$TGS_CONTAINER")"
printf 'TGS_DEV_EVENT_AUTH=%s\n' "$(env_state "$TGS_CONTAINER" TGS_DEVELOPMENT_EVENT_AUTHORIZATION)"
printf 'TGS_DEV_EVENT_ROUTE_HTTP=%s\n' "$(http_code http://127.0.0.1:3000/internal/development/events)"

printf 'GATEWAY_API_CONTAINER=%s\n' "$(exists_container "$GW_API" && echo PRESENT || echo MISSING)"
printf 'GATEWAY_WORKER_CONTAINER=%s\n' "$(exists_container "$GW_WORKER" && echo PRESENT || echo MISSING)"
printf 'GATEWAY_ROOT=%s\n' "$gw_root"
printf 'GATEWAY_CHECKOUT_HEAD=%s\n' "$gw_head"
printf 'GATEWAY_EXPECTED_MAIN=%s\n' "$EXPECTED_GATEWAY"
printf 'GATEWAY_HEAD_MATCH=%s\n' "$([ "$gw_head" = "$EXPECTED_GATEWAY" ] && echo YES || echo NO)"
printf 'GATEWAY_BRANCH=%s\n' "$(git_value "$gw_root" branch)"
printf 'GATEWAY_TRACKED_DIRTY=%s\n' "$(git_value "$gw_root" dirty)"
printf 'GATEWAY_API_STATE=%s\n' "$(container_state "$GW_API")"
printf 'GATEWAY_WORKER_STATE=%s\n' "$(container_state "$GW_WORKER")"
printf 'GATEWAY_API_IMAGE=%s\n' "$(container_image "$GW_API")"
printf 'GATEWAY_WORKER_IMAGE=%s\n' "$(container_image "$GW_WORKER")"
printf 'GATEWAY_INTERNAL_API_TOKEN=%s\n' "$(env_state "$GW_API" INTERNAL_EVENT_API_TOKEN)"
printf 'GATEWAY_DEV_EVENT_URL=%s\n' "$(env_state "$GW_WORKER" DEST_TGSERVER_DEVELOPMENT_EVENTS_URL)"
printf 'GATEWAY_DEV_EVENT_AUTH=%s\n' "$(env_state "$GW_WORKER" DEST_TGSERVER_DEVELOPMENT_EVENT_AUTHORIZATION)"
printf 'GATEWAY_CF_ACCESS_ID=%s\n' "$(env_state "$GW_WORKER" DEST_TGSERVER_ZERO_CF_ACCESS_CLIENT_ID)"
printf 'GATEWAY_CF_ACCESS_SECRET=%s\n' "$(env_state "$GW_WORKER" DEST_TGSERVER_ZERO_CF_ACCESS_CLIENT_SECRET)"
printf 'GATEWAY_INTERNAL_ROUTE_HTTP=%s\n' "$(http_code http://127.0.0.1:7373/internal/events)"

if exists_container "$GW_WORKER" && docker exec "$GW_WORKER" grep -q '"'"'"id"'"': "'"'"tgserver-development-events"'"'"' /app/config/webhooks.json 2>/dev/null; then
  destination_state='PRESENT'
elif exists_container "$GW_WORKER"; then
  destination_state='MISSING_OR_NOT_VERIFIED'
else
  destination_state='CONTAINER_NOT_PRESENT'
fi
printf 'GATEWAY_DEV_EVENT_DESTINATION=%s\n' "$destination_state"
printf 'SECRET_VALUE_EXPOSED=NO\n'
printf 'MUTATION_PERFORMED=NO\n'
printf 'VERIFY=CANONICAL_DEVLOG_RUNTIME_READBACK_COMPLETE\n'
printf 'EXIT_CODE=0\n'
printf 'ERROR=NONE\n'
printf 'PROJECT_END=%s\n' "$PROJECT"
printf '%s\n' '========== GACE_RESULT_END =========='
