#!/usr/bin/env bash
# Build once per ABI on a Linux host. Android extracts the executable alongside
# the app's native libraries. Stockfish 19 (GPLv3) embeds its official NNUE.
# Each ABI gets Stockfish's official universal build: one program holding a
# copy of the engine per CPU level (arm64: armv8 and armv8-dotprod; x86_64:
# x86-64 up to AVX-512), which picks the best copy its CPU can run at start.
# The folder names the build, so a cached copy of an older build is never reused.
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/src-tauri/target/android-stockfish/19-universal"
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
# Stockfish's Makefile asks git for its version (git rev-parse, git show, git update-index
# --refresh, which rewrites the index). Its sources are not a repository, and this folder is in
# 8th Rank's work tree: git must stop looking before it reaches 8th Rank's repository, and must
# not be told of it by the environment (a git hook sets GIT_DIR).
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CEILING_DIRECTORIES="$out"
build_engine() (
    dest="$out/jniLibs/$1/libstockfish.so"
    if [[ -x "$dest" ]]; then exit 0; fi
    # A build stopped half way leaves objects of every CPU level: start clean.
    rm -rf "$2"
    mkdir -p "$2" "$(dirname "$dest")"
    tar -xf sf19.tar.gz -C "$2" --strip-components=1 stockfish/src stockfish/scripts
    cp "$net" "$2/src/"
    cd "$2/src"
    # The universal build embeds the network with #embed, which NDK 29's clang 21 has.
    make -j"${CARGO_BUILD_JOBS:-4}" COMP=ndk ARCH="$2" build
    llvm-strip stockfish
    install -m 755 stockfish "$dest.tmp"
    mv "$dest.tmp" "$dest"
)
build_engine arm64-v8a arm64-universal
build_engine x86_64 x86-64-universal
