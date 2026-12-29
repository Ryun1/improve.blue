#!/usr/bin/env bash
# Puts the reference's binary in .bin/reference, and sees to the toolchain that
# build.sh compiles a candidate with: $HOME/.cache/cb-plutus-v4-value-builtins,
#
#   ghc/     GHC 9.6.7, without its profiling libraries and documentation
#   cabal/   cabal 3.16 (bin/) and its CABAL_DIR: package index, built packages
#   lib/     libsodium, libsecp256k1 and blst: shared/ (GHC loads them while it
#            compiles), static/ (the harness is linked with them), include/
#   plutus/  the clone at the pinned commit, the harness, the reference's build
#            (dist-ref, reference) and a warm build for candidates (dist-cand)
#   env      the environment both builds ran in; build.sh uses it too
#   KEY      written last: the hash of what decides all this
#
# With that KEY there, this script takes seconds: scripts/ci/get-toolchain.sh
# unpacks a prebuilt toolchain in CI. Without it, everything is built here,
# which takes over half an hour. The path is fixed, since GHC's package database
# holds absolute paths. In a directory with another KEY, or none, what is missing
# or has another pin is built, and the rest kept; delete it to start afresh.
#
# This is where trust enters the toolchain. GHC and cabal are checked against a
# sha256; plutus, secp256k1 and blst against a commit. The Haskell packages come
# from Hackage and CHaP at the index state in plutus's cabal.project, and the
# rest from Ubuntu's archive. No submission's code is compiled here.
#
# Linux on x86_64 or aarch64. Where passwordless sudo works (GitHub runners) it
# installs the Ubuntu packages it lacks; anywhere else it names them and stops.
#
# From Cerkoryn's scaffold for this challenge, Apache-2.0 (NOTICE).
set -euo pipefail

PLUTUS_URL=https://github.com/IntersectMBO/plutus.git
PLUTUS_SHA=3aa9fa516d6a741bd9cf4eb286120101e9780160
SECP_URL=https://github.com/bitcoin-core/secp256k1.git
SECP_SHA=0cdc758a56360bf58a851fe91085a327ec97685a # v0.6.0
BLST_URL=https://github.com/supranational/blst.git
BLST_SHA=8c7db7fe8d2ce6e76dc398ebd4d475c0ec564355 # v0.3.14
GHC_VERSION=9.6.7
GHC_URL=https://downloads.haskell.org/~ghc/9.6.7
CABAL_URL=https://downloads.haskell.org/~ghcup/unofficial-bindists/cabal/3.16.0.0-p1
# What build.sh and the judge need on every run, and what only a full build does.
PACKAGES="build-essential libgmp-dev pkg-config python3 valgrind"
BUILD_PACKAGES="autoconf automake ca-certificates curl git libsodium-dev libtool xz-utils"

exec 1>&2 # all of this is a log; cb quotes stderr's last lines when setup fails

die() {
    printf 'setup.sh: %s\n' "$*"
    exit 1
}

cd "$(dirname "$0")"
here=$PWD

case "$(uname -s) $(uname -m)" in
"Linux x86_64")
    ghc_archive=ghc-9.6.7-x86_64-ubuntu22_04-linux.tar.xz
    ghc_sha256=a1fa8c17692b229e3cb46515750f621e52d8914be999b61b50cb0b244eb03e6a
    cabal_archive=cabal-install-3.16.0.0-p1-x86_64-linux-glibc.tar.xz
    cabal_sha256=d65b0c155b5877971c241dc32b42acf0c92621789f356cd390afaea778c421b5
    loader=ld-linux-x86-64.so.2
    ;;
"Linux aarch64")
    ghc_archive=ghc-9.6.7-aarch64-deb10-linux.tar.xz
    ghc_sha256=3cfa843687856de304a946dbe849a497c4fdad021f0275628b8ca7b55ccf8082
    cabal_archive=cabal-install-3.16.0.0-p1-aarch64-linux-deb10.tar.xz
    cabal_sha256=ddb068bbc6c499c1261e43b7b06327de6feb81687f7e92cf1a20316111fdd6ea
    loader=ld-linux-aarch64.so.1
    ;;
*) die "this challenge needs Linux on x86_64 or aarch64 (it scores with Valgrind); this is $(uname -s) $(uname -m). Use a Linux machine, VM or container" ;;
esac
[ -n "${HOME:-}" ] || die "HOME is not set"

### Ubuntu packages

# want <package>...: installs those that are missing.
want() {
    local p need=""
    for p in "$@"; do
        [ "$(dpkg-query -W -f='${db:Status-Status}' "$p" 2>/dev/null)" = installed ] || need="$need $p"
    done
    [ -n "$need" ] || return 0
    sudo -n true 2>/dev/null || die "missing packages:$need (Ubuntu 24.04: apt-get install$need)"
    echo "setup.sh: installing$need"
    export DEBIAN_FRONTEND=noninteractive
    # shellcheck disable=SC2086 # $need: words
    sudo -nE apt-get install -y --no-install-recommends $need ||
        { sudo -n apt-get update && sudo -nE apt-get install -y --no-install-recommends $need; } ||
        die "apt-get install$need failed"
}
# shellcheck disable=SC2086 # words
want $PACKAGES

### The toolchain, unless it is there already

# The key is what scripts/ci/lib.sh's toolchain_key computes (MAINTAINING.md,
# "Prebuilt toolchains").
set -- setup.sh build.sh packages.txt harness baseline
links=$(find "$@" -type l) || die "a file of the challenge is missing"
[ -z "$links" ] || die "symlinks among the toolchain's sources: $links"
key=$(find "$@" -type f ! -name .DS_Store -exec shasum -a 256 {} + | LC_ALL=C sort | shasum -a 256 | cut -c1-16)

D=$HOME/.cache/cb-plutus-v4-value-builtins
mkdir -p "$HOME/.cache"
# cb preflight sets up several workspaces: one of them builds, the others wait.
exec 9>"$D.lock"
flock 9

# fetch <url> <sha256> <file>
fetch() {
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 -o "$3" "$1" || die "cannot download $1"
    echo "$2  $3" | sha256sum -c --quiet || die "$1 is not the pinned file"
}

# checkout <directory> <url> <commit> [<subdirectory>]: that commit, or of its
# directories only the one named.
checkout() {
    if [ "$(git -C "$1" rev-parse HEAD 2>/dev/null)" != "$3" ]; then
        git init -q "$1"
        [ -z "${4:-}" ] || git -C "$1" sparse-checkout set "$4"
        git -C "$1" fetch -q --depth 1 "$2" "$3"
        git -C "$1" checkout -q --detach FETCH_HEAD
    fi
    [ "$(git -C "$1" rev-parse HEAD)" = "$3" ] || die "$2 gave another commit than $3"
    [ -z "$(git -C "$1" status --porcelain --untracked-files=no)" ] || die "$1 has been modified"
}

# has <directory> <pin>: it was installed whole, from that pin.
has() { [ "$(cat "$D/$1/installed" 2>/dev/null)" = "$2" ]; }

get_ghc() { # <scratch directory>
    echo "setup.sh: GHC $GHC_VERSION"
    fetch "$GHC_URL/$ghc_archive" "$ghc_sha256" "$1/ghc.tar.xz"
    mkdir "$1/ghc"
    tar -xJf "$1/ghc.tar.xz" -C "$1/ghc" --strip-components=1
    # Over half of its size, and nothing here uses them.
    find "$1/ghc" -type f \( -name '*.p_hi' -o -name '*_p.a' \) -delete
    rm -rf "$1/ghc/doc" "$D/ghc"
    (
        cd "$1/ghc"
        ./configure --prefix="$D/ghc"
        make install
    )
    echo "$ghc_sha256" >"$D/ghc/installed"
}

get_cabal() { # <scratch directory>
    echo "setup.sh: cabal"
    fetch "$CABAL_URL/$cabal_archive" "$cabal_sha256" "$1/cabal.tar.xz"
    mkdir -p "$D/cabal/bin"
    tar -xJf "$1/cabal.tar.xz" -C "$D/cabal/bin" cabal
    echo "$cabal_sha256" >"$D/cabal/installed"
}

# The harness is linked with lib/static first, where the linker finds no shared
# library to prefer: verify and bench run it as `nobody`, on a machine that may
# have none of the three.
get_lib() { # <scratch directory>
    echo "setup.sh: libsodium, libsecp256k1, blst"
    rm -rf "${D:?}/lib"
    mkdir -p "$D/lib/shared/pkgconfig" "$D/lib/static" "$D/lib/include"
    checkout "$1/secp256k1" "$SECP_URL" "$SECP_SHA"
    checkout "$1/blst" "$BLST_URL" "$BLST_SHA"
    (
        cd "$1/secp256k1"
        ./autogen.sh
        ./configure --prefix="$D/lib" --libdir="$D/lib/shared" --with-pic \
            --enable-static --enable-shared --enable-module-schnorrsig \
            --disable-tests --disable-exhaustive-tests --disable-benchmark
        make -j"$jobs"
        make install
        # Not its build.sh: on a CPU with ADX that compiles the ADX code alone,
        # which dies on a CPU without. __BLST_PORTABLE__ picks at run time.
        cd "$1/blst"
        cc -O2 -fno-builtin -fPIC -Wall -Wextra -Werror -D__BLST_PORTABLE__ -c src/server.c build/assembly.S
        ar rcs "$D/lib/static/libblst.a" server.o assembly.o
        cc -shared -o "$D/lib/shared/libblst.so" server.o assembly.o -Wl,-Bsymbolic
        cp bindings/blst.h bindings/blst_aux.h "$D/lib/include/"
    )
    mv "$D/lib/shared/libsecp256k1.a" "$D/lib/static/"
    # Ubuntu's libsodium, copied, so that no later run needs its -dev package.
    local sodium
    sodium=$(pkg-config --variable=libdir libsodium)
    cp "$sodium/libsodium.a" "$D/lib/static/"
    cp -P "$sodium"/libsodium.so* "$D/lib/shared/"
    cp -R /usr/include/sodium.h /usr/include/sodium "$D/lib/include/"
    pc libsodium "$(pkg-config --modversion libsodium)" sodium
    pc libblst 0.3.14 blst
    echo "$SECP_SHA $BLST_SHA" >"$D/lib/installed"
}
pc() { # <package> <version> <library>
    cat >"$D/lib/shared/pkgconfig/$1.pc" <<PC
Name: $1
Description: $1
Version: $2
Cflags: -I$D/lib/include
Libs: -L$D/lib/shared -l$3
PC
}

# project <name> <plutus-core's directory>: cabal.project.<name>, plutus's own
# without the workspace's other packages and what only they need (R, Coq), and
# without tests and benchmarks. It keeps the package repositories, the index
# states and the constraints.
project() {
    python3 -I - "$1" "$2" "$jobs" "$D/lib/static" <<'PY'
import pathlib, sys

name, core, jobs, static = sys.argv[1:]
lines = pathlib.Path("cabal.project").read_text(encoding="utf-8").splitlines(keepends=True)
stanzas, cur = [], []
for ln in lines:
    is_top = bool(ln.strip()) and not ln[0].isspace() and not ln.startswith("--")
    if is_top and cur:
        stanzas.append(cur)
        cur = [ln]
    else:
        cur.append(ln)
stanzas.append(cur)
kept, seen = [], set()
for st in stanzas:
    block = "".join(st)
    head = next((l.strip() for l in st if l.strip() and not l.lstrip().startswith("--")), "")
    if head.startswith("packages:"):
        seen.add("packages")
    elif head == "source-repository-package" and "jaccokrijnen/plutus-cert" in block:
        seen.add("cert")
    elif head == "source-repository-package" and "tweag/HaskellR" in block:
        seen.add("R")
    elif head in ("tests: true", "benchmarks: true"):
        seen.add(head)
        kept.append(head.replace("true", "false") + "\n")
    elif head == "package plutus-core" and "+with-inline-r" in block:
        seen.add("flags")
        kept.append("package plutus-core\n  flags: -with-inline-r -with-cert\n\n")
    else:
        kept.append(block)
cleaned = "".join(kept)
want = {"packages", "cert", "R", "tests: true", "benchmarks: true", "flags"}
if seen != want:
    sys.exit(f"setup.sh: cabal.project has changed: {sorted(want ^ seen)}")
for needle in ("cardano-haskell-packages", "index-state:", "setup.optparse-applicative"):
    if needle not in cleaned:
        sys.exit(f"setup.sh: cabal.project has no {needle}")
header = f"""-- Written by setup.sh.
packages:
  {core}
  plutus-v4-value-harness

jobs: {jobs}

program-options
  ghc-options: -j{jobs}

package plutus-v4-value-harness
  extra-lib-dirs: {static}

"""
pathlib.Path(f"cabal.project.{name}").write_text(header + cleaned, encoding="utf-8")
PY
}

# in_env <command>...: runs it in plutus/, in the environment that build.sh has.
# shellcheck disable=SC2016 # for the inner shell
in_env() { env -i HOME="$HOME" bash -c '. "$0" && cd "$1" && shift && "$@"' "$D/env" "$D/plutus" "$@"; }

build_toolchain() {
    # shellcheck disable=SC2086 # words
    want $BUILD_PACKAGES
    # One job for each CPU, and for each 3 GB of memory: plutus-core's largest
    # modules take that much.
    local by_memory name dir src f try
    jobs=$(nproc)
    by_memory=$(awk '/^MemTotal:/ { print int($2 / 3000000) }' /proc/meminfo)
    [ "$jobs" -le "$by_memory" ] || jobs=$by_memory
    [ "$jobs" -ge 1 ] || jobs=1
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT

    mkdir -p "$D"
    checkout "$D/plutus" "$PLUTUS_URL" "$PLUTUS_SHA" plutus-core
    has ghc "$ghc_sha256" || get_ghc "$tmp"
    has cabal "$cabal_sha256" || get_cabal "$tmp"
    has lib "$SECP_SHA $BLST_SHA" || get_lib "$tmp"
    cat >"$D/env" <<ENV
export PATH=$D/ghc/bin:$D/cabal/bin:/usr/bin:/bin LC_ALL=C.UTF-8 CABAL_DIR=$D/cabal
export PKG_CONFIG_LIBDIR=$D/lib/shared/pkgconfig LD_LIBRARY_PATH=$D/lib/shared
ENV
    [ "$(in_env ghc --numeric-version)" = "$GHC_VERSION" ] || die "GHC does not run, or is not $GHC_VERSION"

    # cand/ holds a copy of each package that a patch may touch; build.sh puts
    # the candidate's files into it.
    rm -rf "$D/plutus/cand" "$D/plutus/plutus-v4-value-harness"
    mkdir "$D/plutus/cand"
    cp -R harness "$D/plutus/plutus-v4-value-harness"
    while read -r name dir src; do
        case "$name" in '' | '#'*) continue ;; esac
        find "baseline/$src" -type f | while read -r f; do
            cmp "$f" "$D/plutus/$dir/${f#baseline/}" || exit 1
        done || die "baseline/$src is not plutus's at the pinned commit"
        cp -a "$D/plutus/$dir" "$D/plutus/cand/$name"
    done <packages.txt

    cd "$D/plutus"
    project ref plutus-core
    project cand cand/plutus-core
    for try in 1 2 3; do
        if in_env cabal update --project-file=cabal.project.ref; then break; fi
        # Not fatal: an index that is there already may reach the index state.
        echo "setup.sh: cabal update failed ($try of 3)"
        sleep $((try * 10))
    done
    echo "setup.sh: the reference"
    in_env cabal build -v1 --project-file=cabal.project.ref --builddir=dist-ref exe:plutus-v4-value-harness
    cp "$(in_env cabal list-bin -v0 --project-file=cabal.project.ref --builddir=dist-ref exe:plutus-v4-value-harness)" reference
    check_libraries reference
    # As build.sh does it: with every dependency built, that needs no network.
    echo "setup.sh: the warm build for candidates"
    in_env cabal build -v1 --offline --project-file=cabal.project.cand --builddir=dist-cand exe:plutus-v4-value-harness
    # The compressed copy of the index: only an update would read it.
    rm -f "$D"/cabal/packages/*/01-index.tar.gz
    cd "$here"
    printf '%s\n' "$key" >"$D/KEY"
}

# check_libraries <binary>: it needs no shared library that a machine may lack.
check_libraries() {
    local libraries name
    libraries=$(ldd "$1") || die "ldd cannot read $1"
    printf '%s\n' "$libraries"
    while read -r name _; do
        case "${name##*/}" in
        "$loader" | linux-vdso.so.1 | libc.so.6 | libm.so.6 | libgmp.so.10 | libstdc++.so.6 | libgcc_s.so.1) ;;
        *) die "$1 needs $name" ;;
        esac
    done <<<"$libraries"
}

if [ "$(cat "$D/KEY" 2>/dev/null)" != "$key" ]; then
    rm -f "$D/KEY"
    build_toolchain
fi

# Not part of the key, so looked at each time.
for f in cost-model/*; do
    cmp "$f" "$D/plutus/plutus-core/cost-model/data/${f##*/}" || die "$f is not plutus's at the pinned commit"
done

mkdir -p .bin
cp "$D/plutus/reference" .bin/reference
chmod 755 .bin/reference
echo "setup.sh: toolchain $key is in $D"
