#!/usr/bin/env bash
# Check that each packaged Stockfish picks its code by processor and searches
# exactly Stockfish 19's bench signature with each copy, as Stockfish's own
# scripts/check_universal_arm.sh and check_universal.sh do. Android's x86-64
# emulators cannot run a static ARM program and run the x86-64 one only at
# the level their computer has, so qemu plays other processors. The x86-64
# program also runs directly on this computer (Linux x86-64), at the best
# level its processor has. Without qemu-aarch64-static and qemu-x86_64-static
# on PATH, Ubuntu's qemu-user-static package is unpacked here (no root). Each
# program runs from a copy with mode 755: a file taken out of an APK has 644.
# Usage: check-android-stockfish.sh [ARM64_PROGRAM [X86_64_PROGRAM]]
set -euo pipefail
built=src-tauri/target/android-stockfish/19-universal/jniLibs
arm=${1:-$built/arm64-v8a/libstockfish.so}
x86=${2:-$built/x86_64/libstockfish.so}
# Stockfish 19's release commit (tag sf_19) says "Bench: 2497913".
signature=2497913
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
install -m 755 "$arm" "$dir/stockfish-arm64-v8a"
install -m 755 "$x86" "$dir/stockfish-x86_64"
bin=$(dirname "$(command -v qemu-aarch64-static || echo /none/qemu)")
if [[ ! -x "$bin/qemu-aarch64-static" || ! -x "$bin/qemu-x86_64-static" ]]; then
    mkdir "$dir/qemu"
    (cd "$dir/qemu" && apt-get download qemu-user-static >/dev/null && dpkg -x qemu-user-static_*.deb .)
    bin="$dir/qemu/usr/bin"
fi
failed=0
# check PROGRAM QEMU PROCESSOR LEVELS [bench]: QEMU "" runs the program on
# this computer. LEVELS (separated by |) are the copies it may pick.
check() {
    local sf=$1 qemu=$2 cpu=$3 want=$4 bench=${5:-} run got nodes line
    # Each run gets 10 minutes, and a program that ignores the stop is killed
    # 10 s later.
    run=(timeout -k 10 600 "$sf")
    if [[ -n "$qemu" ]]; then run=(timeout -k 10 600 "$bin/$qemu" -cpu "$cpu" "$sf"); fi
    # A program that stops (an instruction this processor lacks) answers
    # nothing. One that exits with an error or runs out of time fails the
    # check even after the right answer: its exit status is shown.
    got=$("${run[@]}" compiler 2>&1 | sed -n 's/^Compilation architecture *: //p') || got="${got:-no answer} (exit status $?)"
    line="$cpu: ${got:-no answer}"
    if [[ "|$want|" != *"|$got|"* ]]; then line+=" (expected $want)"; failed=1; fi
    if [[ -n "$bench" ]]; then
        nodes=$("${run[@]}" bench 2>&1 | sed -n 's/^Nodes searched *: //p') || nodes="${nodes:-no answer} (exit status $?)"
        line+=", bench ${nodes:-no answer}"
        if [[ "$nodes" != "$signature" ]]; then line+=" (expected $signature)"; failed=1; fi
    fi
    echo "$line"
}
# ARM's processors: A53 and A72 are Armv8.0 (no dot product); A55, A76 and
# qemu's newest model have it. Bench runs on one of each, as Stockfish does.
for c in cortex-a53:armv8:bench cortex-a72:armv8 cortex-a55:armv8-dotprod \
    cortex-a76:armv8-dotprod max:armv8-dotprod:bench; do
    IFS=: read -r cpu want bench <<< "$c"
    check "$dir/stockfish-arm64-v8a" qemu-aarch64-static "$cpu" "$want" "$bench"
done
# x86-64: Android's x86-64 ABI is x86-64-v2 (up to SSE4.2 and POPCNT), so a
# Nehalem is the least an Android device has. Stockfish's check_universal.sh
# expects it to run x86-64-sse41-popcnt and a Haswell x86-64-bmi2 (qemu has
# no AVX-512).
for c in Nehalem:x86-64-sse41-popcnt:bench Haswell:x86-64-bmi2:bench; do
    IFS=: read -r cpu want bench <<< "$c"
    check "$dir/stockfish-x86_64" qemu-x86_64-static "$cpu" "$want" "$bench"
done
check "$dir/stockfish-x86_64" "" "this computer" "x86-64-sse41-popcnt|x86-64-avx2|x86-64-bmi2|x86-64-avxvnni|x86-64-avx512|x86-64-vnni512|x86-64-avx512icl" bench
if (( failed )); then echo "FAIL an Android Stockfish program answered wrongly, failed or ran out of time (see above)" >&2; exit 1; fi
echo "PASS $arm picks armv8 or armv8-dotprod by processor; $x86 picks its x86-64 level; every tested copy searches $signature nodes"
