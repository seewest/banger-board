#!/usr/bin/env bash
# Puts the site on the server (seework-vps) and makes sure its web container is running.
# Run from this folder:  ./deploy.sh
#
#   bangerboard.party        the guest page (what the QR code opens)
#   host.bangerboard.party   the host screen (behind the host PIN)
#
# The host address is only switched on once its DNS record points at the server, so the
# script is safe to run before the record exists: run it again afterwards.
set -euo pipefail

SERVER=seework-vps
SITE_DIR=/srv/banger-board            # the pages (mounted read-only into the container)
CONF_DIR=/srv/banger-board-conf       # nginx settings
NAME=banger-board
DOMAIN=bangerboard.party
HOST_DOMAIN=host.$DOMAIN

cd "$(dirname "$0")"

# Is the host address pointing at the same server as the main one yet?
lookup() { dig +short A "$1" @1.1.1.1 | tail -n1; }
MAIN_IP=$(lookup "$DOMAIN")
HOST_READY=no
if [ -n "$MAIN_IP" ] && [ "$(lookup "$HOST_DOMAIN")" = "$MAIN_IP" ]; then HOST_READY=yes; fi

ssh -o BatchMode=yes "$SERVER" "mkdir -p $SITE_DIR $CONF_DIR"

rsync -az --delete -e 'ssh -o BatchMode=yes' \
  index.html host.html style.css common.js guest.js host.js config.js favicon.svg vendor \
  "$SERVER:$SITE_DIR/"

ssh -o BatchMode=yes "$SERVER" NAME="$NAME" DOMAIN="$DOMAIN" HOST_DOMAIN="$HOST_DOMAIN" HOST_READY="$HOST_READY" \
  SITE_DIR="$SITE_DIR" CONF_DIR="$CONF_DIR" bash -s <<'REMOTE'
set -euo pipefail
chmod -R a+rX "$SITE_DIR"

# Once the host address works, the old /host link on the main address forwards to it.
HOST_FORWARD=""
if [ "$HOST_READY" = yes ]; then
  HOST_FORWARD="location = /host { return 302 https://$HOST_DOMAIN/; }
  location = /host.html { return 302 https://$HOST_DOMAIN/; }"
fi

# Browsers always check for a newer version. /host works as well as /host.html.
cat > "$CONF_DIR/default.conf" <<NGINX
# $HOST_DOMAIN: the host screen is the front page.
server {
  listen 80;
  server_name $HOST_DOMAIN;
  root /usr/share/nginx/html;
  location = / {
    try_files /host.html =404;
    add_header Cache-Control "no-cache";
  }
  location = /index.html { return 302 https://$DOMAIN/; }
  location = /host { return 302 https://$HOST_DOMAIN/; }
  location = /host.html { return 302 https://$HOST_DOMAIN/; }
  location / {
    try_files \$uri \$uri.html \$uri/ =404;
    add_header Cache-Control "no-cache";
  }
}

# $DOMAIN: the guest page.
server {
  listen 80 default_server;
  server_name _;
  root /usr/share/nginx/html;
  index index.html;
  $HOST_FORWARD
  location / {
    try_files \$uri \$uri.html \$uri/ =404;
    add_header Cache-Control "no-cache";
  }
}
NGINX

WWW_ESCAPED="www\\.${DOMAIN//./\\.}"
HTTP_RULE="Host(\`$DOMAIN\`) || Host(\`www.$DOMAIN\`)"
LABELS=(
  "traefik.enable=true"
  "traefik.docker.network=coolify"
  "traefik.http.services.$NAME.loadbalancer.server.port=80"
  "traefik.http.routers.$NAME.entryPoints=https"
  "traefik.http.routers.$NAME.rule=Host(\`$DOMAIN\`) || Host(\`www.$DOMAIN\`)"
  "traefik.http.routers.$NAME.tls=true"
  "traefik.http.routers.$NAME.tls.certresolver=letsencrypt"
  "traefik.http.routers.$NAME.middlewares=$NAME-www"
  "traefik.http.routers.$NAME.service=$NAME"
  "traefik.http.middlewares.$NAME-www.redirectregex.regex=^https://$WWW_ESCAPED/(.*)"
  "traefik.http.middlewares.$NAME-www.redirectregex.replacement=https://$DOMAIN/\${1}"
  "traefik.http.middlewares.$NAME-www.redirectregex.permanent=true"
)
if [ "$HOST_READY" = yes ]; then
  # Its own router, so it gets its own certificate and leaves the main one alone.
  HTTP_RULE="$HTTP_RULE || Host(\`$HOST_DOMAIN\`)"
  LABELS+=(
    "traefik.http.routers.$NAME-host.entryPoints=https"
    "traefik.http.routers.$NAME-host.rule=Host(\`$HOST_DOMAIN\`)"
    "traefik.http.routers.$NAME-host.tls=true"
    "traefik.http.routers.$NAME-host.tls.certresolver=letsencrypt"
    "traefik.http.routers.$NAME-host.service=$NAME"
  )
fi
LABELS+=(
  "traefik.http.routers.$NAME-http.entryPoints=http"
  "traefik.http.routers.$NAME-http.rule=$HTTP_RULE"
  "traefik.http.routers.$NAME-http.middlewares=redirect-to-https"
  "traefik.http.routers.$NAME-http.service=$NAME"
)

# The container is only replaced when its routing changes; page updates just need a reload.
WANT=$(printf '%s\n' "${LABELS[@]}" | sha256sum | cut -c1-16)
HAVE=$(docker inspect -f '{{ index .Config.Labels "banger-board.routing" }}' "$NAME" 2>/dev/null || true)
if [ "$HAVE" = "$WANT" ]; then
  if ! CHECK=$(docker exec "$NAME" nginx -t 2>&1); then echo "nginx settings are wrong, nothing reloaded:"; echo "$CHECK"; exit 1; fi
  docker exec "$NAME" nginx -s reload >/dev/null 2>&1 || docker restart "$NAME" >/dev/null
  echo "Updated: files copied, $NAME reloaded."
else
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  ARGS=()
  for label in "${LABELS[@]}"; do ARGS+=(--label "$label"); done
  docker run -d --name "$NAME" --restart unless-stopped --network coolify \
    -v "$SITE_DIR:/usr/share/nginx/html:ro" \
    -v "$CONF_DIR/default.conf:/etc/nginx/conf.d/default.conf:ro" \
    --label "banger-board.routing=$WANT" "${ARGS[@]}" \
    nginx:1.27-alpine >/dev/null
  echo "Started container $NAME with new routing."
fi

if [ "$HOST_READY" = yes ]; then
  echo "Host screen: https://$HOST_DOMAIN"
else
  echo "Host screen: https://$DOMAIN/host for now. $HOST_DOMAIN has no DNS record pointing here yet;"
  echo "add an A record for 'host' and run this again."
fi
REMOTE
