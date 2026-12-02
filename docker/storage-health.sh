#!/usr/bin/env sh
set -eu
# No anonymous identity may be admitted. API readiness separately verifies the
# configured bucket with its authenticated, bounded HeadBucket probe.
status="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 3 http://127.0.0.1:8333/)"
[ "$status" = 403 ]
