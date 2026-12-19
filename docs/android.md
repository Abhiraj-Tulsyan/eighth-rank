# 8th Rank for Android

Install the signed APK from [GitHub Releases](https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest)
on a 64-bit ARM or x86 device running Android 10 or later. Open the APK and
approve the installation. Keep the installed app when updating. Opening a
newer APK with the same signature preserves your local games and progress.

Open **Play → Sessions** to join a teacher by code. Start the class on
Windows, macOS or Linux. Android students can switch boards, play an
assigned colour, solve puzzles and follow published scores. A student's
individual attempts, mistakes, hints and time remain private to the teacher.

## One Android app for both downloads

The direct APK and Google Play bundle use the same source revision, package ID,
version, version code and features. Keep product decisions in the common Android
app. Packaging, signing and the installation or update mechanism can differ.

Every fresh installation asks **Are you 13 or older?** once. The app stores
the answer on the device. Players aged 13 and up skip parental controls.
Younger players see a safety reminder before going online. A parent can
enable Chat and Talk or turn them off again in **Settings → Parent controls**
with a six-digit PIN. The app saves a salted verifier. These choices apply to
everyone sharing that installation and persist across restarts.

Build both release packages together from a clean checkout.

```sh
pnpm tauri android build --apk --aab --target aarch64 x86_64 --ci
```

Sign outside the source tree. Verify the APK against the existing direct-download
certificate and verify the AAB with the Play upload certificate. Check that both
packages contain identical app and Stockfish libraries for each ABI. Record the
Android source commit with the release. Keep private keys, passwords and the
Play bundle out of public downloads. Attach the signed APK, corresponding
Stockfish source archive and Android checksums to the GitHub draft.

For parental-control tests, install the same `pnpm android:local` APK on
both disposable emulators. Build the local voice service as described below
and run `node scripts/android-family.mjs`. The test clears both profiles,
checks both age paths and uses a local relay for invitations and calls.

## Shared code

The Android app uses the desktop chess rules, move tree, engine transport,
analysis screen, local game database, puzzle practice and all seven Learn sections.
It has its own navigation and layout. Its debug package is
`org.eighthrank.chess.debug`. The preview uses a light theme.

## Build on Linux x86-64

Use the project's Node, pnpm and Rust versions. Install JDK 21, the Android
SDK with platform 37, build tools 37.0.0, platform tools, NDK 29.0.14206865
and CMake for Opus. For UI tests use the emulator with an API 36 x86-64 image. Set
`JAVA_HOME` and `ANDROID_HOME` to your installations.

```sh
export NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"
export ANDROID_NDK_HOME="$NDK_HOME"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
rustup target add aarch64-linux-android x86_64-linux-android
pnpm install --frozen-lockfile
pnpm android:local
```

The universal debug APK is under
`src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`.
It targets Android 10 and newer on ARM64 and x86-64. Install it with
`adb -s DEVICE install -r PATH_TO_APK`. Preview updates use a new APK signed
with the same debug key. Desktop installers and the desktop updater cannot
update this package.

The local build uses a loopback relay on port 18427 and skips the release
check. Without the test feature, Android checks the installed version against
the same GitHub `latest.json` as desktop before creating or joining an online
game or joining a class. Older installed versions and failed checks block new
connections. Offline play stays available. Settings checks the same GitHub release.
**Update** opens Google Play for Play installations and the GitHub release
page for direct APK installations. The user decides when to install it.

Android excludes the Online reconnect files in `online-games/` from cloud
backup and device transfers. A new phone cannot resume an active seat from
those files. Regular saved games and settings keep their usual backup rules.

Use
`pnpm android:debug` to check that configuration compiles. Always rebuild
with `pnpm android:local` before testing against a local Worker.

The first build compiles [Stockfish 19](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19)
from its official source with its full NNUE network. The
[build script](../scripts/android-stockfish.sh) pins both SHA-256 hashes.
The build uses Bash, curl, tar, GNU make, sha256sum and the NDK toolchain.
The executable is packaged as `libstockfish.so` so Android installs it in
the app's native library directory. The app starts it over the existing
UCI interface using two threads. Stockfish runs offline and shuts down when
Analysis closes. Repeated builds reuse the two binaries in
`src-tauri/target/android-stockfish/19`. A clean target directory needs
a fresh build. Include corresponding engine source, network, licences and
build instructions when distributing APKs.

## Local Play

Play starts on a fresh practice board. You can move both colours there without
saving a game. Choose Computer or Friend to start a match. Home asks before you
leave an unfinished game, even before the first move. A game with no moves
is discarded. After the first move, Go Home waits for the save to finish.
From practice, tap the same mode and choose **Continue** for its most recently
played unfinished game. **Start game** keeps previous games in **Games**.
A timed Friend game resumes from the clock values at the last saved move.

In **Games**, tap **Computer**, **Local Friend** or **Online** to filter the
list. Tap the active filter again for all games. Search works within the filter.
Open an older local game labelled **Continue** to resume it.

Only a live match at its latest position allows resignation. In Computer games,
Take back also requires a live position. After a game, **Analyse** opens its
moves in Analysis without running a full-game scan.

## Blindfold and speech

In a computer game, tap **Blindfold** to hide the pieces. Tap two squares
or drag to move. Each move appears on the board for 2.5 seconds. Tap
**Blindfold** again to restore the pieces. The evaluation bar and engine
lines follow the computer settings. Hints, safety marks and move badges
stay hidden while the pieces are hidden.

**Computer settings → Computer voice** starts off. Switch it on to hear
both sides during Blindfold using an installed offline English voice.
If Android stops responding for 20 seconds during voice startup or an
announcement, the app drops pending announcements and tries again on
the next move. The board and written moves work without a voice. Local games use no
microphone. Only an online call can request microphone permission.

The phone starts at depth 9 with two engine lines. You can choose a depth
from 5 to 15 and one to three lines. Older four- or five-line settings open
with three lines.
The Android puzzle screen is for practice. Puzzle creation and personal
collections remain available on desktop. Both Android architectures read one
shared `assets/puzzles.bin` from the base APK. Puzzle practice and Learn
rebuild the disposable `cache/puzzles.db` index offline on first use, after
cache eviction and when the bundled set changes. Solved progress lives in
the separate user database.

## Matching a phone screen

Read the connected phone's effective resolution, density, font scale and
navigation mode before comparing screenshots. Where Android lists a size or
density override, use the override. For example, this reproduces a 720 × 1600
display at 320 dpi with three-button navigation on the review emulator.

```sh
adb -d shell 'wm size; wm density; settings get system font_scale; settings get secure navigation_mode'
adb -s emulator-5580 shell wm size 720x1600
adb -s emulator-5580 shell wm density 320
adb -s emulator-5580 shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton
```

Check the actual app viewport as well. A camera cutout, system bars or
keyboard can change how much height is available to the board. To restore
the AVD's display defaults use `wm size reset` and `wm density reset` on
that emulator and choose the original navigation mode in Android Settings.

## GitHub Actions

[Android](../.github/workflows/android.yml) runs on pull requests, main and
manual dispatch. Android 14 and 15 check Play, restore and Stockfish. A single
Android 16 emulator runs the complete offline UI suite. The weekly run also checks Android
10 with an updated WebView from the Android 15 SDK image. Install both
system images to run that check locally. Set `ANDROID_API` to 29, 34, 35
or 36 (default).

The emulators start as soon as the debug APK and the Kotlin unit tests are
done (job "Android debug APK and unit tests"). Next to them, job "Android build
and package checks" builds the unsigned production APK and AAB together. The verification
artifact lists the app version, source revision and native library hashes.
No signing keys, Play bundles or production services are used in emulator tests.
Run `python3 scripts/check-android.py --packages APK AAB BUNDLETOOL_JAR`
with the Android command-line tools on PATH to compare local packages.

To reproduce Android 16 CI, run
`bash scripts/android-emulators.sh single /path/to/local.apk`.
Use `smoke` for Play, restore and Stockfish. Before release, build the
local voice service and run `bash scripts/android-emulators.sh full /path/to/local.apk`
locally for two-device multiplayer, calls, chat and parental controls as well.
To diagnose this on GitHub, select **Run workflow** and enable **Also run
multiplayer and parental controls on two emulators**.
The launcher creates a fresh AVD and refuses occupied ports. Set
`ANDROID_TEST_SERIAL` and `ANDROID_PEER_SERIAL` to change ports.
Each UI case clears its app profile. The match and family scenarios each
start with fresh app profiles, their own relay and their own voice service.

Three things the emulators do that a test must not trip over (each found as a
test that failed now and then, #63, #67):

- **Play services restarting.** Google pushes updates to Play services on the
  emulator, which then restarts, and Android kills our app with it (its WebView
  holds Play services' font provider, #83). So `smoke` and `single` turn the
  emulator's network off after boot; no UI case needs it (`full` keeps it).
- **`pm clear` finishing late.** It says Success before its clean-up is done,
  and a late "remove task" killed the app launched right after it. So each case
  waits for `am wait-for-broadcast-idle` before it starts the app, and checks
  that `am start -W` said `Status: ok`.
- **Another app's hang.** On a busy two-core emulator the launcher can stop
  answering, and its "Application Not Responding" dialog covers our app: a real
  touch then goes to the dialog. Before every touch, `checkAppFocus`
  (`scripts/android-focus.mjs`) waits until our window has focus, closing
  another app's dialog with `CLOSE_SYSTEM_DIALOGS`. A hang of our own app still
  fails at once.

The Gradle steps run through `scripts/retry-rate-limited.mjs`: Maven Central
refuses GitHub's runners for rate now and then (HTTP 429), and such a step runs
again after 2, 4, 8 and 16 minutes (a refusal has lasted over 12). Any other
failure fails at once.

## Kotlin unit tests

After `pnpm android:local` generates the Tauri Gradle files, run
`(cd src-tauri/gen/android && ./gradlew :app:testUniversalDebugUnitTest)`.
The JVM tests use a simulated speech engine and timer to exercise timeouts,
voice fallback, late callbacks and cancellation without a device or installed voice.

## Real app checks

Use disposable AVDs named `Eighth_Rank_UI_Tests` for automated checks.
The scripts clear the debug package on these AVDs. Use a different AVD
for your own review. Two simultaneous instances of the same AVD need
`-read-only` on both. Use an API 36 Google image with an installed offline English
voice for the optional speech output check.

* Run `pnpm android:test` with the app installed on port 5582. Set
  `ANDROID_TEST_SERIAL` to target another test emulator. The suite uses
  touches, drags and restarts to check local play, analysis, puzzles,
  all Learn menus, saved progress, settings, report previews and Blindfold.
  It also exercises clocks, PGN files, game deletion and opening completed games in Analysis.
  Set `ANDROID_LEARN_TOUR=1` to include the extended lesson tour.
  Set `ANDROID_REQUIRE_TTS=1` on the test image to require two completed
  move announcements with microphone permission denied. Other images
  can pass by showing the offline voice warning and allowing touch play.
  Use `ANDROID_CASE` to run a single workflow in an isolated app profile.
* `ANDROID_SCREENSHOTS=/path/to/output` saves PNGs by screen size. It
  captures only test AVDs. Leave this variable unset for a phone demo.
* Build with `pnpm android:local` to include the debug-only online commands.
  For `pnpm android:match --emulators`, install the local APK on both
  disposable test AVDs on ports 5584 and 5582. The script resets both
  debug apps, grants microphone permission and starts them on Play.

  ```sh
  cargo build --manifest-path src-tauri/Cargo.toml -p talk --features testing --bin fake-realtime
  pnpm android:match --emulators
  ```

  The test switches between two games, verifies chat, checks a call through
  checkmate and tests rematch. Muted emulators cover signaling and controls.
  A two-way sound check needs audio sources and working output devices.
  The optional `pnpm android:match --phone` demo uses the review emulator
  on port 5580 and one unlocked USB-authorised phone. It plays a
  seven-move game with three seconds between moves. Both devices save it.
* For a desktop teacher with an Android student, build the test desktop app
  using `pnpm online:build`, install the local Android build and run
  `ANDROID_STUDENT_SERIAL=emulator-5582 pnpm e2e:app --no-build onlineSessions.test.ts -t "real Android student"`.
  This verifies a code join, a Free board update, playing White in Proper
  mode, three puzzles, departed students' points, late publication and the revealed solution.
  The mobile client can only join a session. Run tests sequentially on a
  given emulator. The match and classroom checks create their own local
  Workers and ADB reverse mappings on device port 18427.
* The review build offers GitHub forms. Errors are scrubbed locally before
  review. Direct report submission is disabled in this preview. The
  reporting Worker tests use a fake GitHub service.
