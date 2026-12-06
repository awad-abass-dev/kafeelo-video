#!/bin/sh
set -e
cd /tmp/kr
export DB_URL=http://127.0.0.1:8799 DB_KEY=x TG_TOKEN=TESTTOKEN TG_API_BASE=http://127.0.0.1:8799
node test/stub.mjs > stub.log 2>&1 &
STUB=$!
trap 'kill $STUB 2>/dev/null || true' EXIT
sleep 1
echo "--- fetch"; node job.mjs fetch job-1
echo "--- deliver"; node job.mjs deliver job-1; cat delivery.json; echo
echo "--- fail path"; node job.mjs fail job-1
echo "--- stub log"; cat stub.log
