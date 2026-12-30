#!/usr/bin/env bash
# Builds IntersectMBO/plutus's `uplc`, at one commit, with the builtin verifyMlDsaSignature:
#
#   build.sh BIN WORK                writes BIN/uplc
#   build.sh --unpatched BIN WORK    writes BIN/uplc as it is at that commit, to compare with
#
# WORK holds everything else: sources, cabal's store, the C libraries. A later run, of either kind,
# reuses it and builds only what has changed. The first run takes 30 to 40 minutes and 4 GB.
#
# The builtin is verifyMlDsaSignature.patch. It calls the Haskell package in ../haskell, which
# compiles the C library in ../c. Its price is in price.json.
#
# Linux on x86_64 or aarch64; elsewhere use the Dockerfile. Where passwordless sudo works (GitHub
# runners) it installs the packages it lacks with apt-get, and GHC and cabal with the image's ghcup;
# anywhere else it stops and names what is missing.
#
# From challenges/plutus-v4-cost-redteam/judge/build.sh. Its build of plutus (the shallow fetch and
# the cabal.project rewrite) comes from Cerkoryn's scaffold for that challenge, Apache-2.0.
set -euo pipefail

PLUTUS_URL=https://github.com/IntersectMBO/plutus.git
PLUTUS_SHA=3aa9fa516d6a741bd9cf4eb286120101e9780160
SECP_URL=https://github.com/bitcoin-core/secp256k1.git
SECP_SHA=0cdc758a56360bf58a851fe91085a327ec97685a # v0.6.0
BLST_URL=https://github.com/supranational/blst.git
BLST_SHA=8c7db7fe8d2ce6e76dc398ebd4d475c0ec564355 # v0.3.14
GHC_VERSION=9.6.7
CABAL_VERSION=3.16.0.0
PACKAGES="autoconf automake build-essential ca-certificates curl git libffi-dev libgmp-dev libncurses-dev libsodium-dev libtool pkg-config python3 zlib1g-dev"

die() {
    printf 'build.sh: %s\n' "$*" >&2
    exit 1
}

kind=patched
if [ "${1:-}" = --unpatched ]; then
    kind=unpatched
    shift
fi
[ $# = 2 ] || die "usage: build.sh [--unpatched] BIN WORK"
[ "$(uname -s)" = Linux ] || die "needs Linux; this is $(uname -s)"
# The dynamic loader is the one library whose name depends on the machine.
case "$(uname -m)" in
x86_64) loader=ld-linux-x86-64.so.2 ;;
aarch64) loader=ld-linux-aarch64.so.1 ;;
*) die "needs x86_64 or aarch64; this is $(uname -m)" ;;
esac
here=$(cd "$(dirname "$0")" && pwd)
outcome=$(cd "$here/.." && pwd)
mkdir -p "$1" "$2"
bin=$(cd "$1" && pwd)
work=$(cd "$2" && pwd)

# The caller's environment must not change the build.
unset CC CFLAGS CPPFLAGS LDFLAGS LIBS CPATH C_INCLUDE_PATH LIBRARY_PATH \
    AR LD NM RANLIB CONFIG_SITE MAKEFLAGS \
    LD_LIBRARY_PATH PKG_CONFIG PKG_CONFIG_PATH PKG_CONFIG_LIBDIR \
    GHC_PACKAGE_PATH GHC_ENVIRONMENT GHCRTS CABAL_CONFIG CABAL_BUILDDIR \
    GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX
export LC_ALL=C.UTF-8
export CABAL_DIR=$work/cabal

### Tools

can_install() { sudo -n true 2>/dev/null; }

missing_packages() {
    for p in $PACKAGES; do
        [ "$(dpkg-query -W -f='${db:Status-Status}' "$p" 2>/dev/null)" = installed ] || printf ' %s' "$p"
    done
}
need=$(missing_packages)
if [ -n "$need" ] && can_install; then
    echo "build.sh: installing$need"
    export DEBIAN_FRONTEND=noninteractive
    # shellcheck disable=SC2086 # $need: words
    sudo -n apt-get install -y --no-install-recommends $need ||
        { sudo -n apt-get update && sudo -n apt-get install -y --no-install-recommends $need; } ||
        die "apt-get install$need failed"
    need=$(missing_packages)
fi
[ -z "$need" ] || die "missing packages:$need (Ubuntu 24.04: apt-get install$need)"

is_ghc() { [ "$("$1" --numeric-version 2>/dev/null)" = "$GHC_VERSION" ]; }
is_cabal() { [ "$("$1" --numeric-version 2>/dev/null)" = "$CABAL_VERSION" ]; }
# from_ghcup <tool> <version>: its path, once ghcup has it. The default
# versions of the machine stay as they are.
from_ghcup() {
    command -v ghcup >/dev/null 2>&1 || return 1
    if ! ghcup whereis "$1" "$2" >/dev/null 2>&1; then
        can_install || return 1
        ghcup install "$1" "$2" >&2 || return 1
    fi
    ghcup whereis "$1" "$2" 2>/dev/null
}
ghc=$(command -v "ghc-$GHC_VERSION" || command -v ghc || true)
is_ghc "$ghc" || ghc=$(from_ghcup ghc "$GHC_VERSION") || ghc=""
is_ghc "$ghc" || die "missing GHC $GHC_VERSION (ghcup install ghc $GHC_VERSION)"
cabal=$(command -v cabal || true)
is_cabal "$cabal" || cabal=$(from_ghcup cabal "$CABAL_VERSION") || cabal=""
is_cabal "$cabal" || die "missing cabal $CABAL_VERSION (ghcup install cabal $CABAL_VERSION)"
echo "build.sh: $ghc, $cabal"

# How many modules compile at once: one for each CPU, and at most one for each
# 3 GB of memory, since plutus-core's largest modules take that much. Each stage
# of the build below gives it to cabal or to GHC, never to both, or the two
# would multiply.
jobs=$(nproc)
by_memory=$(awk '/^MemTotal:/ { print int($2 / 3000000) }' /proc/meminfo)
[ "$jobs" -le "$by_memory" ] || jobs=$by_memory
[ "$jobs" -ge 1 ] || jobs=1

### Sources, by commit

# checkout <directory> <url> <commit>
checkout() {
    if [ "$(git -C "$1" rev-parse HEAD 2>/dev/null)" = "$3" ]; then return; fi
    git init -q "$1"
    git -C "$1" fetch -q --depth 1 "$2" "$3"
    git -C "$1" checkout -q --detach FETCH_HEAD
    [ "$(git -C "$1" rev-parse HEAD)" = "$3" ] || die "$2 gave another commit than $3"
}
tree=$work/plutus-$kind
checkout "$tree" "$PLUTUS_URL" "$PLUTUS_SHA"
# As it was: an earlier run's patch and price go. --index below makes git know the patch's new file
# too, so that this removes it.
git -C "$tree" reset -q --hard "$PLUTUS_SHA"
checkout "$work/secp256k1" "$SECP_URL" "$SECP_SHA"
checkout "$work/blst" "$BLST_URL" "$BLST_SHA"

### C libraries
#
# $clibs/lib has libsecp256k1 and blst as shared libraries too: GHC loads
# them while it compiles modules that use Template Haskell. $clibs/static has
# the archives alone, and uplc is linked with it first, so the linker finds no
# shared library to prefer there.

clibs=$work/clibs
commits="secp256k1 $SECP_SHA, blst $BLST_SHA"
# cabal's store has packages compiled with them, and cabal does not notice a change in them.
[ ! -f "$clibs/done" ] || [ "$(cat "$clibs/done")" = "$commits" ] ||
    die "$clibs is not of this script's commits ($commits): give another WORK"
if [ ! -f "$clibs/done" ]; then
    (
        cd "$work/secp256k1"
        ./autogen.sh
        ./configure --prefix="$clibs" --libdir="$clibs/lib" --with-pic \
            --enable-static --enable-shared --enable-module-schnorrsig \
            --disable-tests --disable-exhaustive-tests --disable-benchmark
        make -j"$jobs"
        make install
    )
    (
        # Not its build.sh: on a CPU with ADX that compiles the ADX code alone,
        # which dies on a CPU without. __BLST_PORTABLE__ picks at run time.
        cd "$work/blst"
        cc -O2 -fno-builtin -fPIC -Wall -Wextra -Werror -D__BLST_PORTABLE__ -c src/server.c build/assembly.S
        ar rcs libblst.a server.o assembly.o
        cc -shared -o libblst.so server.o assembly.o -Wl,-Bsymbolic
        cp libblst.a libblst.so "$clibs/lib/"
        cp bindings/blst.h bindings/blst_aux.h "$clibs/include/"
        cat >"$clibs/lib/pkgconfig/libblst.pc" <<PC
Name: libblst
Description: BLS12-381
Version: 0.3.14
Cflags: -I$clibs/include
Libs: -L$clibs/lib -lblst
PC
    )
    mkdir -p "$clibs/static"
    cp "$clibs/lib/libsecp256k1.a" "$clibs/lib/libblst.a" \
        "$(pkg-config --variable=libdir libsodium)/libsodium.a" "$clibs/static/"
    printf '%s\n' "$commits" >"$clibs/done"
fi
export PKG_CONFIG_PATH=$clibs/lib/pkgconfig LD_LIBRARY_PATH=$clibs/lib

### The builtin

package=()
if [ "$kind" = patched ]; then
    git -C "$tree" apply --index "$here/verifyMlDsaSignature.patch"
    # The patch has the largest price there is, in steps and in memory, so that a tool that was built
    # without this step cannot look cheap.
    python3 -I - "$here/price.json" "$tree"/plutus-core/cost-model/data/builtinCostModel*.json <<'PY'
import json, pathlib, sys

price = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
if len(sys.argv) != 7:
    sys.exit(f"build.sh: {len(sys.argv) - 2} cost models, not 5")
for name in sys.argv[2:]:
    path = pathlib.Path(name)
    text = path.read_text(encoding="utf-8")
    for argument, field in (("intercept", "cpu_constant"), ("slope", "cpu_per_word"), ("arguments", "memory")):
        number = price[field]
        if type(number) is not int or not 0 < number < 2**63 - 1:
            sys.exit(f"build.sh: price.json: {field} is {number!r}")
        unset = f'"{argument}": {2**63 - 1}'
        if text.count(unset) != 1:
            sys.exit(f"build.sh: {path.name} has {text.count(unset)} of {unset}")
        text = text.replace(unset, f'"{argument}": {number}')
    path.write_text(text, encoding="utf-8")
PY

    # The package, copied into the tree with the C library its link `cbits` points to. cabal does
    # not see a change in a file that a C file includes. So after any change in ../c or ../haskell
    # the copy is a new one, and what cabal made of the old one goes too. Both go to WORK/old.
    pack() {
        tar -C "$outcome" --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u+rw,go-w \
            --exclude=c/build --exclude=c/test/gen/target --exclude=haskell/dist-newstyle -cf - c haskell
    }
    copy=$tree/mldsa44-verify
    key=$(pack | sha256sum)
    if [ "$(cat "$copy/KEY" 2>/dev/null)" != "$key" ]; then
        mkdir -p "$work/old"
        old=$(mktemp -d "$work/old/mldsa44-verify.XXXXXX")
        for made in "$tree"/dist-newstyle/build/*/ghc-*/mldsa44-verify-*; do
            [ ! -e "$made" ] || mv "$made" "$old/"
        done
        [ ! -e "$copy" ] || mv "$copy" "$old/copy"
        mkdir "$copy"
        pack | tar -C "$copy" -xf -
        printf '%s\n' "$key" >"$copy/KEY"
        echo "build.sh: a new copy of ../haskell and ../c"
    fi
    package=(mldsa44-verify/haskell)
fi

### uplc

# cabal takes the freeze file from its name: the project file's and .freeze.
cp "$here/cabal.project.freeze" "$tree/cabal.project.uplc.freeze"
cd "$tree"

# cabal.project without the workspace's other packages and what only they
# need (R, Coq), and without tests and benchmarks. It keeps the package
# repositories, the index states and the constraints. plutus-metatheory stays:
# uplc depends on it, and without it here cabal would take a released one.
python3 -I - "$clibs/static" ${package[@]+"${package[@]}"} <<'PY'
import pathlib, sys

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
        continue
    if head == "source-repository-package" and ("jaccokrijnen/plutus-cert" in block or "tweag/HaskellR" in block):
        seen.add("cert" if "plutus-cert" in block else "R")
        continue
    if head in ("tests: true", "benchmarks: true"):
        seen.add(head)
        kept.append(head.replace("true", "false") + "\n")
        continue
    if head == "package plutus-core" and "+with-inline-r" in block:
        seen.add("flags")
        kept.append("package plutus-core\n  flags: -with-inline-r -with-cert\n\n")
        continue
    kept.append(block)
cleaned = "".join(kept)
want = {"packages", "cert", "R", "tests: true", "benchmarks: true", "flags"}
if seen != want:
    sys.exit(f"build.sh: cabal.project has changed: {sorted(want ^ seen)}")
for needle in ("cardano-haskell-packages", "index-state:", "setup.optparse-applicative"):
    if needle not in cleaned:
        sys.exit(f"build.sh: cabal.project has no {needle}")
header = f"""packages:
  plutus-core
  plutus-tx
  plutus-ledger-api
  plutus-metatheory
  plutus-executables
{"".join(f"  {p}" + chr(10) for p in sys.argv[2:])}
package plutus-executables
  extra-lib-dirs: {sys.argv[1]}

"""
pathlib.Path("cabal.project.uplc").write_text(header + cleaned, encoding="utf-8")
PY

in_project=(--project-file=cabal.project.uplc --with-compiler="$ghc" --ghc-options="-j$jobs")
"$cabal" update "${in_project[@]}"
target=plutus-executables:exe:uplc
# The plan before the build. The freeze file binds the packages it names; one
# that it does not name (a dependency on this architecture alone, say) must
# not come in at whatever version cabal picks.
"$cabal" build -v1 --dry-run "${in_project[@]}" "$target" ||
    die "cabal cannot satisfy the frozen plan, cabal.project.freeze (its reason is above)"
# It also lists what uplc needs from outside the project, for stage 1.
python3 -I - >"$work/external" <<'PY' || die "cabal's plan is not the frozen one, cabal.project.freeze"
import json, re, sys

with open("cabal.project.uplc.freeze", encoding="utf-8") as f:
    frozen = set(re.findall(r"\bany\.(\S+) ==([0-9.]+)", f.read()))
with open("dist-newstyle/cache/plan.json", encoding="utf-8") as f:
    units = json.load(f)["install-plan"]
planned = {(u["pkg-name"], u["pkg-version"]) for u in units if u.get("style") != "local"}
for name, version in sorted(planned - frozen):
    print(f"build.sh: {name} {version} is not in the freeze file", file=sys.stderr)
if not planned or not planned <= frozen:
    sys.exit(1)

by_id = {u["id"]: u for u in units}
todo = [i for i, u in by_id.items() if u.get("style") == "local" and u.get("component-name") == "exe:uplc"]
needed = set()
while todo:
    i = todo.pop()
    if i not in needed:
        needed.add(i)
        for part in (by_id[i], *by_id[i].get("components", {}).values()):
            todo += part.get("depends", []) + part.get("exe-depends", [])
# cabal takes a package outside the project by name only, and then builds all of
# its planned components: name none that has one nobody here needs (a test
# library, say). Where such a package is needed, stage 2 builds what is left.
outside = {u["pkg-name"] for u in units if u["type"] == "configured" and u["style"] != "local"}
unneeded = {u["pkg-name"] for i, u in by_id.items() if i not in needed}
for name in sorted(outside - unneeded):
    print(name)
PY
mapfile -t external <"$work/external"
[ "${#external[@]}" -gt 0 ] || die "cabal's plan has no package from outside the project"

# Stage 1: the packages named above, most of those from outside the project, $jobs
# side by side. cabal gives --ghc-options to the project's own packages only, so
# -j$jobs does not reach the GHCs here. The option stays because both stages must
# have the same configuration.
"$cabal" build -v1 -j"$jobs" "${in_project[@]}" "${external[@]}" ||
    die "stage 1 of the build failed: packages from outside the project (cabal's reason is above)"
# Stage 2: what is left, one package at a time: a few from outside the project, and
# the project's own, whose modules GHC compiles $jobs side by side.
"$cabal" build -v1 -j1 "${in_project[@]}" "$target" ||
    die "stage 2 of the build failed: the project's own packages, or one that stage 1 left (cabal's reason is above)"
built=$("$cabal" list-bin -v0 "${in_project[@]}" "$target")
new=$bin/uplc.new
strip -o "$new" "$built"
chmod 755 "$new"

### Checks, and then its name

# Every library it needs is one that ubuntu:24.04 has a package for: see the Dockerfile.
unset LD_LIBRARY_PATH
libraries=$(ldd "$new") || die "ldd cannot read $new"
while read -r name _; do
    case "${name##*/}" in
    "$loader" | linux-vdso.so.1 | libc.so.6 | libm.so.6 | libgmp.so.10 | libtinfo.so.6 | libz.so.1 | \
        libstdc++.so.6 | libgcc_s.so.1) ;;
    *) die "$new needs $name" ;;
    esac
done <<<"$libraries"
has=$("$new" print-builtin-signatures | grep -c '^verifyMlDsaSignature ' || true)
[ "$kind:$has" = patched:1 ] || [ "$kind:$has" = unpatched:0 ] || die "the $kind $new lists verifyMlDsaSignature $has times"
mv "$new" "$bin/uplc"
echo "build.sh: built the $kind uplc: $bin/uplc"
