#!/usr/bin/env bash
# Create the private GitHub repo (if missing) and push this source tree.
#
#   GITHUB_TOKEN=ghp_xxx ./scripts/publish-github.sh
#   TOKEN_FILE=/tmp/gh_token ./scripts/publish-github.sh
#   OWNER=someone REPO=other-name ./scripts/publish-github.sh
#
# The token is never written to .git/config or to the shell history of this script.
set -euo pipefail

OWNER="${OWNER:-yuvarajsahu76}"
REPO="${REPO:-trade-gorilla}"
DESCRIPTION="${DESCRIPTION:-Trade Gorilla - crypto spot paper-trading simulator on live Binance market data (educational, virtual funds only)}"

if [[ -z "${GITHUB_TOKEN:-}" ]]; then
  TOKEN_FILE="${TOKEN_FILE:-/tmp/gh_token}"
  if [[ -r "$TOKEN_FILE" ]]; then
    GITHUB_TOKEN="$(tr -d '\r\n' < "$TOKEN_FILE")"
  else
    echo "No token: set GITHUB_TOKEN or TOKEN_FILE" >&2
    exit 1
  fi
fi

api() {
  curl -sS -H "Authorization: Bearer ${GITHUB_TOKEN}" \
       -H "Accept: application/vnd.github+json" \
       -H "X-GitHub-Api-Version: 2022-11-28" "$@"
}

echo "==> checking token"
LOGIN="$(api https://api.github.com/user | sed -n 's/.*"login": *"\([^"]*\)".*/\1/p' | head -1)"
if [[ -z "$LOGIN" ]]; then
  echo "Token was rejected by GitHub." >&2
  exit 1
fi
echo "    authenticated as ${LOGIN}"

echo "==> ensuring repo ${OWNER}/${REPO} exists (private)"
STATUS="$(api -o /dev/null -w '%{http_code}' "https://api.github.com/repos/${OWNER}/${REPO}")"
if [[ "$STATUS" == "404" ]]; then
  api -X POST https://api.github.com/user/repos \
      -d "{\"name\":\"${REPO}\",\"private\":true,\"description\":\"${DESCRIPTION}\",\"has_issues\":true,\"has_wiki\":false}" \
      -o /dev/null -w '    created (%{http_code})\n'
elif [[ "$STATUS" == "200" ]]; then
  echo "    already exists"
else
  echo "    unexpected status ${STATUS}" >&2
  exit 1
fi

echo "==> pushing main"
git remote remove origin 2>/dev/null || true
git remote add origin "https://x-access-token:${GITHUB_TOKEN}@github.com/${OWNER}/${REPO}.git"
git push -u origin main
# Strip the token back out of the remote URL.
git remote set-url origin "https://github.com/${OWNER}/${REPO}.git"

echo "==> done: https://github.com/${OWNER}/${REPO}"
