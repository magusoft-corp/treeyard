#!/usr/bin/env bash
# Phase 1 spike: prove the nested root-plus-submodule worktree layout on the installed Git.
# Usage: scripts/spike-nested-worktrees.sh [scratch-dir]
set -euo pipefail

S="${1:-$(mktemp -d)}"
rm -rf "$S/spike" && mkdir -p "$S/spike" && cd "$S/spike"
export GIT_AUTHOR_NAME=spike GIT_AUTHOR_EMAIL=spike@example.com GIT_COMMITTER_NAME=spike GIT_COMMITTER_EMAIL=spike@example.com
g() { git -c protocol.file.allow=always -c init.defaultBranch=main "$@"; }
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; exit 1; }

echo "git $(git --version | awk '{print $3}') on $(uname -sm)"

mkdir upstream-api && (cd upstream-api && g init -q && echo api > a.txt && g add . && g commit -qm init)
mkdir upstream-root && (cd upstream-root && g init -q && echo root > r.txt && g add . && g commit -qm init \
  && g submodule add -q ../upstream-api services/api && g commit -qm "add api")
g clone -q --recurse-submodules upstream-root main
cd main

g worktree add -q -b feat/X-1 ../ws/X-1 main
[ -d ../ws/X-1/services/api ] && [ -z "$(ls -A ../ws/X-1/services/api)" ] && pass "root worktree leaves the submodule as an empty folder" || fail "submodule folder"

g -C services/api worktree add -q -b feat/X-1 "$S/spike/ws/X-1/services/api" main
grep -q "modules/services/api/worktrees" ../ws/X-1/services/api/.git && pass "repo worktree created inside it from the main checkout, nothing cloned" || fail "repo worktree"

(cd ../ws/X-1/services/api && echo change >> a.txt && g commit -qam change)
[ -n "$(g -C ../ws/X-1 status --porcelain)" ] && [ -z "$(g -C ../ws/X-1 status --porcelain --ignore-submodules=all)" ] \
  && pass "root shows a moved pointer, hidden by --ignore-submodules=all" || fail "pointer status"

g -C services/api worktree remove "$S/spike/ws/X-1/services/api" && pass "repo worktree removes without force" || fail "repo remove"
if g worktree remove ../ws/X-1 2>/dev/null; then fail "root remove should report the missing submodule folder"; fi
pass "root removal refuses while the emptied submodule folder is missing"
mkdir -p ../ws/X-1/services/api
g worktree remove ../ws/X-1 && pass "root removes without force once the empty submodule folder is back" || fail "root remove"

g worktree add -q --detach ../ws/X-2 main
(cd ../ws/X-2 && g submodule update -q --init)
if g worktree remove ../ws/X-2 2>/dev/null; then fail "expected refusal"; fi
pass "a root with initialised submodules is refused by git; Treeyard deletes the folder after its checks and prunes"
rm -rf ../ws/X-2 && g worktree prune && [ "$(g worktree list | wc -l)" -eq 1 ] && pass "prune cleans up" || fail "prune"

if g worktree add -q ../ws/X-3 main 2>/dev/null; then fail "git checked a branch out twice"; fi
pass "git refuses a branch already checked out elsewhere, so review uses detached"
