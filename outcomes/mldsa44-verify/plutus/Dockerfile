# The patched uplc, on any machine with Docker. From outcomes/mldsa44-verify:
#
#   docker build -f plutus/Dockerfile -t uplc-mldsa44 .
#   docker run --rm -i uplc-mldsa44 evaluate --counting < script.uplc
#
# It needs about 6 GB of memory, 8 GB of disk and, on a laptop, half an hour. The base image, GHC,
# cabal and the sources are pinned; Ubuntu's packages are whatever the archive has on the day.

# ubuntu:24.04 on 30 December 2026, for x86_64 and aarch64.
FROM ubuntu@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS toolchain
ENV DEBIAN_FRONTEND=noninteractive LC_ALL=C.UTF-8
# build.sh's PACKAGES (it names any that is missing), and xz for the two archives below.
RUN apt-get update && apt-get install -y --no-install-recommends \
    autoconf automake build-essential ca-certificates curl git libffi-dev libgmp-dev libncurses-dev \
    libsodium-dev libtool pkg-config python3 xz-utils zlib1g-dev

# GHC 9.6.7 and cabal 3.16.0.0, from haskell.org, with the sha256 of the SHA256SUMS next to them.
# Without GHC's profiling libraries, which nothing here uses.
RUN set -eu; \
    case "$(uname -m)" in \
    x86_64) \
        ghc=x86_64-ubuntu22_04 ghc_sha=a1fa8c17692b229e3cb46515750f621e52d8914be999b61b50cb0b244eb03e6a; \
        cabal=x86_64-linux-ubuntu24_04 cabal_sha=559bec6d3ed47fb0c6df22e83e98ef915f9ce9ff9f5f6adde59e2edad42f4000 ;; \
    aarch64) \
        ghc=aarch64-deb10 ghc_sha=3cfa843687856de304a946dbe849a497c4fdad021f0275628b8ca7b55ccf8082; \
        cabal=aarch64-linux-deb12 cabal_sha=76e793f45a14f38c635a97e0f3c4ba5f124797aa291cafc67ef1b831317f06e4 ;; \
    *) echo "no GHC here for $(uname -m)" >&2; exit 1 ;; \
    esac; \
    mkdir /tmp/toolchain; cd /tmp/toolchain; \
    fetch() { curl -fsSL --proto '=https' --retry 3 -o "$1" "$2"; echo "$3  $1" | sha256sum -c -; }; \
    fetch ghc.tar.xz "https://downloads.haskell.org/ghc/9.6.7/ghc-9.6.7-$ghc-linux.tar.xz" "$ghc_sha"; \
    fetch cabal.tar.xz "https://downloads.haskell.org/cabal/cabal-install-3.16.0.0/cabal-install-3.16.0.0-$cabal.tar.xz" "$cabal_sha"; \
    mkdir ghc; tar -C ghc --strip-components=1 --exclude='*.p_hi' --exclude='*_p.a' -xf ghc.tar.xz; \
    (cd ghc && ./configure --prefix=/opt/ghc && make install) >install.log 2>&1 || { tail -40 install.log; exit 1; }; \
    tar -C /usr/local/bin -xf cabal.tar.xz cabal; \
    cd /; rm -r /tmp/toolchain; \
    /opt/ghc/bin/ghc --numeric-version; cabal --numeric-version

FROM toolchain AS build
COPY c /src/c
COPY haskell /src/haskell
COPY plutus /src/plutus
RUN PATH=/opt/ghc/bin:$PATH /src/plutus/build.sh /out /work

FROM ubuntu@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libgmp10 libstdc++6 libtinfo6 zlib1g && apt-get clean
COPY --from=build /out/uplc /usr/local/bin/uplc
ENV LC_ALL=C.UTF-8
USER nobody
ENTRYPOINT ["uplc"]
