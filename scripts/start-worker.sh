#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
: "${SPUR_PUBLIC_URL:=https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app}"
export SPUR_PUBLIC_URL
test -s .spur/relay-token
setsid node scripts/relay-worker.mjs </dev/null >>.spur/worker.log 2>&1 &
