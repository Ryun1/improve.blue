#!/usr/bin/env bash
# Trusted setup for plutus-v4-cost-redteam.
# Installs/verifies GHC 9.6.7, Cabal, Valgrind, and Cardano C libraries, builds
# pinned Haskell `uplc` (with -rtsopts so +RTS -V0 -RTS eliminates Callgrind
# timer jitter), and optionally builds Amaru (Rust) & Dingo (Go plutigo)
# secondary diagnostic runners when CB_SECONDARY=1.
# Submissions are Flat UPLC data only and are NEVER executed during setup.
#
# stdout: one JSON object {"ok": true, ...} or {"ok": false, "detail": "..."}
# (or plain mock notice under --mock). Everything else goes to stderr.
set -uo pipefail
CDPATH='' cd -- "$(dirname -- "$0")"

start=$(date +%s)

json_str() {
    printf '"%s"' "$(printf '%s' "$1" | tr '\n\r\t' '   ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
}
fail() {
    printf 'setup failed: %s\n' "$*" >&2
    printf '{"ok": false, "detail": %s}\n' "$(json_str "setup.sh: $*")"
    exit 2
}

command -v python3 >/dev/null || fail "install Python 3.11+"
python3 -I -B -c 'import tomllib' || fail "install Python 3.11+"

# Always verify pinned cost-model hashes, limits, and baseline self-check first.
./verifier/run --mock baseline/program.flat.hex >/dev/null ||
    fail "pinned cost-model hashes, limits, or baseline check failed"

if [[ ${CB_MOCK:-0} == 1 || ${1:-} == --mock ]]; then
    echo "Mock self-check passed. No native evaluators built."
    exit 0
fi

exec 3>&1 1>&2

PLUTUS_SHA="3aa9fa516d6a741bd9cf4eb286120101e9780160"
AMARU_SHA="39c82af9b23e2d611f1eac4a905b5e421c755631"
DINGO_SHA="391dc48653fb2aeac41394fac8921140058626cd"
EXPECTED_GHC="9.6.7"
EXPECTED_CABAL="3.16.0.0"
SECP_TAG="v0.6.0"
BLST_TAG="v0.3.14"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/plutus-v4-cost-redteam"

export PATH="$HOME/.ghcup/bin:$PATH"

# 1. Auto-install missing Ubuntu 24.04 runner packages when passwordless sudo works.
missing_sys=""
for t in valgrind pkg-config git gcc; do
    command -v "$t" >/dev/null 2>&1 || missing_sys="$missing_sys $t"
done
pkg-config --exists libsodium 2>/dev/null || missing_sys="$missing_sys libsodium-dev"
if [[ -n "$missing_sys" ]] && sudo -n true 2>/dev/null; then
    echo "setup.sh: installing system packages via apt-get ($missing_sys)"
    export DEBIAN_FRONTEND=noninteractive
    sudo -n apt-get update &&
        sudo -n apt-get install -y --no-install-recommends \
            valgrind libsodium-dev libgmp-dev libnuma-dev libncurses-dev \
            pkg-config autoconf automake libtool build-essential curl git ||
        fail "apt-get install failed"
fi

# 2. Build Cardano C libraries into /usr/local on runners when absent.
if { ! pkg-config --exists libsecp256k1 2>/dev/null || ! pkg-config --exists 'libblst >= 0.3.14' 2>/dev/null; } &&
    sudo -n true 2>/dev/null; then
    clibs_tmp=$(mktemp -d)
    jobs=$(nproc 2>/dev/null || echo 4)
    if ! pkg-config --exists libsecp256k1 2>/dev/null; then
        git clone -q --depth 1 --branch "$SECP_TAG" https://github.com/bitcoin-core/secp256k1.git "$clibs_tmp/secp256k1" &&
            (cd "$clibs_tmp/secp256k1" && ./autogen.sh &&
                ./configure --prefix=/usr/local --enable-module-schnorrsig --enable-experimental \
                    --disable-tests --disable-exhaustive-tests --disable-benchmark &&
                make -j"$jobs" && sudo -n make install) || { rm -rf "$clibs_tmp"; fail "building libsecp256k1 failed"; }
    fi
    if ! pkg-config --exists 'libblst >= 0.3.14' 2>/dev/null; then
        git clone -q --depth 1 --branch "$BLST_TAG" https://github.com/supranational/blst.git "$clibs_tmp/blst" &&
            (cd "$clibs_tmp/blst" && ./build.sh -shared) || { rm -rf "$clibs_tmp"; fail "building libblst failed"; }
        cat >"$clibs_tmp/libblst.pc" <<'EOF'
prefix=/usr/local
exec_prefix=${prefix}
libdir=${exec_prefix}/lib
includedir=${prefix}/include

Name: libblst
Description: Multilingual BLS12-381 signature library
URL: https://github.com/supranational/blst
Version: 0.3.14
Cflags: -I${includedir}
Libs: -L${libdir} -lblst
EOF
        sudo -n mkdir -p /usr/local/lib/pkgconfig /usr/local/include &&
            sudo -n cp "$clibs_tmp/blst/libblst.a" "$clibs_tmp/blst/libblst.so" /usr/local/lib/ &&
            sudo -n cp "$clibs_tmp/blst/bindings/blst.h" "$clibs_tmp/blst/bindings/blst_aux.h" /usr/local/include/ &&
            sudo -n cp "$clibs_tmp/libblst.pc" /usr/local/lib/pkgconfig/libblst.pc ||
            { rm -rf "$clibs_tmp"; fail "installing libblst failed"; }
    fi
    sudo -n ldconfig || true
    rm -rf "$clibs_tmp"
    export PKG_CONFIG_PATH="/usr/local/lib/pkgconfig:${PKG_CONFIG_PATH:-}"
fi

# 3. Install GHC 9.6.7 + Cabal via ghcup on runners if missing (only when uplc not yet cached).
if [[ ! -x "$CACHE/$PLUTUS_SHA/haskell" ]]; then
    if ! command -v ghc >/dev/null 2>&1 || [[ "$(ghc --numeric-version 2>/dev/null || true)" != "$EXPECTED_GHC" ]] || ! command -v cabal >/dev/null 2>&1; then
        if ! command -v ghcup >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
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
            ghcup install ghc "$EXPECTED_GHC" --set || fail "ghcup install ghc failed"
            ghcup install cabal "$EXPECTED_CABAL" --set || fail "ghcup install cabal failed"
            export PATH="$HOME/.ghcup/bin:$PATH"
        fi
    fi
fi

required() {
    for tool in "$@"; do
        command -v "$tool" >/dev/null || fail "missing $tool (install it or use ./setup.sh --mock for offline self-tests)"
    done
}

required valgrind
if [[ ! -x "$CACHE/$PLUTUS_SHA/haskell" ]]; then
    required git ghc cabal pkg-config
    GHC_VER="$(ghc --numeric-version)"
    if [[ "$GHC_VER" != "$EXPECTED_GHC" && "${CB_ALLOW_ANY_GHC:-0}" != 1 ]]; then
        fail "expected GHC $EXPECTED_GHC, found $GHC_VER (plutus-executables requires GHC 9.6.x; set CB_ALLOW_ANY_GHC=1 to override)"
    fi
    for lib in libsodium libsecp256k1 libblst; do
        pkg-config --exists "$lib" || fail "missing system library $lib (install libsodium-dev, libsecp256k1, libblst)"
    done
fi
if [[ "${CB_SECONDARY:-0}" == 1 ]]; then
    required git cargo go
fi

build_haskell() (
    set -euo pipefail
    local dest="$CACHE/$PLUTUS_SHA"
    [[ ! -x "$dest/haskell" ]] || exit 0
    mkdir -p "$dest"
    local tmp
    tmp=$(mktemp -d "$dest/build.XXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    cd "$tmp"
    git init -q
    git fetch --depth 1 https://github.com/IntersectMBO/plutus.git "$PLUTUS_SHA"
    git checkout -q --detach FETCH_HEAD
    [[ "$(git rev-parse HEAD)" == "$PLUTUS_SHA" ]] || fail "wrong IntersectMBO/plutus revision"

    python3 - "$tmp" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
lines = (p / "cabal.project").read_text(encoding="utf-8").splitlines(keepends=True)
stanzas, cur = [], []
for ln in lines:
    is_top = bool(ln) and not ln[0].isspace() and not ln.startswith("--")
    if is_top and cur:
        stanzas.append(cur); cur = [ln]
    else:
        cur.append(ln)
if cur:
    stanzas.append(cur)
kept = []
for st in stanzas:
    block = "".join(st)
    head = next((l.strip() for l in st if l.strip() and not l.lstrip().startswith("--")), "")
    if head.startswith("packages:"):
        continue
    if head.startswith("source-repository-package") and ("jaccokrijnen/plutus-cert" in block or "tweag/HaskellR" in block):
        continue
    if head == "tests: true":
        kept.append("tests: false\n"); continue
    if head == "benchmarks: true":
        kept.append("benchmarks: false\n"); continue
    if head == "package plutus-core" and "+with-inline-r" in block:
        kept.append("package plutus-core\n  flags: -with-inline-r -with-cert\n\n"); continue
    kept.append(block)
cleaned = "".join(kept)
for needle in ("cardano-haskell-packages", "index-state:", "setup.optparse-applicative"):
    assert needle in cleaned, f"missing {needle}"
header = (
    "packages:\n  plutus-core\n  plutus-tx\n  plutus-ledger-api\n  plutus-executables\n\n"
    "package plutus-executables\n  ghc-options: -rtsopts\n\n"
)
(p / "cabal.project.uplc").write_text(header + cleaned, encoding="utf-8")
PY

    cabal update -v0 || true
    cabal build -v1 --project-file=cabal.project.uplc plutus-executables:exe:uplc
    cp "$(cabal list-bin --project-file=cabal.project.uplc plutus-executables:exe:uplc)" "$tmp/haskell"
    chmod 755 "$tmp/haskell"
    mv "$tmp/haskell" "$dest/haskell"
)

build_amaru() (
    set -euo pipefail
    local dest="$CACHE/$AMARU_SHA"
    [[ ! -x "$dest/amaru" ]] || exit 0
    mkdir -p "$dest"
    local tmp
    tmp=$(mktemp -d "$dest/build.XXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    cd "$tmp"
    git init -q
    git fetch --depth 1 https://github.com/pragma-org/uplc.git "$AMARU_SHA"
    git checkout -q --detach FETCH_HEAD
    [[ "$(git rev-parse HEAD)" == "$AMARU_SHA" ]] || fail "wrong pragma-org/uplc revision"
    mkdir -p crates/uplc/src/bin
    cat > crates/uplc/src/bin/redteam.rs <<'RS'
use amaru_uplc::{
    arena::Arena, binder::DeBruijn, constant::Constant, flat,
    machine::{ExBudget, PlutusVersion}, term::Term,
};
use std::time::Instant;

fn main() {
    let mut args = std::env::args().skip(1);
    let flat_bytes = std::fs::read(args.next().expect("flat path")).expect("read flat");
    let repeats: usize = args.next().expect("repeats").parse().expect("parse repeats");
    let budget = ExBudget { cpu: 10_000_000_000, mem: 16_500_000 };
    let t0 = Instant::now();
    for _ in 0..repeats {
        let arena = Arena::new();
        let p = flat::decode::<DeBruijn>(&arena, &flat_bytes, PlutusVersion::V3, 11)
            .expect("decode flat");
        let res = p.eval_version_budget(&arena, PlutusVersion::V3, budget);
        let term = res.term.expect("eval failed");
        assert!(matches!(term, Term::Constant(Constant::Unit)), "expected unit");
    }
    let elapsed_ns = t0.elapsed().as_nanos();
    println!("{}", elapsed_ns / (repeats as u128));
}
RS
    cargo build --locked --release -p amaru-uplc --bin redteam --target-dir "$tmp/target"
    cp "$tmp/target/release/redteam" "$tmp/amaru"
    chmod 755 "$tmp/amaru"
    mv "$tmp/amaru" "$dest/amaru"
)

build_dingo() (
    set -euo pipefail
    local dest="$CACHE/$DINGO_SHA/v4-pv12"
    [[ ! -x "$dest/dingo" ]] || exit 0
    mkdir -p "$dest"
    local tmp
    tmp=$(mktemp -d "$dest/build.XXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    cd "$tmp"
    git init -q
    git fetch --depth 1 https://github.com/blinklabs-io/plutigo.git "$DINGO_SHA"
    git checkout -q --detach FETCH_HEAD
    [[ "$(git rev-parse HEAD)" == "$DINGO_SHA" ]] || fail "wrong blinklabs-io/plutigo revision"
    mkdir -p cmd/redteam
    cat > cmd/redteam/main.go <<'GO'
package main

import (
    "fmt"
    "os"
    "strconv"
    "time"

    "github.com/blinklabs-io/plutigo/cek"
    "github.com/blinklabs-io/plutigo/lang"
    "github.com/blinklabs-io/plutigo/syn"
)

func main() {
    data, err := os.ReadFile(os.Args[1])
    if err != nil { panic(err) }
    n, err := strconv.Atoi(os.Args[2])
    if err != nil || n <= 0 { panic("invalid repeats") }
    p, err := syn.Decode[syn.DeBruijn](data)
    if err != nil { panic(err) }
    v := lang.LanguageVersionV4
    ctx := cek.NewDefaultEvalContext(v, cek.ProtoVersion{Major: 12})
    if ctx.SemanticsVariant != cek.SemanticsVariantE { panic("unexpected plutigo semantics") }
    t0 := time.Now()
    for i := 0; i < n; i++ {
        m := cek.NewMachine[syn.DeBruijn](v, 200, ctx)
        m.SetProgramVersion(p.Version)
        m.ExBudget = cek.ExBudget{Cpu: 10000000000, Mem: 16500000}
        result, err := m.Run(p.Term)
        if err != nil { panic(err) }
        c, ok := result.(*syn.Constant)
        if !ok { panic("expected constant") }
        if _, ok := c.Con.(*syn.Unit); !ok { panic("expected unit") }
    }
    fmt.Println(time.Since(t0).Nanoseconds() / int64(n))
}
GO
    go build -mod=readonly -o "$tmp/dingo" ./cmd/redteam
    chmod 755 "$tmp/dingo"
    mv "$tmp/dingo" "$dest/dingo"
)

build_haskell || fail "Haskell uplc build failed"
if [[ "${CB_SECONDARY:-0}" == 1 ]]; then
    build_amaru || fail "Amaru (uplc-turbo) build failed"
    build_dingo || fail "Dingo (plutigo) build failed"
fi

./verifier/run baseline/program.flat.hex >/dev/null || fail "native baseline verification failed"
secs=$(($(date +%s) - start))
printf '{"ok": true, "plutus": "%s", "secs": %s}\n' "${PLUTUS_SHA:0:12}" "$secs" >&3
