#!/usr/bin/env bash
# Pipeline deploy for the zoto-sites stack: exact commit, in-container file sync only.
# Never runs docker build, compose build, or compose up --build (no container recreate).
#
# Usage (on the droplet): scripts/deploy-sites.sh [--dry-run] <full-commit-sha>
#
# For each service whose source changed: backup in-container app files, docker cp updates,
# write COMMIT_SHA, restart or nginx reload, health-check, rollback backup on failure.
#
# botz-mcp and swarm deploy separately (scripts/deploy-backend.sh).
set -euo pipefail

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
  shift
fi

SHA="${1:?usage: deploy-sites.sh [--dry-run] <commit-sha>}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "deploy: expected a full 40-char commit sha" >&2; exit 2; }

SCRIPTS_DIR="${DEPLOY_SCRIPTS_DIR:-$(cd "$(dirname "$0")" && pwd)}"
ROOT="${DEPLOY_ROOT:-$(cd "$SCRIPTS_DIR/.." && pwd)}"
OWNER="$(stat -c %U "$ROOT")"
LOCK=/var/lock/zoto-sites-deploy.lock
LOG_DIR=/var/log/zoto-sites-deploy
SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo -n"
export DEPLOY_ROOT="$ROOT"
export DEPLOY_SUDO="${SUDO}"
export DEPLOY_OLD_SHA=""

SERVICES=(botz nginx today discord studio analysis auth)
STUDIO_SRC="$ROOT/backends/grok-agent-studio"
STUDIO_NEXT="$STUDIO_SRC.next"
STUDIO_REPO="${STUDIO_REPO:-git@github.com:zotoio/grok-agent-studio.git}"
ANALYSIS_SRC="$ROOT/backends/model-analysis-tools"
ANALYSIS_NEXT="$ANALYSIS_SRC.next"
ANALYSIS_REPO="${ANALYSIS_REPO:-git@github.com:zotoio/model-analysis-tools.git}"

log() { echo "deploy: $*"; }
g() { $SUDO -u "$OWNER" git -C "$ROOT" "$@"; }
# shellcheck source=compose-stack.sh
source "$ROOT/scripts/compose-stack.sh"
dc() { zoto_compose_init "$ROOT"; (cd "$ROOT" && $SUDO docker compose -p zoto-sites "${COMPOSE_FILE_ARGS[@]}" "$@"); }

in_container() {
  local svc=$1 commit=$2
  local extra=()
  [[ $DRY_RUN -eq 1 ]] && extra+=(--dry-run)
  export DEPLOY_OLD_SHA="${PREV:-}"
  DEPLOY_ROOT="$ROOT" DEPLOY_SUDO="$SUDO" DEPLOY_OLD_SHA="$PREV" \
    python3 "$SCRIPTS_DIR/deploy-in-container.py" "${extra[@]}" "$svc" "$commit"
}

$SUDO touch "$LOCK"; $SUDO chmod 666 "$LOCK"
exec 9>"$LOCK"
flock -w 600 9 || { echo "deploy: another deploy holds the lock" >&2; exit 3; }

$SUDO mkdir -p "$LOG_DIR"
PREV="$(g rev-parse HEAD)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
log "${PREV:0:12} -> ${SHA:0:12} ($STAMP) in-container deploy (dry_run=$DRY_RUN)"

[ -z "$(g status --porcelain --untracked-files=no)" ] || {
  echo "deploy: checkout has local edits to tracked files; refusing" >&2
  g status --short --untracked-files=no >&2
  exit 4
}

compose_volume_snapshot_unchanged() {
  # Compare compose files in git instead of a second `docker compose config` on the droplet.
  local diff
  set +e
  diff="$(g diff -U0 "$PREV" "$SHA" -- docker-compose.yml compose/projects/ 2>/dev/null)"
  set -e
  if [ -z "$diff" ]; then
    return 0
  fi
  if printf '%s' "$diff" | grep -E '^[+-].*volumes:' >/dev/null; then
    return 1
  fi
  return 0
}

g fetch --quiet origin main
g fetch --quiet origin "$SHA" 2>/dev/null || true
g merge-base --is-ancestor "$SHA" origin/main || { echo "deploy: $SHA is not on origin/main" >&2; exit 5; }
g rev-parse --verify "$SHA^{commit}" >/dev/null || {
  echo "deploy: cannot resolve commit $SHA after fetch" >&2
  exit 5
}

UNTRACKED_BACKUP="/tmp/zoto-sites-untracked-overwrite-$STAMP"
restore_untracked_overwrites() {
  [ -d "$UNTRACKED_BACKUP" ] || return 0
  while IFS= read -r -d '' f; do
    $SUDO -u "$OWNER" mkdir -p "$ROOT/$(dirname "$f")"
    $SUDO -u "$OWNER" cp -a "$UNTRACKED_BACKUP/$f" "$ROOT/$f"
  done < <($SUDO -u "$OWNER" find "$UNTRACKED_BACKUP" -type f -printf '%P\0')
}
clear_untracked_overwrites() {
  local diff_out rc
  set +e
  diff_out="$(g diff -z --name-only --diff-filter=A "$PREV" "$SHA" 2>/dev/null)"
  rc=$?
  set -e
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ]; then
    log "warning: untracked preflight diff unavailable (git exit $rc); continuing"
    diff_out=""
  fi
  while IFS= read -r -d '' f; do
    [ -n "$f" ] || continue
    if [ -e "$ROOT/$f" ] || [ -L "$ROOT/$f" ]; then
      $SUDO -u "$OWNER" mkdir -p "$UNTRACKED_BACKUP/$(dirname "$f")"
      $SUDO -u "$OWNER" mv "$ROOT/$f" "$UNTRACKED_BACKUP/$f"
      log "moved untracked $f aside for checkout"
    fi
  done <<<"$diff_out"
}
if [[ $DRY_RUN -eq 0 ]]; then
  log "checking untracked paths that ${SHA:0:12} will write"
  clear_untracked_overwrites || log "warning: untracked preflight incomplete"
  log "untracked preflight done"
else
  log "dry-run: skipping untracked file moves"
fi

if [[ $DRY_RUN -eq 1 ]]; then
  log "dry-run: would fast-forward to ${SHA:0:12} (skipping git merge)"
else
  CUR_HEAD="$(g rev-parse HEAD)"
  if [ "$CUR_HEAD" = "$SHA" ]; then
    log "checkout already at ${SHA:0:12}"
  elif g merge-base --is-ancestor "$CUR_HEAD" "$SHA"; then
    log "fast-forward checkout ${CUR_HEAD:0:12} -> ${SHA:0:12}"
    g reset --hard "$SHA"
  else
    restore_untracked_overwrites
    echo "deploy: refusing non-fast-forward ${CUR_HEAD:0:12} -> ${SHA:0:12}" >&2
    g status --short --untracked-files=no >&2 || true
    exit 7
  fi
  log "checkout at $(g rev-parse --short HEAD) after sync"
fi

log "checking compose volume config in git diff"
if ! compose_volume_snapshot_unchanged; then
  echo "deploy: service volume config changed; refusing (manual image rebuild needs Andrew's approval)" >&2
  if [[ $DRY_RUN -eq 0 ]]; then
    g reset --quiet --keep "$PREV"
    restore_untracked_overwrites
  fi
  exit 6
fi

needs_manual_rebuild() {
  echo "deploy: $* — manual image rebuild needs Andrew's approval" >&2
  if [[ $DRY_RUN -eq 0 ]]; then
    g reset --quiet --keep "$PREV"
    restore_untracked_overwrites
  fi
  exit 8
}

while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  needs_manual_rebuild "$line"
done < <({ g diff --name-only "$PREV" "$SHA" 2>/dev/null || true; } | grep -E '(^Dockerfile$|/Dockerfile$|yarn\.lock|package-lock\.json|pnpm-lock\.yaml|\.dockerignore$)' || true)

COMPOSE_CHANGED=$(g diff --name-only "$PREV" "$SHA" -- 'compose/projects/*.yml' 'docker-compose.yml' 2>/dev/null || true)
if [ -n "$COMPOSE_CHANGED" ]; then
  needs_manual_rebuild "compose definition changed: $COMPOSE_CHANGED"
fi

health() {
  local ok=0 c code
  local checks=(botz.ai/ botz.ai/archive/index botz.ai/archive/latest studio.botz.ai/api/health analysis.botz.ai/health auth.botz.ai/health today.zoto.io/api/health)
  for _ in $(seq 1 30); do
    ok=1
    for c in "${checks[@]}"; do
      code="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 --resolve "${c%%/*}:443:127.0.0.1" "https://$c" || true)"
      [ "$code" = 200 ] || { ok=0; break; }
    done
    if [ $ok = 1 ]; then
      [ "$($SUDO docker inspect -f '{{.State.Running}}' discord 2>/dev/null)" = true ] || { ok=0; c=discord; code="not running"; }
    fi
    if [ $ok = 1 ]; then
      "$ROOT/scripts/check-direct-tls.sh" 127.0.0.1:443 || { ok=0; c=d20.zoto.io; code="certificate"; }
    fi
    [ $ok = 1 ] && { log "health ok"; return 0; }
    sleep 6
  done
  echo "deploy: health failed ($c -> $code)" >&2
  return 1
}

rollback_git() {
  echo "deploy: rolling back git to ${PREV:0:12}" >&2
  g reset --quiet --keep "$PREV"
  restore_untracked_overwrites
}

remote_main_sha() {
  local remote=$1
  $SUDO -u "$OWNER" env GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15' \
    timeout 60 git ls-remote "$remote" refs/heads/main 2>/dev/null | awk '{print $1}'
}

sync_external_repo() {
  local name=$1 host_path=$2 remote=$3 target_sha=$4
  if [ ! -d "$host_path/.git" ]; then
    log "$name: seeding git checkout at $host_path"
    if [ -e "$host_path" ] || [ -L "$host_path" ]; then
      if ! $SUDO rm -rf "$host_path"; then
        log "warning: cannot remove existing $host_path to seed git; skip $name host checkout sync"
        return 1
      fi
    fi
    if ! $SUDO -u "$OWNER" env GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15' \
      timeout 300 git clone --quiet --depth 50 "$remote" "$host_path"; then
      log "warning: git clone $remote into $host_path failed"
      return 1
    fi
  fi
  $SUDO -u "$OWNER" env GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15' \
    git -C "$host_path" fetch --quiet origin "$target_sha" 2>/dev/null \
    || $SUDO -u "$OWNER" env GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15' \
      git -C "$host_path" fetch --quiet --depth 50 origin main
}

log "planning in-container service updates"
# Services touched by this zoto-sites revision
PLAN=()
PLAN_ERR="$(mktemp)"
set +e
DEPLOY_ROOT="$ROOT" python3 "$SCRIPTS_DIR/deploy-plan.py" "$PREV" "$SHA" 2>"$PLAN_ERR" | mapfile -t PLAN
rc=${PIPESTATUS[0]}
set -e
if [ "$rc" -ne 0 ]; then
  cat "$PLAN_ERR" >&2 || true
  if [ "$rc" -eq 10 ]; then
    needs_manual_rebuild "deploy-plan reported blocked paths"
  fi
  echo "deploy: deploy-plan.py failed (exit $rc)" >&2
  exit "$rc"
fi
if [ -s "$PLAN_ERR" ]; then
  cat "$PLAN_ERR" >&2
fi
rm -f "$PLAN_ERR"

PURGE_NGINX=0
for s in "${PLAN[@]}"; do
  [[ "$s" == nginx ]] && PURGE_NGINX=1
done

FAILED=0
for s in "${PLAN[@]}"; do
  case "$s" in
    studio|analysis)
      ext_sha=""
      if [ "$s" = studio ]; then
        if [ -f "$STUDIO_NEXT/COMMIT_SHA" ]; then
          ext_sha="$(cat "$STUDIO_NEXT/COMMIT_SHA")"
        elif remote_main_sha="$(remote_main_sha "$STUDIO_REPO")" && [ -n "$remote_main_sha" ]; then
          ext_sha="$remote_main_sha"
        else
          ext_sha="$(cat "$STUDIO_SRC/COMMIT_SHA" 2>/dev/null || echo "$SHA")"
        fi
        sync_external_repo studio "$STUDIO_SRC" "$STUDIO_REPO" "$ext_sha" || FAILED=1
        log "studio: deploy target ${ext_sha:0:12}"
        in_container studio "$ext_sha" || FAILED=1
      else
        if [ -f "$ANALYSIS_NEXT/COMMIT_SHA" ]; then
          ext_sha="$(cat "$ANALYSIS_NEXT/COMMIT_SHA")"
        elif remote_main_sha="$(remote_main_sha "$ANALYSIS_REPO")" && [ -n "$remote_main_sha" ]; then
          ext_sha="$remote_main_sha"
        else
          ext_sha="$(cat "$ANALYSIS_SRC/COMMIT_SHA" 2>/dev/null || echo "$SHA")"
        fi
        sync_external_repo analysis "$ANALYSIS_SRC" "$ANALYSIS_REPO" "$ext_sha" || FAILED=1
        in_container analysis "$ext_sha" || FAILED=1
      fi
      ;;
    *)
      in_container "$s" "$SHA" || FAILED=1
      ;;
  esac
done

# Studio/analysis when zoto-sites did not change their prefixes but external main moved
for pair in studio:"$STUDIO_SRC":"$STUDIO_REPO" analysis:"$ANALYSIS_SRC":"$ANALYSIS_REPO"; do
  name="${pair%%:*}"
  rest="${pair#*:}"
  host="${rest%%:*}"
  remote="${rest#*:}"
  if printf '%s\n' "${PLAN[@]}" | grep -qx "$name"; then
    continue
  fi
  if ! $SUDO docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null | grep -q true; then
    log "skip: no running container for $name"
    continue
  fi
  set +e
  ext_sha="$($SUDO -u "$OWNER" env GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15' \
    timeout 60 git ls-remote "$remote" refs/heads/main 2>/dev/null | awk '{print $1}')"
  set -e
  [ -n "$ext_sha" ] || { log "skip: $name remote $remote not readable"; continue; }
  cur="$($SUDO docker exec "$name" cat "/app/COMMIT_SHA" 2>/dev/null || true)"
  if [ -z "$cur" ]; then
    log "skip: $name has no in-container COMMIT_SHA (needs approved image seed)"
    continue
  fi
  if [ "$cur" = "$ext_sha" ]; then
    continue
  fi
  log "$name: external main ${ext_sha:0:12} ahead of container ${cur:0:12}"
  if ! sync_external_repo "$name" "$host" "$remote" "$ext_sha"; then
    log "warning: $name host checkout sync failed; skip in-container update"
    continue
  fi
  in_container "$name" "$ext_sha" || FAILED=1
done

if [ "$FAILED" -ne 0 ]; then
  rollback_git
  exit 1
fi

if [[ $DRY_RUN -eq 1 ]]; then
  log "dry-run complete; no health check or purge"
  exit 0
fi

if [ ${#PLAN[@]} -eq 0 ]; then
  log "no in-repo service files changed; skipping health gate for script-only deploy"
  echo "$STAMP ${PREV} -> ${SHA} in-container ok plan=none" | $SUDO tee -a "$LOG_DIR/receipts.log" >/dev/null
  log "deployed ${SHA:0:12} (no runtime service updates)"
  exit 0
fi

health || { rollback_git; exit 1; }
$SUDO docker exec nginx nginx -t >/dev/null 2>&1 || { rollback_git; exit 1; }

if [ "$PURGE_NGINX" -eq 1 ]; then
  bash "$ROOT/scripts/deploy-purge-cloudflare.sh" "https://botz.ai/ https://botz.ai/index.html" || true
fi

echo "$STAMP ${PREV} -> ${SHA} in-container ok plan=${PLAN[*]}" | $SUDO tee -a "$LOG_DIR/receipts.log" >/dev/null
log "deployed ${SHA:0:12} in-container (services: ${PLAN[*]:-none})"