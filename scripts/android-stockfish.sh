#!/usr/bin/env bash
# Build once per ABI on a Linux host. Android extracts the executable alongside
# the app's native libraries. Stockfish 19 (GPLv3) embeds its official NNUE.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/src-tauri/target/android-stockfish/19"
mkdir -p "$out"
cd "$out"
if [[ -x jniLibs/arm64-v8a/libstockfish.so && -x jniLibs/x86_64/libstockfish.so ]]; then exit 0; fi
export PATH="${NDK_HOME:?Set NDK_HOME to the Android NDK}/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"
fetch() {
    if ! echo "$2  $1" | sha256sum --check --status 2>/dev/null; then
        curl -fLsS --retry 3 -o "$1.download" "$3"
        echo "$2  $1.download" | sha256sum -c -
        mv "$1.download" "$1"
    fi
}
fetch sf19.tar.gz ebb24051aa4a222b4daaf049b882ecf1163d370c128fe02316602643f4d5e426 \
    https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-android-arm64-universal.tar.gz
net=nn-1a298aa575a0.nnue
fetch "$net" 1a298aa575a085434d29027978dc36867fe9c5bcea9376654b7a8eba1e52dfc2 \
    "https://tests.stockfishchess.org/api/nn/$net"
build_engine() (
    dest="$out/jniLibs/$1/libstockfish.so"
    if [[ -x "$dest" ]]; then exit 0; fi
    mkdir -p "$2" "$(dirname "$dest")"
    tar -xf sf19.tar.gz -C "$2" --strip-components=1 stockfish/src stockfish/scripts
    cp "$net" "$2/src/"
    cd "$2/src"
    make -j"${CARGO_BUILD_JOBS:-4}" COMP=ndk ARCH="$2" build
    llvm-strip stockfish
    install -m 755 stockfish "$dest.tmp"
    mv "$dest.tmp" "$dest"
)
build_engine arm64-v8a armv8
build_engine x86_64 x86-64-sse41-popcnt
