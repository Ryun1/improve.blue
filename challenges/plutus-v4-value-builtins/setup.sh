#!/usr/bin/env bash
# Installs/verifies GHC 9.6.7, Cabal, Valgrind, and Cardano C libraries, clones
# IntersectMBO/plutus at the pinned commit into a shared cache, sets up separate
# ref/cand cabal projects, and builds the pristine .bin/reference harness binary
# (plus warms the candidate build cache for offline sandboxed build.sh).
#
# stdout: one JSON object {"ok": true, ...} or {"ok": false, "detail": "..."}.
# Everything else goes to stderr.
set -uo pipefail

exec 3>&1 1>&2
start=$(date +%s)

json_str() {
  printf '"%s"' "$(printf '%s' "$1" | tr '\n\r\t' '   ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
}
fail() {
  printf 'setup.sh: %s\n' "$(printf '%s' "$1" | tr '\n\r\t' '   ')" >&2
  printf '{"ok": false, "detail": %s}\n' "$(json_str "setup.sh: $1")" >&3
  exit 1
}

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || fail "cannot find script directory"
cd "$here" || fail "cannot enter $here"

[ "$(uname -s)" = Linux ] ||
  fail "plutus-v4-value-builtins needs Linux x86_64 (GHC 9.6.7, Cabal, Valgrind); this is $(uname -s) $(uname -m)"

PLUTUS_SHA="3aa9fa516d6a741bd9cf4eb286120101e9780160"
EXPECTED_GHC="9.6.7"
EXPECTED_CABAL="3.16.0.0"
SECP_TAG="v0.6.0"
BLST_TAG="v0.3.14"
P="${CB_PLUTUS_CACHE:-$HOME/.cache/cb-plutus-v4-value}"

# Pick up user-local ghcup and cached clibs when present.
export PATH="$HOME/.ghcup/bin:$PATH"
if [ -d "$P/clibs/lib/pkgconfig" ]; then
  export PKG_CONFIG_PATH="$P/clibs/lib/pkgconfig:${PKG_CONFIG_PATH:-}"
  export LD_LIBRARY_PATH="$P/clibs/lib:${LD_LIBRARY_PATH:-}"
fi

# 1. System packages on Ubuntu 24.04 runners where passwordless sudo works.
missing_sys=""
for t in valgrind pkg-config rsync git gcc; do
  command -v "$t" >/dev/null 2>&1 || missing_sys="$missing_sys $t"
done
pkg-config --exists libsodium 2>/dev/null || missing_sys="$missing_sys libsodium-dev"
if [ -n "$missing_sys" ] && sudo -n true 2>/dev/null; then
  echo "setup.sh: installing system packages via apt-get ($missing_sys)"
  export DEBIAN_FRONTEND=noninteractive
  sudo -n apt-get update &&
    sudo -n apt-get install -y --no-install-recommends \
      valgrind libsodium-dev libgmp-dev libnuma-dev libncurses-dev \
      pkg-config rsync autoconf automake libtool build-essential curl git ||
    fail "apt-get install failed"
fi

for t in valgrind pkg-config rsync git; do
  command -v "$t" >/dev/null 2>&1 ||
    fail "missing $t (on Ubuntu 24.04: apt-get install valgrind libsodium-dev libgmp-dev libnuma-dev libncurses-dev pkg-config rsync autoconf automake libtool)"
done
pkg-config --exists libsodium 2>/dev/null ||
  fail "missing libsodium (install libsodium-dev)"

# 2. Cardano C libraries (libsecp256k1 0.6.0 with Schnorr + libblst 0.3.14).
install_clibs() {
  local prefix=$1 use_sudo=$2 tmpd jobs
  jobs=$(nproc 2>/dev/null || echo 4)
  tmpd=$(mktemp -d) || fail "mktemp -d failed"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmpd'" RETURN
  if ! pkg-config --exists libsecp256k1 2>/dev/null; then
    echo "setup.sh: building libsecp256k1 $SECP_TAG -> $prefix"
    git clone -q --depth 1 --branch "$SECP_TAG" https://github.com/bitcoin-core/secp256k1.git "$tmpd/secp256k1" ||
      fail "git clone secp256k1 failed"
    (
      cd "$tmpd/secp256k1" &&
        ./autogen.sh &&
        ./configure --prefix="$prefix" --enable-module-schnorrsig --enable-experimental \
          --disable-tests --disable-exhaustive-tests --disable-benchmark &&
        make -j"$jobs" &&
        if [ "$use_sudo" = true ]; then sudo -n make install; else make install; fi
    ) || fail "building libsecp256k1 failed"
  fi
  if ! pkg-config --exists 'libblst >= 0.3.14' 2>/dev/null; then
    echo "setup.sh: building libblst $BLST_TAG -> $prefix"
    git clone -q --depth 1 --branch "$BLST_TAG" https://github.com/supranational/blst.git "$tmpd/blst" ||
      fail "git clone blst failed"
    (
      cd "$tmpd/blst" && ./build.sh -shared
    ) || fail "building libblst failed"
    cat >"$tmpd/libblst.pc" <<EOF
prefix=$prefix
exec_prefix=\${prefix}
libdir=\${exec_prefix}/lib
includedir=\${prefix}/include

Name: libblst
Description: Multilingual BLS12-381 signature library
URL: https://github.com/supranational/blst
Version: 0.3.14
Cflags: -I\${includedir}
Libs: -L\${libdir} -lblst
EOF
    if [ "$use_sudo" = true ]; then
      sudo -n mkdir -p "$prefix/lib/pkgconfig" "$prefix/include" &&
        sudo -n cp "$tmpd/blst/libblst.a" "$tmpd/blst/libblst.so" "$prefix/lib/" &&
        sudo -n cp "$tmpd/blst/bindings/blst.h" "$tmpd/blst/bindings/blst_aux.h" "$prefix/include/" &&
        sudo -n cp "$tmpd/libblst.pc" "$prefix/lib/pkgconfig/libblst.pc" ||
        fail "installing libblst into $prefix failed"
    else
      mkdir -p "$prefix/lib/pkgconfig" "$prefix/include" &&
        cp "$tmpd/blst/libblst.a" "$tmpd/blst/libblst.so" "$prefix/lib/" &&
        cp "$tmpd/blst/bindings/blst.h" "$tmpd/blst/bindings/blst_aux.h" "$prefix/include/" &&
        cp "$tmpd/libblst.pc" "$prefix/lib/pkgconfig/libblst.pc" ||
        fail "installing libblst into $prefix failed"
    fi
  fi
  if [ "$use_sudo" = true ]; then
    sudo -n ldconfig || true
  fi
}

if ! pkg-config --exists libsecp256k1 2>/dev/null || ! pkg-config --exists 'libblst >= 0.3.14' 2>/dev/null; then
  if sudo -n true 2>/dev/null; then
    install_clibs /usr/local true
    export PKG_CONFIG_PATH="/usr/local/lib/pkgconfig:${PKG_CONFIG_PATH:-}"
  else
    fail "missing libsecp256k1 or libblst >= 0.3.14 (install them or set PKG_CONFIG_PATH)"
  fi
fi

# 3. GHC 9.6.7 + Cabal (install via ghcup on runners if absent).
if ! command -v ghc >/dev/null 2>&1 || [ "$(ghc --numeric-version 2>/dev/null || true)" != "$EXPECTED_GHC" ] || ! command -v cabal >/dev/null 2>&1; then
  if ! command -v ghcup >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    echo "setup.sh: installing ghcup + GHC $EXPECTED_GHC + Cabal $EXPECTED_CABAL"
    BOOTSTRAP_HASKELL_NONINTERACTIVE=1 \
      BOOTSTRAP_HASKELL_GHC_VERSION="$EXPECTED_GHC" \
      BOOTSTRAP_HASKELL_CABAL_VERSION="$EXPECTED_CABAL" \
      BOOTSTRAP_HASKELL_INSTALL_NO_STACK=1 \
      BOOTSTRAP_HASKELL_INSTALL_NO_HLS=1 \
      BOOTSTRAP_HASKELL_ADJUST_BASHRC=0 \
      bash -c 'curl --proto "=https" --tlsv1.2 -sSf https://get-ghcup.haskell.org | sh' ||
      fail "ghcup bootstrap failed"
    export PATH="$HOME/.ghcup/bin:$PATH"
  elif command -v ghcup >/dev/null 2>&1; then
    ghcup install ghc "$EXPECTED_GHC" --set || fail "ghcup install ghc $EXPECTED_GHC failed"
    ghcup install cabal "$EXPECTED_CABAL" --set || fail "ghcup install cabal $EXPECTED_CABAL failed"
    export PATH="$HOME/.ghcup/bin:$PATH"
  fi
fi

command -v ghc >/dev/null 2>&1 || fail "missing ghc (need GHC $EXPECTED_GHC)"
command -v cabal >/dev/null 2>&1 || fail "missing cabal"

GHC_VER="$(ghc --numeric-version)"
if [ "$GHC_VER" != "$EXPECTED_GHC" ] && [ "${CB_ALLOW_ANY_GHC:-0}" != 1 ]; then
  fail "expected GHC $EXPECTED_GHC, found $GHC_VER (set CB_ALLOW_ANY_GHC=1 to override)"
fi

for lib in libsodium libsecp256k1 libblst; do
  pkg-config --exists "$lib" || fail "missing system lib $lib"
done

# 4. Clone / update pinned IntersectMBO/plutus cache.
mkdir -p "$(dirname "$P")" || fail "cannot create parent of $P"
if [ ! -d "$P/.git" ]; then
  git clone -q --filter=blob:none https://github.com/IntersectMBO/plutus "$P" ||
    fail "git clone IntersectMBO/plutus failed"
fi
git -C "$P" fetch -q origin "$PLUTUS_SHA" 2>/dev/null || true
git -C "$P" checkout -q --detach "$PLUTUS_SHA" || fail "git checkout $PLUTUS_SHA failed"
[ "$(git -C "$P" rev-parse HEAD)" = "$PLUTUS_SHA" ] || fail "wrong plutus HEAD in $P"
[ -z "$(git -C "$P" status --porcelain --untracked-files=no)" ] ||
  fail "plutus cache modified: $P"

# Judge-owned harness sources. -c keeps unchanged mtimes warm for GHC.
rsync -a -c --delete harness/ "$P/plutus-v4-value-harness/" || fail "rsync harness failed"

# Always refresh immutable files in cand/plutus-core from pinned upstream.
mkdir -p "$P/cand"
while read -r name pkg_dir src_dir; do
  [ -n "${name:-}" ] || continue
  case "$name" in \#*) continue ;; esac
  rsync -a -c --delete "$P/$pkg_dir/" "$P/cand/$name/" || fail "rsync $name failed"
done <packages.txt

# Line-oriented stanza rewrite of upstream cabal.project: drops ONLY the
# top-level `packages:` stanza and unused `source-repository-package` stanzas
# for plutus-cert / HaskellR while preserving CHaP, index-state, constraints,
# and allow-newer.
python3 - "$P" <<'PY' || fail "cabal.project rewrite failed"
import pathlib, sys

p = pathlib.Path(sys.argv[1])
orig = (p / "cabal.project").read_text(encoding="utf-8")
lines = orig.splitlines(keepends=True)

stanzas: list[list[str]] = []
cur: list[str] = []
for ln in lines:
    is_top = bool(ln) and not ln[0].isspace() and not ln.startswith("--")
    if is_top and cur:
        stanzas.append(cur)
        cur = [ln]
    else:
        cur.append(ln)
if cur:
    stanzas.append(cur)

kept: list[str] = []
for st in stanzas:
    block = "".join(st)
    head = ""
    for ln in st:
        if ln.strip() and not ln.lstrip().startswith("--"):
            head = ln.strip()
            break
    if head.startswith("packages:"):
        continue
    if head.startswith("source-repository-package") and (
        "jaccokrijnen/plutus-cert" in block or "tweag/HaskellR" in block
    ):
        continue
    if head == "tests: true":
        kept.append("tests: false\n")
        continue
    if head == "benchmarks: true":
        kept.append("benchmarks: false\n")
        continue
    if head == "package plutus-core" and "+with-inline-r" in block:
        kept.append("package plutus-core\n  flags: -with-inline-r -with-cert\n\n")
        continue
    kept.append(block)

cleaned = "".join(kept)
for needle in ("cardano-haskell-packages", "index-state:", "setup.optparse-applicative"):
    assert needle in cleaned, f"cabal.project rewrite unexpectedly dropped {needle!r}"

for mode, pkg_path, tests_flag in [
    ("ref", "plutus-core", "false"),
    ("cand", "cand/plutus-core", "false"),
    ("test", "cand/plutus-core", "true"),
]:
    header = (
        f"-- Generated by setup.sh for plutus-v4-value-builtins ({mode})\n"
        f"packages:\n  {pkg_path}\n  plutus-v4-value-harness\n\n"
    )
    body = cleaned.replace("tests: false", "tests: true", 1) if tests_flag == "true" else cleaned
    (p / f"cabal.project.{mode}").write_text(header + body, encoding="utf-8")
PY

mkdir -p .bin
(
  cd "$P" || exit 1
  updated=false
  for i in 1 2 3; do
    if cabal update -v0; then
      updated=true
      break
    fi
    sleep $((i * 10))
  done
  if ! $updated; then
    repos="$(cabal path --remote-repo-cache)"
    for r in hackage.haskell.org cardano-haskell-packages; do
      [ -e "$repos/$r/01-index.tar" ] || {
        echo "cabal update failed and no cached $r index" >&2
        exit 2
      }
    done
    echo "cabal update failed; using pinned cached index"
  fi

  cabal build -v1 --project-file=cabal.project.ref --builddir=dist-ref plutus-v4-value-harness
  cabal build -v1 --project-file=cabal.project.cand --builddir=dist-cand plutus-v4-value-harness

  if [ "${CB_UPSTREAM_TESTS:-0}" = 1 ]; then
    cabal build -v1 --project-file=cabal.project.test --builddir=dist-cand-test \
      --enable-tests --only-dependencies plutus-core:test:plutus-core-test
  fi
) || fail "cabal build failed"

ref_bin=$(cd "$P" && cabal list-bin --project-file=cabal.project.ref --builddir=dist-ref plutus-v4-value-harness) ||
  fail "cabal list-bin failed"
cp "$ref_bin" .bin/reference && chmod 755 .bin/reference || fail "installing .bin/reference failed"

secs=$(($(date +%s) - start))
printf '{"ok": true, "plutus": "%s", "ghc": "%s", "secs": %s}\n' "${PLUTUS_SHA:0:12}" "$GHC_VER" "$secs" >&3
