#!/usr/bin/env bash
# Check -- and with --fix, repair -- the DSH profile install of THIS checkout.
#
# The plugin installs file-backed: the profile declares `dsh-fox-pet` as a
# link: dependency, names it in dsh.profile.bundles, and resolves it through
# node_modules. All three are the install, and each rots independently. It has
# already gone stale once: the profile pointed at a second copy of the package
# at ~/pet, so every edit and rebuild made in this checkout was invisible in
# the browser while every suite here stayed green.
#
# So this asserts the five things that rot independently:
#   1. the profile's dependency specifier points at THIS checkout's dsh/ package
#   2. dsh-fox-pet is listed in dsh.profile.bundles (without it the bundle
#      composes without error but the plugin never loads)
#   3. node_modules/dsh-fox-pet actually resolves here
#   4. the lock entry, so a later pnpm install cannot undo step 1
#   5. lib/client.js is not older than fox-pet.client.js (the bundle was rebuilt)
#
#   test/verify-install.sh          # check; exit 1 and print the repair line
#   test/verify-install.sh --fix    # rewrite dependency, bundles, lock and symlink
#
# Edits to package.json go through node (JSON-preserving), never sed: the file
# may not contain the key at all, and a sed rewrite of a missing line is a
# silent no-op that once reported "fix" while changing nothing.
#
# It is deliberately NOT part of `npm test`: it needs a DSH_HOME with a web
# profile. A machine without one is skipped, not failed.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
PACKAGE_DIR="$REPO"
PROFILE_NAME="${DSH_FOX_PET_PROFILE:-web}"
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME_DIR/profiles/$PROFILE_NAME"
FIX=0
[ "${1:-}" = "--fix" ] && FIX=1

if [ ! -d "$PROFILE_DIR" ]; then
  echo "SKIP  no DSH profile at $PROFILE_DIR"
  exit 0
fi
if ! command -v node >/dev/null 2>&1; then
  echo "FAIL  node is required to inspect (and fix) the profile"
  exit 1
fi

PACKAGE_JSON="$PROFILE_DIR/package.json"
LOCKFILE="$PROFILE_DIR/pnpm-lock.yaml"
LINK="$PROFILE_DIR/node_modules/dsh-fox-pet"
WANT_SPEC="link:$PACKAGE_DIR"
WANT_LOCK="link:$(realpath --relative-to="$PROFILE_DIR" "$PACKAGE_DIR")"
WANT_TARGET="$(realpath --relative-to="$(dirname "$LINK")" "$PACKAGE_DIR")"

problems=0
fail() { echo "FAIL  $*"; problems=$((problems + 1)); }

# --- 1 + 2. the dependency specifier and the bundles entry -----------------
# Both live in the same JSON file and both are written by the same node script,
# so the check reads exactly what the fix writes. The script prints "ok" when
# the file is already right, and otherwise either the current state (check) or
# the state it just wrote (fix).
JSON_STATE="$(node -e '
const fs = require("fs");
const file = process.argv[1];
const want = process.argv[2];
const fix = process.argv[3] === "1";
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
pkg.dependencies ??= {};
pkg.dsh ??= {};
pkg.dsh.profile ??= {};
pkg.dsh.profile.bundles ??= [];
const spec = Object.prototype.hasOwnProperty.call(pkg.dependencies, "dsh-fox-pet")
  ? pkg.dependencies["dsh-fox-pet"] : null;
const bundled = pkg.dsh.profile.bundles.includes("dsh-fox-pet");
if (spec === want && bundled) { console.log("ok"); process.exit(0); }
if (!fix) { console.log(JSON.stringify({ spec, bundled })); process.exit(0); }
pkg.dependencies["dsh-fox-pet"] = want;
if (!bundled) pkg.dsh.profile.bundles.push("dsh-fox-pet");
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
console.log(JSON.stringify({ spec: want, bundled: true }));
' "$PACKAGE_JSON" "$WANT_SPEC" "$FIX")"

if [ "$JSON_STATE" = "ok" ]; then
  echo "ok    dependency $WANT_SPEC"
  echo "ok    bundles    dsh-fox-pet listed"
elif [ "$FIX" = 1 ]; then
  echo "fix   dependency -> $WANT_SPEC"
  echo "fix   bundles    -> dsh-fox-pet listed"
else
  fail "profile json ($JSON_STATE) should be dependency '$WANT_SPEC' plus a bundles entry"
fi

# --- 3. the symlink the running server actually reads -----------------------
# Both can be wrong in opposite directions: a correct specifier with a stale
# symlink still serves the old code until something re-runs pnpm.
RESOLVED="$(readlink -f "$LINK" 2>/dev/null || true)"
if [ "$RESOLVED" = "$PACKAGE_DIR" ]; then
  echo "ok    symlink    $LINK -> $PACKAGE_DIR"
else
  fail "symlink resolves to '${RESOLVED:-nothing}', should be '$PACKAGE_DIR'"
  if [ "$FIX" = 1 ]; then
    mkdir -p "$(dirname "$LINK")"
    ln -sfn "$WANT_TARGET" "$LINK"
    echo "fix   symlink    -> $WANT_TARGET (=$PACKAGE_DIR)"
  fi
fi

# --- 4. the lock entry, so a later pnpm install cannot undo step 1 ----------
if [ -f "$LOCKFILE" ] && grep -q '^      dsh-fox-pet:$' "$LOCKFILE"; then
  LOCK_SPEC="$(sed -n '/^      dsh-fox-pet:$/,/^      [^ ]/ s/^\s*specifier: \(link:.*\)$/\1/p' "$LOCKFILE" | head -1)"
  if [ "$LOCK_SPEC" = "$WANT_SPEC" ]; then
    echo "ok    lockfile   $LOCK_SPEC"
  else
    fail "lockfile specifier is '${LOCK_SPEC:-missing}', should be '$WANT_SPEC'"
    if [ "$FIX" = 1 ]; then
      sed -i "/^      dsh-fox-pet:$/,/^      [^ ]/ s#^\(\s*specifier: \)link:.*#\1$WANT_SPEC#; s#^\(\s*version: \)link:.*#\1$WANT_LOCK#" "$LOCKFILE"
      echo "fix   lockfile   -> $WANT_SPEC / $WANT_LOCK"
    fi
  fi
fi

# --- 5. the bundle is not older than its source -----------------------------
# The install can be perfectly linked and still serve the previous build.
SRC="$PACKAGE_DIR/fox-pet.client.js"
BUNDLE="$PACKAGE_DIR/lib/client.js"
if [ ! -f "$BUNDLE" ]; then
  fail "lib/client.js is missing; run npm run build:client"
elif [ "$SRC" -nt "$BUNDLE" ]; then
  fail "lib/client.js is older than fox-pet.client.js; run npm run build:client"
else
  echo "ok    bundle     lib/client.js is current"
fi

echo
if [ "$problems" -eq 0 ]; then
  echo "instance fine: profile '$PROFILE_NAME' serves THIS checkout."
  exit 0
fi
if [ "$FIX" = 1 ]; then
  echo "repaired $problems problem(s). Restart the profile for it to load: dsh web"
  exit 0
fi
echo "$problems problem(s). Repair with: $REPO/test/verify-install.sh --fix"
exit 1
