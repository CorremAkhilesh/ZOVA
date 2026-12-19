#!/usr/bin/env bash
# CI only: runs the REAL host Nginx site file (deploy/nginx/teamchat.corremadvisory.com.conf) in an
# nginx:1.24 container (Ubuntu 24.04's version) in front of the running stack, with a self-signed
# certificate where certbot's would be, and checks TLS + HTTP/2, headers, cache rules, the proxy
# routes and the WebSocket upgrade. Needs the stack from prod-smoke.sh. sudo bash deploy/ci/nginx-smoke.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
fail() { echo "::error title=Host Nginx::$*"; docker logs zuvo-host-nginx 2>&1 | tail -n 30 || true; exit 1; }
# shellcheck source=deploy/ci/host-nginx.sh
. deploy/ci/host-nginx.sh
start_host_nginx || fail "nginx -t failed"

header() { c -H 'Accept-Encoding: gzip' -o /dev/null -D - "https://$HOST$1" | tr -d '\r' | grep -i "^$2:" | sed -n 1p | cut -d' ' -f2-; }

[ "$(c -o /dev/null -w '%{http_version}' "https://$HOST/")" = 2 ] || fail "HTTP/2 is not served"
[ "$(c -o /dev/null -w '%{http_code}' "http://$HOST/chats")" = 301 ] || fail "http must redirect to https"
c "https://$HOST/chats" | grep >/dev/null '<div id="root">' || fail "the app shell did not load through Nginx"
header / content-security-policy | grep >/dev/null "script-src 'self'" || fail "no CSP on the app"
header / strict-transport-security | grep >/dev/null max-age || fail "no HSTS on the app"
[ "$(header / cache-control)" = no-cache ] || fail "the shell must be no-cache"
[ "$(header /sw.js cache-control)" = no-cache ] || fail "sw.js must be no-cache"
asset="$(c "https://$HOST/" | grep -oE '/assets/[^"]+\.js' | sed -n 1p)"
[ -n "$asset" ] || fail "no hashed asset in index.html"
header "$asset" cache-control | grep >/dev/null immutable || fail "hashed assets must be immutable"
header "$asset" content-encoding | grep >/dev/null gzip || [ "$(c -o /dev/null -w '%{size_download}' -H 'Accept-Encoding: gzip' "https://$HOST$asset")" -lt 1024 ] \
  || fail "JavaScript is not gzipped"
[ "$(c -o /dev/null -w '%{http_code}' "https://$HOST/v1/ready")" = 200 ] || fail "/v1/ready through Nginx"
csp_count="$(c -o /dev/null -D - "https://$HOST/v1/ready" | grep -ci '^content-security-policy:')"
[ "$csp_count" = 1 ] || fail "the API must get exactly one CSP (its own), got $csp_count"
[ "$(c -o /dev/null -w '%{http_code}' "https://$HOST/v1/test/outbox/latest")" = 404 ] || fail "test routes reachable"
# Starting an upload must reach the API (401 without a session), never an Nginx redirect.
start="$(c -o /dev/null -w '%{http_code} %{redirect_url}' -X POST -H 'content-type: application/json' -d '{}' "https://$HOST/v1/uploads")"
[ "${start%% *}" = 401 ] || fail "POST /v1/uploads must reach the API (got $start)"
# WebSocket upgrade through Nginx (Engine.IO answers 101 before any sign-in check).
upgrade="$(c --http1.1 --max-time 3 -o /dev/null -w '%{http_code}' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H "Sec-WebSocket-Key: $(openssl rand -base64 16)" -H "Origin: https://$HOST" \
  "https://$HOST/socket.io/?EIO=4&transport=websocket" || true)"
[ "$upgrade" = 101 ] || fail "the WebSocket upgrade did not pass Nginx (got $upgrade)"
echo "--- the route check used after every deploy (deploy.yml) passes on this site file"
CURL_EXTRA="--resolve $HOST:443:127.0.0.1 -k" bash deploy/ci/live-routes.sh "https://$HOST" \
  || fail "deploy/ci/live-routes.sh fails on the repo's site file"
echo "--- ...and catches the Nov 2026 drift (location /v1/uploads/ answering POST /v1/uploads with a 301)"
stale="$(mktemp --suffix=.conf)"
sed 's#location /v1/uploads {#location /v1/uploads/ {#' "deploy/nginx/$HOST.conf" > "$stale"
chmod a+r "$stale"
grep -q 'location /v1/uploads/ {' "$stale" || fail "could not make the stale site file"
start_host_nginx "$stale" || fail "nginx -t failed on the stale site file"
if CURL_EXTRA="--resolve $HOST:443:127.0.0.1 -k" bash deploy/ci/live-routes.sh "https://$HOST" > /tmp/zuvo-stale.log; then
  cat /tmp/zuvo-stale.log
  fail "live-routes.sh did not notice a stale site file"
fi
grep 'FAIL POST /v1/uploads' /tmp/zuvo-stale.log || fail "live-routes.sh failed, but not on POST /v1/uploads"
stop_host_nginx
echo "host Nginx OK: HTTP/2, headers, cache rules, /v1, /socket.io"
