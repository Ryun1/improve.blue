#!/usr/bin/env bash
# Runs the Haskell source policy check against baseline/, syncs editable
# candidate files into the plutus cache, and builds .bin/candidate offline.
#
# In CI this runs inside cb's [build_sandbox]: the workspace is read-only
# except .bin/candidate, which cb pre-creates and this script overwrites in
# place (never unlinking or renaming it).
set -euo pipefail
cd "$(dirname "$0")"

export PATH="$HOME/.ghcup/bin:$PATH"
P="${CB_PLUTUS_CACHE:-$HOME/.cache/cb-plutus-v4-value}"
if [ -d "$P/clibs/lib/pkgconfig" ]; then
  export PKG_CONFIG_PATH="$P/clibs/lib/pkgconfig:${PKG_CONFIG_PATH:-}"
  export LD_LIBRARY_PATH="$P/clibs/lib:${LD_LIBRARY_PATH:-}"
fi

# 1. Haskell source policy check (mirrors cb's crates/cb/src/haskellpolicy.rs
# plus tab-indentation and PlutusPrelude re-export hardening).
python3 verifier/policy_check.py baseline candidate plutus-core/src

# 2. Verify setup.sh has populated the reference binary and candidate tree.
[ -x .bin/reference ] && [ -d "$P/cand/plutus-core" ] || {
  echo "build.sh: run ./setup.sh first (missing .bin/reference or $P/cand/plutus-core)" >&2
  exit 2
}

# 3. Sync only the allowed editable source files, preserving mtimes when unchanged.
rsync -a -c \
  "candidate/plutus-core/src/PlutusCore/Value.hs" \
  "$P/cand/plutus-core/plutus-core/src/PlutusCore/Value.hs"
rsync -a -c \
  "candidate/plutus-core/src/PlutusCore/Arrays.hs" \
  "$P/cand/plutus-core/plutus-core/src/PlutusCore/Arrays.hs"

# 4. Offline build (CI runs inside [build_sandbox] with no network).
if [ ! -e .bin/candidate ]; then
  mkdir -p .bin
  : >.bin/candidate
fi
(
  cd "$P"
  cabal build -v1 --offline --project-file=cabal.project.cand --builddir=dist-cand plutus-v4-value-harness
)
cand_bin=$(cd "$P" && cabal list-bin --project-file=cabal.project.cand --builddir=dist-cand plutus-v4-value-harness)
# Overwrite in place so a bind-mounted output file inside [build_sandbox] never hits EBUSY.
cat "$cand_bin" >.bin/candidate
chmod 755 .bin/candidate 2>/dev/null || true

# 5. Optional upstream test suite (enabled on promotion / preflight).
if [ "${CB_UPSTREAM_TESTS:-0}" = 1 ] && [ "${CB_ROLE:-candidate}" != record ]; then
  (
    cd "$P"
    cabal build -v1 --offline --project-file=cabal.project.test --builddir=dist-cand-test \
      --enable-tests plutus-core:test:plutus-core-test
    timeout "${CB_UPSTREAM_TESTS_TIMEOUT:-1800}" cabal test -v1 --offline \
      --project-file=cabal.project.test --builddir=dist-cand-test \
      --enable-tests --test-show-details=failures plutus-core:test:plutus-core-test
  )
fi
