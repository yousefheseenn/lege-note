#!/bin/bash
# Run the browser E2E test: serve, launch headless chrome, wait for result, cleanup.
set -u
cd /workspace/lege-note
rm -f /tmp/browser-result.json
python3 test/serve.py 8766 >/tmp/serve.log 2>&1 &
SRV=$!
sleep 1
google-chrome --headless=new --no-sandbox --disable-gpu \
  --autoplay-policy=no-user-gesture-required --no-proxy-server --proxy-bypass-list=* \
  --user-data-dir=/tmp/cprof$$ \
  'http://127.0.0.1:8766/test/browser-test.html' >/tmp/chrome2.log 2>&1 &
CHR=$!
for i in $(seq 1 60); do
  if [ -f /tmp/browser-result.json ]; then break; fi
  sleep 1
done
kill $CHR 2>/dev/null
wait $CHR 2>/dev/null
kill $SRV 2>/dev/null
wait $SRV 2>/dev/null
rm -rf /tmp/cprof$$
if [ -f /tmp/browser-result.json ]; then
  echo "=== RESULT ==="
  cat /tmp/browser-result.json
else
  echo "=== NO RESULT ==="
  tail -20 /tmp/chrome2.log
fi
