#!/usr/bin/env bash
# Installs the real machine service (systemd user service or launchd agent), checks that it answers and
# serves a registered project, then uninstalls it. Meant for CI runners, not a developer's machine.
set -euo pipefail
set -x
export PS4='+ $(date +%H:%M:%S) '

REPO="$(cd "$(dirname "$0")/.." && pwd)"
TY="node $REPO/dist/cli.js"
export TREEYARD_HOME="${RUNNER_TEMP:-/tmp}/ty-service-home"
rm -rf "$TREEYARD_HOME"

if [ "$(uname)" = "Linux" ]; then
  # A user service manager needs a running user session; CI has none until linger is on.
  sudo loginctl enable-linger "$USER"
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  for _ in $(seq 1 30); do systemctl --user is-system-running >/dev/null 2>&1 && break; [ "$(systemctl --user is-system-running 2>/dev/null)" = degraded ] && break; sleep 1; done
fi

demo="${RUNNER_TEMP:-/tmp}/ty-service-demo"
rm -rf "$demo"
node "$REPO/examples/shop/setup.mjs" "$demo" >/dev/null
$TY project add "$demo/shop"

$TY service install
for _ in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7700/api/state || true)
  [ "$code" = 401 ] && break
  sleep 1
done
echo "service answered with $code"
[ "$code" = 401 ]

token=$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.env.TREEYARD_HOME + '/service.json', 'utf8')).token)")
state=$(curl -s -H "x-ty-token: $token" http://127.0.0.1:7700/api/state)
echo "$state" | node -e "const s = JSON.parse(require('fs').readFileSync(0, 'utf8')); if (s.mode !== 'machine' || s.projects.length !== 1 || s.projects[0].name !== 'shop') { console.error(s); process.exit(1) } console.log('serves', s.projects.map((p) => p.name).join(', '), 'as', s.mode, s.version)"

$TY service status
$TY service uninstall
for _ in $(seq 1 15); do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7700/ || true)
  [ "$code" = 000 ] && break
  sleep 1
done
[ "$code" = 000 ] && echo "service stopped after uninstall"
