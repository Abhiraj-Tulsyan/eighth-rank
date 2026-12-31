# 8th Rank for Android

Install the signed APK from [GitHub Releases](https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/latest)
on a 64-bit ARM or x86 device running Android 10 or later. Open the APK and
approve the installation. Keep the installed app when updating. Opening a
newer APK with the same signature preserves your local games and progress.

Open **Play → Sessions** to join a teacher by code. Start the class on
Windows, macOS or Linux. Android students can switch boards, play an
assigned colour, solve puzzles and follow published scores. A student's
individual attempts, mistakes, hints and time remain private to the teacher.

## One Android app for all downloads

The direct APK, Google Play bundle and F-Droid APK use the same source revision, package ID,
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
certificate and verify the AAB with the Play upload certificate. Before signing,
run the package check (see GitHub Actions below) on both packages: it checks
that they contain identical app and Stockfish libraries for each ABI and that
each loads on 16 KiB memory pages. Run the Stockfish check (see below) on the
two `libstockfish.so` files from the APK. Record the
Android source commit with the release. Keep private keys, passwords and the
Play bundle out of public downloads. Attach the signed APK, corresponding
Stockfish source archive, Maia's source archive (see [maia.md](maia.md)) and Android checksums to
the GitHub draft. The Published update check needs the APK and its checksum; no check notices when
a source archive is missing.

Google Play shows no attachments. Its description must say where the source is: 8th Rank, Stockfish
(GPL-3.0) and Maia (AGPL-3.0), with the link
https://github.com/Abhiraj-Tulsyan/eighth-rank/releases. The app's Help and about names both engines
with their licences and says that Maia's source is attached to each release; for the source of
8th Rank and Stockfish the description is the only place.

For parental-control tests, install the same `pnpm android:local` APK on
both disposable emulators. Build the local voice service as described below
and run `node scripts/android-family.mjs`. The test clears both profiles,
checks both age paths and uses a local relay for invitations and calls.

## F-Droid packaging

Keep the direct APK and Play bundle from the first command under separate filenames before the
F-Droid build. The second build reuses the same APK output path. Use the same clean revision.
Set the Gradle property for this command only.

```sh
ORG_GRADLE_PROJECT_eighthRankFdroid=true pnpm tauri android build --apk --target aarch64 x86_64 --ci
python3 scripts/check-android.py --packages DIRECT_APK PLAY_AAB BUNDLETOOL_JAR --fdroid FDROID_APK
```

Both store builds omit installer permissions and installer code. F-Droid opens the package page at
https://f-droid.org/packages/org.eighthrank.chess/ even when installed by a different client. Store
builds still use the shared version check for online compatibility. A lagging store may temporarily
block new connections. Check the publication schedule before making an update mandatory.
Never put Play upload keys or direct APK signing credentials into F-Droid build jobs.
The F-Droid repository submission and signing arrangements are separate from this local check.

## Shared code

The Android app uses the desktop chess rules, move tree, engine transport,
analysis screen, local game database, puzzle practice and all seven Learn sections.
It has its own navigation and layout. Its debug package is
`org.eighthrank.chess.debug`. The preview uses a light theme.

## The Back button

Android's Back (the button or the swipe) does what the button on the screen that goes back does.
[back.ts](../src/android/back.ts) decides, in this order:

1. an open menu or list closes;
2. the window on top closes, as with its X or its Cancel. A question about losing work is then
   answered with no;
3. a page goes one step up: a lesson to its list, the list to Learn, a part of Settings to Settings;
4. any other tab goes to Play;
5. on Play with nothing open the app goes to the background, as with Home (`leave_app` in
   `src-tauri/src/android.rs`). It is not closed: a game, a call or a session goes on.

A window without an X or a Cancel stays (the question at the first start, a report being sent).
Android closes its keyboard first by itself.

A new window needs nothing for this as long as it has Mantine's X. The page's own way back, and the
Cancel of a window without an X or whose X would not do, are marked with `data-back`. Add every new
window, menu and page to `e2e/android/back.spec.ts`.

## Online games behind another tab

When a friend does something on an online board that is not on the screen, a short notice says so
at the top, with the chime ([OnlineAlerts.tsx](../src/android/OnlineAlerts.tsx)). A tap opens the
board. The Play tab has a green mark while it is your move. The same news shows on a computer at the
top right ([OnlineNews.tsx](../src/features/online/OnlineNews.tsx)). This works while the app is on the
screen: there are no Android notifications.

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
connections: Online and Sessions then offer **Update**, or **Retry** when the check itself
failed. Offline play stays available. Settings checks the same GitHub release.

## Updating

**Update** opens the corresponding listing for Google Play and F-Droid builds. The direct APK
downloads the release's APK (`8th.Rank_VERSION_android.apk`, about 200 MB) and hands it to Android's
own installer (`UpdatesPlugin.kt`). The user decides when: nothing downloads by itself, and an
online game, a call (also one with your voice off), a session or a game whose clock runs must end
first; if a friend joins a waiting code during the download, the download stops. Android closes the
app for an update, so nothing is downloaded while a game is being saved, and a game that could not
be saved must be saved first (**Retry save**). The window keeps looking for both while Android
installs without a question, also once the user closed the window then, and takes the update back;
once Android asks, the user's answer decides. **Cancel** stops the download too. It names the update it stops (the window gives each a
number), so it counts also when it arrives before the download began, and never stops an update
started after it. A Cancel in the very instant Android gets the file takes it back from Android
(`Cancellation`). The APK is written straight into the installer, so a stopped or refused one leaves
nothing behind; a half that is left because the app ended is dropped when 8th Rank starts again.
Android refuses a file that is broken, older or signed with another key, and keeps the installed app
and its data.

What Android asks, tried by hand on emulators with Android 10, 11, 14 and 16:

- **The first time**, that the phone may not install apps from this source. **Settings**, then
  **Allow from this source**. On Android 14 and 16 the question whether to update then comes by
  itself; on Android 10 and 11 the user goes back to it. Android 11 closes 8th Rank when it asks,
  but its questions stay and the update goes on.
- **After that**, Android 14 and 16 install without a question; Android 10 and 11 ask each time.
- A question left for the home screen is gone when the user opens 8th Rank by its icon: Android closes
  it without an answer. **Show Android's question** in the update window opens it again. On Android 10
  a **Cancel** in the first question gives no answer either, so the window stays there too.
- Google Play Protect, Android's check of the developer, or whoever looks after the phone can refuse
  the update. The window then says so; the reason is in Android's log (`8th Rank`).
- Android closes 8th Rank when the update is in. The user opens it again; games and settings stay.

Google Play forbids an app to update itself any other way, so the Play bundle has neither the
permission nor the code: `selfUpdate` in `app/build.gradle.kts` is true only for an APK, and the
package check (see GitHub Actions below) refuses a bundle that has them and an APK that does not. It
looks for our own code and for any other code that uses Android's installer (`PackageInstaller.Session`).

Installed copies look for the APK as soon as a release is Latest: attach it and
`Android-SHA256SUMS.txt` to the draft before publishing. The Published update check reads the APK
back and compares it with that file.

`Update from inside the app keeps the games` in `scripts/android-ui.mjs` tests all of this on the
emulator with this computer in GitHub's place: an APK that is missing, cut short, broken,
cancelled half-way, cancelled before it began, a Cancel meant for another update, whole with Android's
question left and answered No, cut off half-way because the app ended, and whole. By hand, the local
test build looks for releases at `http://127.0.0.1:18428` (`adb reverse tcp:18428 tcp:18428`).

That test runs with the debug build. The release build is shrunk by R8, which could drop code the
updater needs, so run the same test with it by hand before a release that changes the updater: in a
separate copy of the repository, give `release` in `app/build.gradle.kts` the `.debug` suffix, clear-text
traffic and the debug signing key, then build with `CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true
VITE_ANDROID_LOCAL=1 pnpm tauri android build --apk --target x86_64 --ci --features online-test`. Never
publish that APK. Done for 0.9.9 on Android 14 and 16.

Two things can look like a fault of the updater there and are not. On a new emulator with a network,
Google Play services restarts itself and Android closes the app with it (#83): turn the network off
first, as `scripts/android-emulators.sh` does. And Android asks again when an app updates itself twice
within 30 seconds: wait a little before a second run.

Android excludes the Online reconnect files in `online-games/` from cloud
backup and device transfers. A new phone cannot resume an active seat from
those files. Regular saved games and settings keep their usual backup rules.

Use
`pnpm android:debug` to check that configuration compiles. Always rebuild
with `pnpm android:local` before testing against a local Worker.

The first build compiles [Stockfish 19](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19)
from its official source with its full NNUE network, as Stockfish's own
universal builds: `ARCH=arm64-universal` for phones and `ARCH=x86-64-universal`
for x86-64 devices and emulators. Each holds one copy of the engine per CPU
level and runs the fastest one the device supports, by what the processor
reports. On arm64 that is `armv8-dotprod` on a processor with the dot-product
instructions and `armv8` on one without. Every Armv8.4 or later processor has
them; Armv8.2 cores such as Cortex-A55, A75 and A76 may have them (an option
of the design, present in most phones that use these cores); older cores
(Cortex-A53, A57, A72, A73) do not. On x86-64 it is one of
`x86-64-sse41-popcnt` (the least Android allows) up to `x86-64-avx512icl`.
Stockfish's `compiler` command names the copy in use. The
[build script](../scripts/android-stockfish.sh) pins both SHA-256 hashes.
Stockfish's Makefile asks git for its version from its source folder
(`git rev-parse`, `git show`, and `git update-index --refresh`, which
rewrites a repository's index). That folder is inside 8th Rank's work tree, so
the script sets `GIT_CEILING_DIRECTORIES` to its output folder: git finds no
repository there and never reaches 8th Rank's.
`scripts/android-stockfish.test.ts` (Linux only) runs the script in a stand-in
repository whose index is out of date, with fake NDK tools whose `make` asks
git for its repository and refreshes that index, as the Makefile does. It
first checks that git does find the stand-in from the build folder, then that
both builds found no repository, the stand-in's index is unchanged byte for
byte, and both programs were built.
The build uses Bash, curl, tar, GNU make, sha256sum and the NDK toolchain;
it embeds the network with `#embed`, which NDK 29's clang has.
The executable is packaged as `libstockfish.so` so Android installs it in
the app's native library directory. The app starts it over the existing
UCI interface. Stockfish runs offline. Repeated builds reuse the two binaries in
`src-tauri/target/android-stockfish/19-universal`. A clean target directory needs
a fresh build. The package check (see GitHub Actions below) refuses a
`libstockfish.so` that is not the universal build for its ABI. Include
corresponding engine source, network, licences and build instructions when
distributing APKs.

Each engine gets threads and memory (Stockfish's `Hash`) from the phone it
runs on ([`src/engine/resources.ts`](../src/engine/resources.ts)):

- **Analysis**: all of the phone's threads but two, at least 1, and at most 4
  on a phone sold with 4 GB of memory or more, at most 2 below that (0.9.6
  used 2 on every phone). The threads are the processors Android lets the app
  run on (its affinity, capped by its CPU quota), read once when the app first
  needs them. The two are left for the screen, touch and sound only while it is
  the one engine searching: in a game against the computer with the eval bar,
  engine lines, move marks or a hint on, it searches while the computer's engine
  thinks too (up to 2 threads at every level). At most 4, not 6 (the owner,
  2026-12-21), from the owner's realme Note 70 (2 fast and 6 slow cores):
  there 4 threads search as fast as 6 (599k against 601k nodes a second);
  with Stockfish searching the whole time, 23–24% of the screen's frames
  were janky at 6 threads (nice 5) against 11% at 4 (0.9.6's 2 threads at
  nice 0: 8.5%); and Stockfish 19's memory steps up at 3 threads and at
  5: 4 instead of 6 saved 78 MB there. Below 4 GB, 2 instead of 4 saves about
  45 MB more, which counts for more there than the two extra threads: at
  depth 15 with 1 and 2 lines, on a desktop's slower cores, 2 threads took
  0.13 s and 4 took 0.11 s (2026-12-22).
  Hash 256 MB on a phone sold with 6 GB of memory or more, 128 MB from 3 GB,
  otherwise 64 MB.
- **The computer opponent**: 2 threads (1 on a phone with 3 or fewer) at every
  level, with 64 MB at levels 1 to 7 and half of Analysis's Hash, at least
  64 MB, at level 8 (Maximum).
- **Learn** (the Endgames player and the Theoretical draws judge): 1 thread
  and 64 MB on every phone and computer. The Draws judge searches a fixed
  depth from a fresh start, so with the bundled Stockfish a position gets the
  same verdict on every device; the Endgames computer searches for 300 ms, so
  its replies can vary.

A phone reports less memory than it was sold with: the firmware, graphics and
kernel keep part of it. So a phone sold with N GB counts from 0.83 × N GiB
(a "4 GB" phone reports about 3.7 GiB). For example, a phone with 8 cores and
3.7 GiB gets 4 threads and 128 MB in Analysis, 2 threads and 64 MB at every
level of the computer opponent, and 1 thread and 64 MB in Learn. The
sizes are set when an engine starts, and for the computer opponent when a game
starts at a level that needs other sizes, never from one position to the next:
Stockfish clears its whole Hash when its threads change. Every Stockfish
thread runs at nice +5, below the app: on a core it shares with an app thread
at the usual nice 0, that thread gets about three times its time, so the
screen, touch and sound keep most of the processor while it searches.
Analysis, the computer opponent and Learn stop it while the app is hidden and
start it again when it is shown (`PhoneAnalysis.test.tsx`,
`usePhoneOpponent.test.tsx` and `PhoneLearn.test.tsx` in `src/android/`). It
shuts down when Analysis closes.

Both programs are linked statically, as in Stockfish's Android release. The
emulator's ARM translation cannot run a static ARM program (even a static
"hello world" stops with a segmentation fault), so the x86-64 emulators test
only the x86-64 build, and only at the level of the computer they run on.
`bash scripts/check-android-stockfish.sh [ARM64_PROGRAM [X86_64_PROGRAM]]`
(the built programs by default) checks each build's choice on Linux x86-64
instead, as Stockfish's own `check_universal_arm.sh` and `check_universal.sh`
do. Under `qemu-aarch64` a Cortex-A53 or A72 must run `armv8`, and a
Cortex-A55, A76 or qemu's newest processor `armv8-dotprod`. Under
`qemu-x86_64` a Nehalem must run `x86-64-sse41-popcnt` (Android's x86-64 ABI
is x86-64-v2, so no Android device has less) and a Haswell `x86-64-bmi2`.
Run directly, the x86-64 program must pick one of its levels for the computer
running the check. `bench` must search 2,497,913 nodes (Stockfish 19's
signature) on the Cortex-A53, qemu's newest ARM processor, the Nehalem, the
Haswell and the computer itself: both ARM copies, and up to three of the
eight x86-64 copies (`x86-64-sse41-popcnt`, `x86-64-bmi2` and the computer's
own). Each run gets 10 minutes (a program that ignores the stop is killed
10 seconds later); one that exits with an error or runs out of time fails the
check even after the right answer, and its exit status is shown. The script
runs the programs from a temporary folder, as mode-755 copies, so files taken
straight out of an APK (they come out as mode 644) work too. The Android build
job installs `qemu-user-static` with apt, then runs it on both programs taken
out of the release APK (a few minutes). Locally, without `qemu-aarch64-static`
and `qemu-x86_64-static` on `PATH`, it unpacks Ubuntu's `qemu-user-static`
package into a temporary folder, without root.
`scripts/check-android-stockfish.test.ts` (Linux only) runs the script on fake
programs and a fake qemu, with a `timeout` that checks the script's limits and
waits 2 seconds instead of 10 minutes: right answers pass; a wrong answer, an
error exit after a right one and a run that hangs (obeying the stop or not)
fail, and nothing is left running.

## Local Play

Play starts on a fresh practice board. You can move both colours there without
saving a game. Choose Computer or Friend to start a match. Home asks before you
leave an unfinished game, even before the first move. A game with no moves
is discarded. After the first move, Go Home waits for the save to finish.
From practice, tap the same mode and choose **Continue** for its most recently
played unfinished game. **Start game** keeps previous games in **Games**.
A timed Friend game resumes from the clock values at the last saved move.

In **Games**, tap **Computer**, **Local Friend** or **Online** to filter the
list. One filter is always on. Search works within the filter.
Open an older local game labelled **Continue** to resume it.

Only a live match at its latest position allows resignation. In Computer games,
Take back also requires a live position. After a game, **Analyse** opens its
moves in Analysis without running a full-game scan.

The chart button (and **Analyse** on the result) opens the moves of the board in Analysis. With no
moves on the board it opens Analysis as you left it. It asks first when that would remove moves of
your own from the Analysis board. A game opened there and left as it was is replaced at once.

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
with three lines. Every analysis search stops after 20 seconds (a minute on a
computer) and keeps the lines it found; the first engine line then ends with
how far it got, for example "Time's up · 12/15" (depth 12 of the 15 chosen):
the lines' heading, which says it in full on a computer, is hidden on Play and
on short screens, and would wrap on a phone. A hint asked for in a position
whose search found no line by then says "Time's up: no move found."
`e2e/android/timeUp.spec.ts` checks the mark in the phone app in Chromium
(Playwright's `android` project, see [testing.md](testing.md)) at 360 × 640 and
360 × 712 CSS pixels, on Analysis and Play: it is seen, every line stays whole
in its box and the board does not move.
The Android puzzle screen is for practice. Puzzle creation and personal
collections remain available on desktop. Both Android architectures read one
shared `assets/puzzles.bin` from the base APK, and Maia's network and licence the same way
(`assets/maia3-5m.onnx`, `assets/maia3-5m-LICENSE.txt`; see [maia.md](maia.md)). Puzzle practice and Learn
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
manual dispatch. Android 14 and 15 check Play, restore, Stockfish and the update. A single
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
with the Android command-line tools on PATH to compare local packages. It
checks the package ID, version and version code, the one shared puzzle asset
and the native libraries. Both packages must hold the same libraries with the
same bytes: the app's and Stockfish for each ABI. Each must load on phones
with 16 KiB memory pages, which Android 15 and later support. Google Play
refuses updates without that from 1 February 2027. As Android's
[16 KB page size guide](https://developer.android.com/guide/practices/page-sizes)
checks, every LOAD segment must be aligned to 16 KiB (0x4000) or more. It must
sit at the same place in a 16 KiB page in the file as in memory, so a 4 KiB
build whose alignment field was rewritten is refused. Its `GNU_RELRO` data must
not end inside a page that also holds writable data. NDK 29 links for 16 KiB
pages by default; a library from NDK r27 or older, or a prebuilt one, may not.
Each `libstockfish.so` must also be the universal build for its ABI.

To reproduce Android 16 CI, run
`bash scripts/android-emulators.sh single /path/to/local.apk`.
Use `smoke` for Play, restore, Stockfish and the update. Before release, build the
local voice service and run `bash scripts/android-emulators.sh full /path/to/local.apk`
locally for two-device multiplayer, calls, chat and parental controls as well.
To diagnose this on GitHub, select **Run workflow** and enable **Also run
multiplayer and parental controls on two emulators**.
The launcher creates a fresh AVD and refuses occupied ports. Set
`ANDROID_TEST_SERIAL` and `ANDROID_PEER_SERIAL` to change ports.
Each UI case clears its app profile. The match and family scenarios each
start with fresh app profiles, their own relay and their own voice service.

Four things the emulators do that a test must not trip over (each found as a
test that failed now and then, #63, #67, #161):

- **Play services restarting.** Google pushes updates to Play services on the
  emulator, which then restarts, and Android kills our app with it (its WebView
  holds Play services' font provider, #83). So `smoke` and `single` turn the
  emulator's network off after boot; no UI case needs it (`full` keeps it).
- **`pm clear` finishing late.** It says Success before its clean-up is done:
  one second later Android kills what runs of the app ("Destroy timeout of
  remove-task" in its log), also an app opened in the meantime. So each case
  waits two seconds, then for `am wait-for-broadcast-idle`, before it starts the
  app, and checks that `am start -W` said `Status: ok`.
- **Another app's hang.** On a busy two-core emulator the launcher can stop
  answering, and its "Application Not Responding" dialog covers our app: a real
  touch then goes to the dialog. Before every touch, `checkAppFocus`
  (`scripts/android-focus.mjs`) waits until our window has focus, closing
  another app's dialog with `CLOSE_SYSTEM_DIALOGS`. A hang of our own app still
  fails at once.
- **The Home key handled late.** `input keyevent` comes back before the home
  screen is there (Android's PhoneWindowManager posts the work), so an app
  opened right after it can end up behind the home screen. `goHome` (in the same
  file) waits for the home screen first.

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
