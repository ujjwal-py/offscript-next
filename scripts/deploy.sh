#!/usr/bin/env bash
# Deploy an image tag that CI already pushed to the registry.
#
#   ./scripts/deploy.sh <tag>
#
# Runs on the host that holds the checkout. It does not touch git: the caller
# checks out the revision first, so this script always matches the compose
# files it is run with. Migrations are not run here either: `docker compose up`
# starts the one-shot `migrate` service and `app` waits for it to exit 0.
#
# What it does, in order:
#   1. backs up the database + uploads (skipped on the very first deploy)
#   2. pulls the app and migrator images for <tag>
#   3. restarts the stack with --no-build, so the local build cache is unused
#   4. waits for the app container to report healthy
#   5. on failure, restarts the previously deployed tag and exits non-zero
set -euo pipefail
cd "$(dirname "$0")/.."

REQUESTED_TAG=${1:-}
if [ -z "$REQUESTED_TAG" ]; then
  echo "usage: scripts/deploy.sh <tag>" >&2
  exit 1
fi

export TAG="$REQUESTED_TAG"
export IMAGE_PREFIX="${IMAGE_PREFIX:-ghcr.io/ujjwal-py/offscript-next}"
COMPOSE=(docker compose -f compose.yaml -f compose.prod.yaml)
STATE_FILE=.deployed-tag
PREVIOUS_TAG=$(cat "$STATE_FILE" 2>/dev/null || true)

say() { printf '\n== %s\n' "$*"; }

say "Deploying $REQUESTED_TAG (from $IMAGE_PREFIX)"

if "${COMPOSE[@]}" ps --status running --format '{{.Service}}' | grep -qx app; then
  say "Backing up before deploy"
  # A broken backup should not block a deploy, but it must be visible.
  ./scripts/backup.sh || echo "warning: backup failed, continuing with the deploy" >&2
else
  say "No running app yet (first deploy) - skipping backup"
fi

say "Pulling images"
"${COMPOSE[@]}" pull app migrate

say "Starting the stack (migrate runs before app)"
"${COMPOSE[@]}" up -d --no-build --remove-orphans

say "Waiting for the app to become healthy"
app_container=$("${COMPOSE[@]}" ps -q app)
status=unknown
for _ in $(seq 1 45); do
  status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$app_container" 2>/dev/null || echo missing)
  [ "$status" = "healthy" ] && break
  [ "$status" = "exited" ] && break
  sleep 2
done

if [ "$status" != "healthy" ]; then
  echo "::error::app did not become healthy (last status: $status)" >&2
  "${COMPOSE[@]}" logs --tail 50 app >&2 || true

  if [ -n "$PREVIOUS_TAG" ] && [ "$PREVIOUS_TAG" != "$REQUESTED_TAG" ]; then
    say "Rolling back to $PREVIOUS_TAG"
    TAG="$PREVIOUS_TAG" "${COMPOSE[@]}" up -d --no-build
    echo "rolled back to $PREVIOUS_TAG; deploy of $REQUESTED_TAG failed" >&2
  else
    echo "no previous release to roll back to" >&2
  fi
  exit 1
fi

printf '%s\n' "$REQUESTED_TAG" > "$STATE_FILE"
say "Deployed $REQUESTED_TAG"
"${COMPOSE[@]}" ps

# Dangling layers only: tagged images (including the previous release) are
# kept so a rollback never has to download anything.
docker image prune -f > /dev/null
