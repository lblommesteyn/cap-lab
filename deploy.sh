#!/bin/sh
# Test, cache-bust every asset with a fresh version, commit, push.
# (GitHub Pages caches for 10 min; versioned URLs stop new HTML pairing with old JS.)
set -e
cd "$(dirname "$0")"
# one test per line: under set -e a failure inside an && chain does NOT stop the script
node tests/engine.test.js
node tests/share.test.js
node tests/tm.test.js
node tests/machine.test.js
node tests/payroll.test.js
node tests/wins.test.js
node tests/rules.test.js
node tests/picks.test.js
node tests/product.test.js
node tests/worker.test.js
node tests/differential.test.js 5000
node tests/z3-agree.test.js 100
node tests/multiyear.test.js
node tests/teamvalue.test.js
node tests/planner.test.js
node tests/leancert.test.js
node tests/optimizer.test.js 24
node tests/optimizer.test.js 6 --wasm
V=$(date +%Y%m%d%H%M%S)
# coi-serviceworker.js is deliberately NOT versioned: a new SW URL would re-register on every deploy.
perl -pi -e 's/(href|src)="(fonts\.css|styles\.css|data\.js|engine\.js|picks\.js|smt\.js|app\.js|tm-variants\.css|tm-variants\.js|solver-variants\.css|solver-variants\.js|rg-theme\.css|goals\.js|fuzzy\.js|analytics\.js|nav\.js|mobile\.css|how\.css|how\.js|share\.js|share\.css|multiyear\.js|books\.js|books\.css|planner\.js|plan-ui\.js|lean-cert\.js|teamvalue\.js|value-ui\.js|value\.css)(\?v=\d+)?"/$1="$2?v='"$V"'"/g' index.html machine.html classic.html how.html lean.html books.html value.html
perl -pi -e 's/window\.APP_V = "\d*"/window.APP_V = "'"$V"'"/' index.html classic.html
git add -A
git commit -q -m "${1:-deploy} (v$V)"
git push -q
echo "deployed v$V"
