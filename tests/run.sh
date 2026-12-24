#!/bin/sh
# Builds the page and runs its tests with Node 20 or newer: against the built page in tests/.page, so the files that are
# tested are the files a visitor gets. The vendored files are found through node_modules, a link made here (never committed).
set -e
cd "$(dirname "$0")/.."
node -e 'process.exit(+(parseInt(process.versions.node) < 20))' || { echo "run.sh: Node 20 or newer is needed, this is $(node --version 2>&1)"; exit 1; }
[ -f goosecoin/web/src/wallet-core.js ] || { echo "run.sh: goosecoin/ is empty: git submodule update --init goosecoin"; exit 1; }
[ -L node_modules ] || [ -e node_modules ] || ln -s goosecoin/web/vendor node_modules
node goosecoin/web/tools/vendor.mjs --check
python3 build.py --out tests/.page
node tests/test_sends.mjs
node tests/test_safer_sends.mjs
node tests/test_faucet.mjs
node tests/test_words.mjs
python3 tests/test_build.py
python3 tests/test_check_live.py
