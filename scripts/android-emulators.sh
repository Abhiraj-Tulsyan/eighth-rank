#!/usr/bin/env bash
# Run local-only debug builds on fresh, disposable devices.
set -euo pipefail
mode=${1:?Pass smoke, single or full}
[[ "$mode" == smoke || "$mode" == single || "$mode" == full || "$mode" == prepare-webview ]] || exit 2
apk=${2:?Pass the local test APK}
# The update test installs this same file from inside the app.
if [[ "$mode" != prepare-webview ]]; then
    ANDROID_APK=$(realpath "$apk")
    export ANDROID_APK
fi
avd=Eighth_Rank_UI_Tests
api=${ANDROID_API:-36}
[[ "$api" =~ ^(29|34|35|36)$ ]] || exit 2
work=$(mktemp -d)
export ANDROID_AVD_HOME="$work/avd"
export ANDROID_TEST_SERIAL=${ANDROID_TEST_SERIAL:-emulator-5582}
export ANDROID_PEER_SERIAL=${ANDROID_PEER_SERIAL:-emulator-5584}
mkdir -p "$ANDROID_AVD_HOME"
pids=()
started=()
cleanup() {
    if (( $? != 0 )); then
        # Restrict failure diagnostics to these disposable AVDs and this app.
        for serial in "${started[@]}"; do
            # Crashes, and what else ends a page: the activity made again (a configuration
            # change) or the process stopped (API 34 on CI: the page closed with no crash).
            echo "Android crash and lifecycle events on $serial"
            timeout 6 adb -s "$serial" logcat -d -b events -s am_anr am_crash am_proc_start \
                am_proc_died am_kill wm_on_create_called wm_on_destroy_called wm_finish_activity \
                configuration_changed |
                grep -E 'org\.eighthrank\.chess|configuration_changed' | tail -30 || true
            # Why it was stopped (a provider in a dying process, another app's hang), and what had focus.
            timeout 6 adb -s "$serial" logcat -d -b main,system |
                grep -E 'Killing .*eighthrank|ANR in |Application Not Responding' | tail -20 || true
            timeout 6 adb -s "$serial" shell "dumpsys window | grep -E 'mCurrentFocus=|mFocusedApp='" || true
        done
        for log in "$work"/*.log; do
            if [[ -f "$log" ]]; then tail -30 "$log"; fi
        done
    fi
    for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
    wait || true
    rm -rf "$work"
}
trap cleanup EXIT
# Android 10's emulator ships WebView 74, which cannot even parse Tauri.
# Use the Android 15 SDK image's Google-signed update, locally on this runner.
# No WebView files are included in the app, cache or uploaded artifacts.
if [[ "$api" == 29 ]]; then
    ANDROID_API=35 bash "$0" prepare-webview "$work"
fi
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
        -no-audio -no-boot-anim -gpu swangle -feature -Vulkan -accel on -cores 2 -memory 2048 \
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
    started+=("$serial")
    adb -s "$serial" shell input keyevent KEYCODE_WAKEUP
    adb -s "$serial" shell wm dismiss-keyguard
    adb -s "$serial" shell settings put system screen_off_timeout 3600000
    adb -s "$serial" shell wm size 720x1600
    adb -s "$serial" shell wm density 320
    # Offline, so no update pushed from Google's servers restarts Play services during a
    # test: Android then kills our app, whose WebView holds Play services' font provider
    # (#67, #83). The two-emulator mode keeps the network for its local calls.
    if [[ "$mode" != full ]]; then
        adb -s "$serial" shell svc wifi disable
        adb -s "$serial" shell svc data disable
    fi
    if [[ "$mode" == prepare-webview ]]; then
        local webview library
        webview=$(adb -s "$serial" shell pm path com.google.android.webview | tr -d '\r')
        library=$(adb -s "$serial" shell dumpsys package com.google.android.webview |
            awk '/\/TrichromeLibrary.apk/ {print $1}')
        [[ "$webview" == package:/*.apk && "$library" == /*.apk ]]
        adb -s "$serial" pull "$library" "$apk/trichrome.apk"
        adb -s "$serial" pull "${webview#package:}" "$apk/webview.apk"
        exit 0
    fi
    if [[ "$api" == 29 ]]; then
        adb -s "$serial" install -r "$work/trichrome.apk"
        adb -s "$serial" install -r "$work/webview.apk"
        local deadline=$((SECONDS + 30))
        until adb -s "$serial" shell dumpsys webviewupdate | grep -E 'Current WebView package .*webview, 1[2-9][0-9]\.'; do
            (( SECONDS < deadline )) || exit 1
            sleep 1
        done
    fi
    adb -s "$serial" install "$apk"
    # sys.boot_completed can precede first-boot broadcast delivery.
    if [[ "$mode" != smoke ]]; then
        timeout 90 adb -s "$serial" shell am wait-for-broadcast-idle
    fi
}
boot "$ANDROID_TEST_SERIAL"
# The time limits end a case that hangs before GitHub ends the job: cleanup then says what the phone
# did (#41). All three smoke cases together take about 3 minutes, all cases 12 to 19.
if [[ "$mode" == smoke ]]; then
    for name in 'centered Play' 'native Stockfish' 'Update from inside'; do
        ANDROID_CASE=$name timeout -k 10 8m pnpm android:test
    done
    exit 0
fi
node --test scripts/android-focus.test.mjs
if [[ "$mode" == full ]]; then
    boot "$ANDROID_PEER_SERIAL"
    echo 'Running multiplayer, chat and local voice calls'
    timeout 8m pnpm android:match --emulators
    echo 'Running parental controls with local calls on the same APK'
    timeout 5m node scripts/android-family.mjs
fi
echo 'Running offline UI, engine, puzzles, lessons and saved games'
timeout -k 10 30m pnpm android:test
