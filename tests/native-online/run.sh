#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
output=${1:-"$root/evidence/native-online"}
mkdir -p "$output/alpha" "$output/beta"
output=$(cd "$output" && pwd)
runtime=${STARHERMIT_RUNTIME:?Run the fixture in a StarHermit K3s runtime job}
stage=$(mktemp -d)
host=
guest=
cleanup() {
  if [[ -n "$guest" ]]; then kill "$guest" 2>/dev/null || true; fi
  if [[ -n "$host" ]]; then kill "$host" 2>/dev/null || true; fi
  rm -rf "$stage"
}
trap cleanup EXIT

mkdir "$stage/native"
cp "$root/starhermit.txt" "$root/cover.jpg" "$root/score-script.js" "$stage/"
cp -r "$root/js" "$stage/js"
cp "$root/tests/native-online/platform-check.ts" "$stage/native/platform-check.ts"
sed -i 's@^engine.entry=.*@engine.entry=native/platform-check.ts@' "$stage/starhermit.txt"
node "$root/tools/build-platform.mjs" "$stage/score-script.js"
cp "$stage/score-script.js" "$output/authority.js"
cd "$stage"
"$runtime" package --web .

export LP_NUM_THREADS=2
export STARHERMIT_LOCAL_PLATFORM_PORT=47472
export STARHERMIT_LOCAL_STATE="$stage/local-state.json"
play() {
  local role=$1
  STARHERMIT_RENDER_CHECK_PNG="$output/$role" "$runtime" . --render-check --dev --local-platform \
    --player "$role" --quality quantum --no-motion-blur --script "$root/tests/native-online/$role.play"
}
play alpha > "$output/alpha.log" 2>&1 &
host=$!
for ((attempt=0; attempt<100; attempt++)); do
  if grep -q 'local platform: serving' "$output/alpha.log" || ! kill -0 "$host" 2>/dev/null; then break; fi
  sleep .1
done
if ! grep -q 'local platform: serving' "$output/alpha.log"; then cat "$output/alpha.log"; exit 1; fi

play beta > "$output/beta.log" 2>&1 &
guest=$!
result=0
wait "$guest" || result=1
guest=
wait "$host" || result=1
host=
tail -n 25 "$output/alpha.log" "$output/beta.log"
exit "$result"
