#!/usr/bin/env bash
# Starts a packaged desktop app and checks that it serves the UI and that its ty command runs without Node.
# usage: desktop-smoke.sh <command> [args…]
set -euo pipefail
home="$(mktemp -d)"
export TREEYARD_HOME="$home"
version="$(node -p 'require("./package.json").version')"
"$@" > "$home/app.log" 2>&1 &
pid=$!
# xvfb-run doesn't pass the signal on, so the app itself is stopped by name.
trap 'kill "$pid" 2>/dev/null || true; pkill -x treeyard 2>/dev/null || true; pkill -x Treeyard 2>/dev/null || true; wait "$pid" 2>/dev/null || true; for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -x treeyard >/dev/null || pgrep -x Treeyard >/dev/null || break; sleep 1; done' EXIT
ok=
for _ in $(seq 1 60); do
  if [ -x "$home/bin/ty" ] && [ -f "$home/desktop.json" ]; then
    port="$(node -p 'require(process.env.TREEYARD_HOME + "/desktop.json").port || 7701')"
    token="$(node -p 'require(process.env.TREEYARD_HOME + "/desktop.json").token')"
    if curl -fsS -o /dev/null "http://127.0.0.1:$port/?t=$token"; then ok=1; break; fi
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
if [ -z "$ok" ]; then echo "the app did not serve the UI" >&2; cat "$home/app.log" >&2; exit 1; fi
got="$(env -i HOME="$HOME" PATH=/usr/bin:/bin TREEYARD_HOME="$home" "$home/bin/ty" --version)"
[ "$got" = "$version" ] || { echo "ty --version printed '$got', expected '$version'" >&2; exit 1; }
echo "ok: $1 serves on port $port and ty $got runs without Node"
