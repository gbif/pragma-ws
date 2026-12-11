#!/usr/bin/env bash
# Build pragma-ws, copy the jar to a remote host, stop the running instance and start the new one.
# The restart runs under sudo on the host, because the server reads the certificates in /certs_store.
#
# Usage: scripts/deploy.sh <user@host> [remote-dir]
#   remote-dir defaults to ~/pragma-ws
# Env:
#   SKIP_BUILD=1   reuse the jar already in target/
#   SKIP_TESTS=1   build with -DskipTests
#   SSL_CERT       (required) certificate PEM path on the host, e.g. /certs_store/cert.pem
#   SSL_KEY        (required) private key path on the host,     e.g. /certs_store/private.key
#                  A leading "file:" is accepted and stripped.
set -euo pipefail

HOST="${1:?usage: $0 <user@host> [remote-dir]}"
REMOTE_DIR="${2:-pragma-ws}"
JAR_NAME="pragma-ws-1.0-SNAPSHOT.jar"
PORT=8099
SSL_CERT="${SSL_CERT:?set SSL_CERT to the certificate PEM path on the host}"
SSL_KEY="${SSL_KEY:?set SSL_KEY to the private key path on the host}"
# Accept plain paths or Spring-style "file:" URLs; the restart script adds "file:" itself.
SSL_CERT="${SSL_CERT#file:}"
SSL_KEY="${SSL_KEY#file:}"

cd "$(dirname "$0")/.."

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  echo "==> Building"
  MVN_ARGS=(-q clean package)
  if [[ "${SKIP_TESTS:-0}" == "1" ]]; then MVN_ARGS+=(-DskipTests); fi
  mvn "${MVN_ARGS[@]}"
fi

[[ -f "target/$JAR_NAME" ]] || { echo "target/$JAR_NAME not found" >&2; exit 1; }

echo "==> Copying jar and restart script to $HOST:$REMOTE_DIR"
ssh "$HOST" "mkdir -p $REMOTE_DIR"
scp "target/$JAR_NAME" "$HOST:$REMOTE_DIR/$JAR_NAME.new"
scp scripts/restart-remote.sh "$HOST:$REMOTE_DIR/restart-remote.sh"

echo "==> Restarting on $HOST (sudo may ask for your password)"
# -t gives sudo a terminal so it can prompt for a password.
ssh -t "$HOST" "cd $REMOTE_DIR && sudo bash ./restart-remote.sh \"\$PWD\" $JAR_NAME $PORT $(printf %q "$SSL_CERT") $(printf %q "$SSL_KEY")"

echo "==> Done"
