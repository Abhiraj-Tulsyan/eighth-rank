#!/usr/bin/env bash
# Run local-only debug builds on fresh, disposable devices.
set -euo pipefail
mode=${1:?Pass smoke or full}
[[ "$mode" == smoke || "$mode" == full ]] || exit 2
apk=${2:?Pass the local test APK}
if [[ "$mode" == full ]]; then play=${3:?Pass the Play test APK}; fi
avd=Eighth_Rank_UI_Tests
api=${ANDROID_API:-36}
[[ "$api" =~ ^(34|35|36)$ ]] || exit 2
work=$(mktemp -d)
export ANDROID_AVD_HOME="$work/avd"
export ANDROID_TEST_SERIAL=${ANDROID_TEST_SERIAL:-emulator-5582}
export ANDROID_PEER_SERIAL=${ANDROID_PEER_SERIAL:-emulator-5584}
mkdir -p "$ANDROID_AVD_HOME"
pids=()
cleanup() {
    for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
    wait || true
    rm -rf "$work"
}
trap cleanup EXIT
echo no | avdmanager create avd --name "$avd" --device pixel_6 \
    --package "system-images;android-$api;google_apis;x86_64"
boot() {
    local serial=$1
    [[ "$serial" =~ ^emulator-[0-9]+$ ]] || exit 2
    if adb devices | cut -f1 | grep -Fxq "$serial"; then
        echo "Refusing to use existing device $serial" >&2
        exit 1
    fi
    emulator -avd "$avd" -port "${serial#emulator-}" -read-only -no-snapshot -no-window \
        -no-audio -no-boot-anim -gpu swiftshader -accel on -cores 2 -memory 2048 \
        > "$work/$serial.log" 2>&1 &
    local pid=$!
    pids+=("$pid")
    local end=$((SECONDS + 240))
    until [[ "$(adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; do
        if ! kill -0 "$pid" 2>/dev/null || (( SECONDS > end )); then
            tail -80 "$work/$serial.log"
            exit 1
        fi
        sleep 2
    done
    [[ "$(adb -s "$serial" emu avd name | head -1 | tr -d '\r')" == "$avd" ]]
    adb -s "$serial" shell input keyevent KEYCODE_WAKEUP
    adb -s "$serial" shell wm dismiss-keyguard
    adb -s "$serial" shell settings put system screen_off_timeout 3600000
    adb -s "$serial" shell wm size 720x1600
    adb -s "$serial" shell wm density 320
    adb -s "$serial" install "$apk"
}
boot "$ANDROID_TEST_SERIAL"
if [[ "$mode" == smoke ]]; then
    ANDROID_CASE='centered Play' pnpm android:test
    ANDROID_CASE='native Stockfish' pnpm android:test
    exit 0
fi
boot "$ANDROID_PEER_SERIAL"
echo 'Running multiplayer, chat and local voice calls'
pnpm android:match --emulators
echo 'Running offline UI, engine, puzzles, lessons and saved games'
pnpm android:test
echo 'Running Google Play parental controls with local calls'
for serial in "$ANDROID_TEST_SERIAL" "$ANDROID_PEER_SERIAL"; do
    adb -s "$serial" uninstall org.eighthrank.chess.debug
    adb -s "$serial" install "$play"
done
node scripts/android-family.mjs
