#!/usr/bin/env bash
# Exercise the exact tracked plugin through the installed Paseo runtime, without
# development node_modules, account credentials, a production daemon or relay.
set -euo pipefail
ref=${1:-HEAD}
paseo_bin=${PASEO_BIN:-$(command -v paseo)}
[[ -x "$paseo_bin" ]] || { echo "Set PASEO_BIN to a pinned Paseo CLI executable." >&2; exit 1; }
root=$(mktemp -d "${TMPDIR:-/tmp}/poolside-runtime.XXXXXX")
pid=""
cleanup() {
  local code=$?
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  if (( code != 0 )) && [[ -f "$root/daemon.log" ]]; then tail -n 35 "$root/daemon.log" >&2; fi
  rm -rf -- "$root"
}
trap cleanup EXIT
mkdir -p "$root/source" "$root/home/paseo"
chmod 700 "$root/home/paseo"
printf '%s\n' '{"version":1,"pluginsEnabled":true,"features":{"dictation":{"enabled":false},"voiceMode":{"enabled":false}}}' > "$root/home/paseo/config.json"
git archive "$ref" | tar -x -C "$root/source"
[[ ! -d "$root/source/node_modules" ]]
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
# Use a deliberately empty home and no inherited model/API credentials.
daemon_env=(env -i HOME="$root/home" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" PASEO_LISTEN="127.0.0.1:$port" PASEO_RELAY_ENABLED=false PASEO_DICTATION_ENABLED=false PASEO_VOICE_MODE_ENABLED=false)
"${daemon_env[@]}" "$paseo_bin" daemon run --home "$root/home/paseo" > "$root/daemon.log" 2>&1 &
pid=$!
ready=false
for ((i=0;i<60;i++)); do
  if "${daemon_env[@]}" "$paseo_bin" plugin ls --home "$root/home/paseo" >/dev/null 2>&1; then ready=true; break; fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.5
done
[[ "$ready" == true ]] || { echo "Isolated daemon did not start." >&2; exit 1; }
"${daemon_env[@]}" "$paseo_bin" plugin install "$root/source" --home "$root/home/paseo"
"${daemon_env[@]}" "$paseo_bin" plugin ls poolside --json --home "$root/home/paseo" > "$root/status.json"
node -e 'const fs=require("fs"),rows=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(rows.length!==1||rows[0].id!=="poolside"||rows[0].status!=="running"||rows[0].enabled!==true||rows[0].error) { console.error(rows); process.exit(1); } console.log("Poolside actual runtime install: running");' "$root/status.json"
