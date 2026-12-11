#!/usr/bin/env bash
# Runs ON THE HOST as root (via sudo), called by deploy.sh.
# Stops the running pragma-ws, swaps in the new jar and starts it again.
#
# Usage: sudo bash restart-remote.sh <remote-dir> <jar-name> <port> <cert-file> <key-file>
set -euo pipefail
REMOTE_DIR="$1"; JAR_NAME="$2"; PORT="$3"; SSL_CERT="$4"; SSL_KEY="$5"
cd "$REMOTE_DIR"

if [[ "$(id -u)" != "0" ]]; then
  echo "Must run as root (sudo); running as $(id -un)" >&2
  exit 1
fi
for f in "$SSL_CERT" "$SSL_KEY"; do
  if ! head -c1 "$f" >/dev/null; then
    echo "Cannot read $f even as root (check SELinux/AppArmor: getenforce / aa-status)" >&2
    exit 1
  fi
done

MATCH="java .*-jar $JAR_NAME"

PIDS=$(pgrep -f "$MATCH" || true)
if [[ -n "$PIDS" ]]; then
  echo "Stopping PID(s): $PIDS"
  kill $PIDS
  for _ in $(seq 1 30); do
    pgrep -f "$MATCH" >/dev/null || break
    sleep 1
  done
  if pgrep -f "$MATCH" >/dev/null; then
    echo "Still running after 30s, sending SIGKILL"
    pkill -9 -f "$MATCH" || true
  fi
else
  echo "No running instance found"
fi

if [[ -f "$JAR_NAME" ]]; then
  mv -f "$JAR_NAME" "$JAR_NAME.prev"
fi
mv -f "$JAR_NAME.new" "$JAR_NAME"

# Start from a fresh log so an old one is never mistaken for this run. Also, in sticky
# dirs like /tmp, root may not write to a log another user owns (fs.protected_regular).
rm -f pragma-ws.log

# setsid + nohup detach the server from the ssh session so it survives logout.
setsid nohup java -Xmx1g -jar "$JAR_NAME" \
  --server.port="$PORT" \
  --server.ssl.bundle=gbif \
  --spring.ssl.bundle.pem.gbif.keystore.certificate="file:$SSL_CERT" \
  --spring.ssl.bundle.pem.gbif.keystore.private-key="file:$SSL_KEY" \
  --spring.ssl.bundle.pem.gbif.reload-on-update=true \
  > pragma-ws.log 2>&1 < /dev/null &

NEW_PID=$!
echo "Started PID $NEW_PID"
sleep 5
if kill -0 "$NEW_PID" 2>/dev/null; then
  echo "Process is up. Tail of log:"
  tail -n 20 pragma-ws.log
else
  echo "Process exited early. Log:" >&2
  tail -n 50 pragma-ws.log >&2
  exit 1
fi
