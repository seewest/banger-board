#!/usr/bin/env bash
# Puts the site on the server (seework-vps) and makes sure its web container is running.
# Run from this folder:  ./deploy.sh
# Page changes only need the copy step; the container picks them up straight away.
set -euo pipefail

SERVER=seework-vps
SITE_DIR=/srv/banger-board            # the pages (mounted read-only into the container)
CONF_DIR=/srv/banger-board-conf       # nginx settings
NAME=banger-board
DOMAIN=bangerboard.party

cd "$(dirname "$0")"

ssh -o BatchMode=yes "$SERVER" "mkdir -p $SITE_DIR $CONF_DIR"

rsync -az --delete -e 'ssh -o BatchMode=yes' \
  index.html host.html style.css common.js guest.js host.js config.js favicon.svg vendor \
  "$SERVER:$SITE_DIR/"

ssh -o BatchMode=yes "$SERVER" NAME="$NAME" DOMAIN="$DOMAIN" SITE_DIR="$SITE_DIR" CONF_DIR="$CONF_DIR" bash -s <<'REMOTE'
set -euo pipefail
chmod -R a+rX "$SITE_DIR"

# /host works as well as /host.html, and browsers always check for a newer version.
cat > "$CONF_DIR/default.conf" <<'NGINX'
server {
  listen 80;
  server_name _;
  root /usr/share/nginx/html;
  index index.html;
  location / {
    try_files $uri $uri.html $uri/ =404;
    add_header Cache-Control "no-cache";
  }
}
NGINX

if docker ps -a --format '{{.Names}}' | grep -qx "$NAME"; then
  docker exec "$NAME" nginx -s reload >/dev/null 2>&1 || docker restart "$NAME" >/dev/null
  echo "Updated: files copied, $NAME reloaded."
  exit 0
fi

WWW_ESCAPED="www\\.${DOMAIN//./\\.}"
docker run -d --name "$NAME" --restart unless-stopped --network coolify \
  -v "$SITE_DIR:/usr/share/nginx/html:ro" \
  -v "$CONF_DIR/default.conf:/etc/nginx/conf.d/default.conf:ro" \
  --label "traefik.enable=true" \
  --label "traefik.docker.network=coolify" \
  --label "traefik.http.services.$NAME.loadbalancer.server.port=80" \
  --label "traefik.http.routers.$NAME-http.entryPoints=http" \
  --label "traefik.http.routers.$NAME-http.rule=Host(\`$DOMAIN\`) || Host(\`www.$DOMAIN\`)" \
  --label "traefik.http.routers.$NAME-http.middlewares=redirect-to-https" \
  --label "traefik.http.routers.$NAME-http.service=$NAME" \
  --label "traefik.http.routers.$NAME.entryPoints=https" \
  --label "traefik.http.routers.$NAME.rule=Host(\`$DOMAIN\`) || Host(\`www.$DOMAIN\`)" \
  --label "traefik.http.routers.$NAME.tls=true" \
  --label "traefik.http.routers.$NAME.tls.certresolver=letsencrypt" \
  --label "traefik.http.routers.$NAME.middlewares=$NAME-www" \
  --label "traefik.http.routers.$NAME.service=$NAME" \
  --label "traefik.http.middlewares.$NAME-www.redirectregex.regex=^https://$WWW_ESCAPED/(.*)" \
  --label "traefik.http.middlewares.$NAME-www.redirectregex.replacement=https://$DOMAIN/\${1}" \
  --label "traefik.http.middlewares.$NAME-www.redirectregex.permanent=true" \
  nginx:1.27-alpine >/dev/null
echo "Started container $NAME for $DOMAIN."
REMOTE
