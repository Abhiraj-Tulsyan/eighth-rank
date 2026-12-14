# Voice: a communication-channel module, used first for 1-to-1 calls in online games (plan)

Written 2026-12-12. Every web page below was read on 2026-12-12; "dateModified" is the
date the page itself gives. This plan replaces §9 (Voice) of `online-tutor-plan.md`
where they differ; that section was re-checked here, and corrections are marked
**(correction)**.

> **Since 0.8.0** (owner, 2026-12-14; docs/online-bindings.md, `online_call`): Mute is
> gone. Each call has **Voice off / Voice on**, a switch per side: off is silent both ways (the
> microphone sends silence and the friend is played as silence, `talk::Channel::set_paused`),
> the call stays, the friend sees "On hold", and only the side that paused turns its own side on
> again. One call per app holds the voice (several boards: Talk, Accept and Voice on elsewhere
> are refused, saying which board). A ring plays once when a call comes in. The microphone and
> speaker are chosen in Settings, Voice only. At the monthly limit the note reads "Voice hours are
> finished for this month. 8th Rank is free and open source, and calls have network costs, so we
> can't offer unlimited voice yet. Your donation helps us raise the limit for everyone." with a
> Support 8th Rank button (a donation never brings voice back for one person). Where this plan
> says "mute" or "Voice is not available this month" below, that is 0.7.0.

## Summary for the owner

- **Voice is its own feature.** You call the person you are playing. They see "Friend wants to talk:
  Accept / Decline". Nothing starts until they accept. Either side can mute or hang up at any time.
  Lessons will use the same module later.
- **The module stays separate.** A Rust crate (`talk`) handles joining or leaving a channel,
  sending the microphone (with mute), hearing the others, speaking levels, device choice,
  automatic reconnect and clear errors. It knows nothing about chess, games or the relay.
- **The connection path.**
  - Audio goes over WebRTC to Cloudflare Realtime SFU, using `str0m`.
  - Calls are end-to-end encrypted with SFrame. Keys come from the game's own keys, so neither
    Cloudflare nor our relay can hear a call.
  - Setting up a call goes through the existing game channel and relay room.
  - The relay holds the App Secret as a Worker secret and calls Cloudflare's API.
- **The key facts.**
  - Cloudflare has no Rust or desktop SDK. RealtimeKit covers web and mobile only.
  - Cloudflare's own example of a native client is written in Rust with `str0m`: the
    "Pocket Radio" ESP32 firmware.
  - `str0m` 0.26.0 still has a bug from that example: it silently drops the SFU's ICE candidates.
    The fix is merged upstream but not released, and the workaround is easy.
- **Spending.**
  - Cloudflare's pages do not say what happens past the free 1,000 GB: whether it refuses or bills,
    with or without a card. So the relay keeps its own monthly voice budget.
  - The limit is a Worker secret, `VOICE_MONTHLY_LIMIT_GB`, set on Cloudflare below the free
    allowance (its value is not written anywhere in the repository). The relay estimates usage from
    the listener time of every call it sets up. When a read-only analytics token is set, it also
    checks Cloudflare's measured egress (GraphQL `callsUsageAdaptiveGroups` +
    `callsTurnUsageAdaptiveGroups`).
  - At the limit, new calls get "Voice is not available this month." Calls in progress finish.
  - A missing or invalid setting turns voice off. It never means unlimited.
- **The new problem.**
  - A two-way 1-to-1 call needs echo cancelling when people use laptop speakers. The tutor plan's
    first step, where only the tutor talked, avoided this.
  - The trial tests `sonora`, a pure-Rust port of WebRTC's echo canceller. If it is not good
    enough: a "use headphones" hint plus push to talk.
- **Trial: 3 days, go or no-go.** It proves:
  1. Two local processes talk through Cloudflare's SFU, encrypted with SFrame.
  2. A process in a container with UDP blocked connects through TURN over TLS on port 443.
  3. Latency is acceptable.
  4. Data per listener-hour is close to the estimate.
  5. The usage dataset can be read with a read-only token.
  6. It builds on all three systems.

  You do 3 short dashboard steps (§7.1).

---

## 0. Status (2026-12-12): the trial's day 1, and milestone 1 as built

### 0.1 Day 1 of the trial: GO

A throwaway program (two `str0m` peers in one process, each with its own Cloudflare SFU session,
A publishing, B subscribing) proved on Linux:

- **20/20 connects** with no ICE candidate at all in our SDP (privacy: no LAN address ever leaves
  the app; U4 settled). First audio at B: median 731 ms, max 1,013 ms after B started.
- **SFrame passes untouched** (U3): 5,746 packets, 0 decrypt failures, B's decode bit-identical to
  a decode of what A sent over 405 s.
- **Latency**: one way A → B median 11.1 ms, p95 13.0 ms (RTT to the SFU 8.4 ms).
- **Mute keeps the track**: 300 s of silence, DTX updates every 420 ms, first speech packet 18 ms
  after unmute; the documented 30 s idle collection never happened.
- **Bytes per listener**: 49 kbit/s talking (≈ 55 with speech that fills the codec), 2.5 kbit/s
  muted: below the 80 kbit/s the relay charges.
- **The str0m 0.26.0 candidate bug is real** (U7: the SFU offers one UDP address only, `typ host`,
  extensions in the order str0m drops): a line rewrite fixes it; pinned by a test.
- Not yet: the 30-minute soak, TURN over TLS (UDP-blocked networks), reconnects, Cloudflare's own
  usage numbers, Windows and macOS, echo cancelling.

### 0.2 Milestone 1: what is built

Voice is a 1-to-1 call inside an online game, for the owner's first test on one computer.

- **`talk` crate** (`src-tauri/crates/talk`, a workspace member that imports nothing from the
  app): one `str0m` peer per call that publishes the microphone and then plays the friend's
  track on the same connection; SFrame `AES_128_GCM_SHA256_128` per Opus frame (keys from the
  app); Opus 48 kHz mono, 20 ms, 24 kbit/s, DTX and in-band FEC; a small adaptive jitter buffer
  (60 ms, at most 200 ms) with concealment, which starts again from the newest packet when the
  friend's time falls behind ours for good (a stalled computer, a slow sound card clock: late
  packets keep coming with the delay at its most) and brings its delay back down after 2 s with
  nothing late; speaking levels; device lists (default first); typed
  errors. UDP only: no TURN, no echo cancelling (headphones). A stand-in SFU (`talk::testing`)
  carries real calls in its tests; `fake-realtime` answers Cloudflare's API locally for the
  real-app tests.
- **Signalling in the game** (`online/call.rs`, sans-I/O): Talk → the relay is asked first
  (`voice-check`), so a refusal never rings the friend → a sealed call request → the friend's
  Accept or Decline → each app joins for itself → the relay subscribes each side to the other.
  Mute and Hang up at any time.
- **Relay** (`workers/online-relay`): the `voice-*` messages, Cloudflare's API with the App ID and
  Secret as Worker secrets, the monthly ledger with leases and an alarm in the Budget object
  ([online-relay-protocol.md](online-relay-protocol.md) §11).
- **Window**: the **Talk** section of the online game, directly below the chat (owner,
  2026-12-12: "it should come below where chat is"), above the game's buttons: **Invite to
  talk**, "Your friend wants to talk." with Accept and Decline, then one row with who is speaking,
  **Mute** and **Hang up** that keeps its layout muted or not (Mute is as wide as "Unmute", the
  muted mark beside a name keeps its room), and each message in plain words. Chat asks first in
  the same way (Invite to chat, Accept, Decline, End chat; docs/online-play.md §7); the two are
  independent, and both may be open at once.

### 0.2a Built for 0.7.0 (owner's choices, 2026-12-12): reconnecting, and choosing devices

- **Reconnect by itself (§4.6, UDP only; TURN comes in 0.7.1).**
  - `talk` tells a loss: a connection that was up and has heard nothing from the SFU for 4 s
    (our ICE checks go out every second, `set_max_stun_rto`, so a live connection always
    answers), or that ICE or DTLS gives up on, is `ChannelState::Reconnecting`. It comes back by
    itself if the SFU is heard again before a replacement. `Channel::replace()` binds a new
    socket on this computer's address now (a new network), builds a new `str0m` peer and sends
    its offer as `SignalOut::Replace`. The SFrame sealer and opener, the encoder and the frame
    count go on: no counter is used twice under a key, and the friend's buffer sees time go on.
    An offer from the session that was replaced (it crossed the replacement) is recognised by its
    ICE ufrag and dropped; the friend's new track (a new receive mid) restarts the jitter buffer.
    A connection that never came up is never `Reconnecting`: `CannotConnect` at the connect
    timeout, as before. After a loss or a replacement the friend's next frame is said as heard
    again (found through Cloudflare's SFU in `pnpm voice:live`: a replacement made while the sound
    flowed left a gap shorter than the 3 s that says "not hearing", and the call stayed "not
    arriving"). Seen there too: Cloudflare keeps a force-closed subscription's section in later
    offers (still `sendonly`) and gives the new subscription a new mid; each session keeps its ICE
    ufrag across renegotiations, which is what tells a stale offer.
  - The call machine (`call.rs`, sans-I/O) owns the schedule, so the simulations test it: phase
    `reconnecting` ("Reconnecting voice…"); a replacement 2 s after the loss, then after 4, 8,
    16, 16 s; give up 60 s after the loss: "Voice was lost." here and (`CallEndWhy::Lost`) at the
    friend's. No new Accept: the consent of the call stands. Attempts wait while the relay link is
    down (a new network loses both), and go when the game has resumed it.
  - The friend's voice not arriving for 10 s (`not_arriving`, "Your friend's voice is not
    arriving."): the friend's app is asked (new sealed message `0x85` reconnect) and makes a new
    session at once; asked at most three times, 20 s apart. A muted friend's app still sends a
    small DTX update about every 400 ms, so nothing arriving is a fault then too (the window shows
    "muted"). An app asked about a call it no longer has (it restarted) ends it.
  - **The relay link dropping does not end a call** (it replaces §0.3, 4): the media does not go
    through the relay. `voice-*` messages wait in the call machine (at most 8) and go when the link
    is back. A ring goes on through a drop and times out as ever. Only a check the relay never
    answered is lost ("Call ended: your connection to the server dropped."). A friend whose app
    is away (the relay says so) for a minute: "Voice was lost." Closing the window hangs up first.
  - Relay: `voice-replace` (old tracks of the seat and the friend's subscription to them closed
    with `force: true`, a new session, both subscribed again; no new lease: the ledger counts
    listeners, so a replacement never counts twice). One offer at a time per SFU session: a
    re-subscription waits for the seat's answer to its last offer. A connection that is only lost
    (1006, 4000) keeps the call; a seat taken by a new connection (4001) hands its part over; a seat
    back on a new connection after its old one closed gets its part from Budget's ledger
    (`/voice/seat`); when a call ends, the Budget closes any seat's session the room no longer
    held. Cloudflare's 30 s reuse window (S7) does not apply: a replacement is always a new
    session, and the old one's tracks are closed at once (egress to an address that is gone would
    count).
- **Choose microphone and speaker.**
  - A settings button (tooltip "Microphone and speaker") next to Talk, and next to Mute in a call,
    opens two lists: "Default (<name>)" first, then the others. The choice is saved
    (`call.microphone`, `call.speaker`: a device id, or null for the default) and used for the next
    call (Rust reads it when a call starts); during a call it switches at once
    (`online_call_device` → `Channel::set_device`) without dropping. A saved device that is not
    there, or one unplugged during the call, gives way to the default with a short notice ("Your
    saved microphone is not connected: using the default one." / "Your microphone stopped
    working: using the default one."); only when not even the default opens does the call end
    ("No microphone found."). A saved device that is not connected stays in the list ("Your saved
    microphone (not connected)") and is used again when it is back.
  - `talk` lists devices by id (cpal's `DeviceId`, stable while plugged in) and name, the default
    first; `AudioIo` opens each side by id and says which stopped working, and the channel's thread
    falls back to the default.
  - **Linux names: cpal's PulseAudio host.** cpal 0.18.2's `pulseaudio` feature uses the
    `pulseaudio` crate 0.3.2 (MIT), a pure-Rust client of the PulseAudio protocol: nothing to build
    against (no libpulse), nothing new to ship in the .deb, .rpm or AppImage, no glibc constraint.
    `default_host()` takes it when a server's socket is there (PulseAudio, or PipeWire's
    `pipewire-pulse`, which every current desktop runs) and falls back to ALSA when none runs.
    Devices then have the names a desktop shows ("B100 Analog Stereo"); "monitor" sources (what a
    speaker plays) are left out of the microphones. It asks for 20 ms buffers: left to choose, a
    PulseAudio record stream delivered seconds at a time (found by the virtual-audio tests). In
    tests it is the private sound server's `pipewire-pulse` (CI installs it); the real-app tests'
    private D-Bus session does not matter (the protocol needs no D-Bus). The blindfold voice
    stays on ALSA (`voice::devices::host()`), as it was built and tested.

### 0.2b Echo cancelling (owner's choice for 0.7.0, 2026-12-12): sonora

- **What runs.** WebRTC's AEC3 through `sonora` 0.3.0 (crates.io, pinned; a pure-Rust port of
  WebRTC's audio processing, BSD-3-Clause), always on in a call (no setting), with noise
  suppression at its moderate level and a full-band high-pass filter; no automatic gain
  (`talk::echo`). The render reference is exactly what we give the speaker (the 48 kHz frames
  before the device's own resampling), fed before the microphone's frame of the same moment, in
  10 ms halves of our 20 ms frames. It runs in the channel's own thread, which starts no thread
  (sonora sets flush-to-zero on the calling thread for each call and restores it).
- **0.3.0 or main.** sonora's main (commit `6f6aaa8`, unreleased #65) fixes the high-pass filter
  running only on the lowest split band when AEC or NS is on. Measured on our scenario at 48 kHz:
  with the high-pass filter left to the echo canceller (sonora's default), 0.3.0 and main differ by
  up to 0.165 (9.2 dB below the output: the bug is real for us); with the filter asked for on the
  whole band (`HighPassFilter { apply_in_full_band: true }`), 0.3.0 and main give the same samples
  (difference 0). So: the crates.io release, with the full-band filter (pinned by a test).
- **Measured** (simulated room, seeded speech-like talkers; `echo_tests.rs`): ERLE after
  convergence 52–53 dB with noise suppression (41–42 dB without) at echo delays of 40, 120 and 250
  ms, 26–29 dB in the first 3 s; ITU-T G.168's bar is 20 dB. Double talk: our voice at −0.7 dB of
  what we said (ITU-T P.340 type 1, full duplex: ≤ 3 dB); 2 of 45 talking frames (20 ms) more than
  10 dB below the no-echo call, at the start of the double talk. A delay change from 60 to 200 ms in
  the middle: 2.5 dB in the 2 s after, 52 dB from 6 s after. Our voice alone: −0.5 dB. A steady
  1 kHz tone is lowered by about 13 dB by noise suppression (taken for noise) but stays that tone.
  Through two real channels (a friend whose microphone hears its laptop speaker 120 ms later, 6 dB
  down): 66 dB taken out. On real speech (`pnpm echo:listen`, the app's Kokoro and Piper voices in
  a simulated room): ERLE 61 dB with the friend alone, our voice at −2.6 dB during double talk;
  AEC3 found the 120 ms delay (116 ms).
- **Cost.** CPU per 10 ms frame (render + capture, release, this computer): mean 41 µs, p99 51 µs,
  max 65 µs with noise suppression (38 µs without): about 0.4 % of one core. Size: a stripped
  release program grows by about 0.70 MB with it (369 KB → 1,067 KB). In debug builds sonora is
  compiled optimised (`[profile.dev.package.sonora*]`), so the real-app tests' debug app keeps up.
- **Instruction sets.** sonora picks AVX2+FMA, SSE2 or NEON at run time (`cpufeatures`), with no
  switch to force one; a test checks that the kernels of every backend this CPU has agree with the
  plain (scalar) code, which is the path of a CPU without AVX2. Intel Macs take the SSE2 path, which
  sonora's own CI does not run: check it in the x86_64-apple-darwin release build.
- **Not yet.** The neural residual echo estimator is not ported (fine); no AGC.

### 0.3 Decided while building (these replace the sections below where they differ)

1. **Message types `0x80–0x84`** (from the reserved `0x80–0xFF`), not `0x40–0x47`: the design
   keeps `0x40–0x5F` for a lobby. They are `Message::Call`, never a game message, so the window's
   game log never sees them.
2. **Capability in `hello`**: an app says its version with the build metadata `+calls.chat`
   (`0.7.0+calls.chat`): `calls` means it takes calls (`0x80–0x84`), `chat` that its chat asks
   first (chat invitations `0x61–0x64`). Each is checked on its own; a version too long for
   both marks within hello's 32 bytes carries neither. Apps of 0.6.0 read the friend's version
   and ignore it, and they refuse unknown message types, so no call or chat invitation is ever
   sent to an app whose hello lacks the mark. Since protocol 2 (0.7.0's board check, which
   0.6.0 cannot speak) an old friend can never connect at all, so the marks only matter
   between protocol 2 apps of different builds.
   The relay says `"voice": true` in `ticket` and `resumed`; no `voice-*` goes to a relay that did
   not. Talk shows only when both apps and the relay can; with an old friend's app the bar says
   "Your friend's app is too old for calls."
3. **A call belongs to the room, not to one game**: it goes on when a game ends and through a
   rematch; it ends when someone hangs up, leaves the room, or the room ends.
4. ~~A dropped relay connection ends the call.~~ Replaced in 0.7.0 (§0.2a): a call goes on through a
   dropped relay connection.
5. **In a call** means: our media is up *and* the relay offered the friend's track. Up here but
   the friend never joined within 25 s: "Your friend's voice could not connect."
6. **An Accept for a call this app no longer has** (it restarted, or ended it) is answered with
   an End, so the friend never waits in a call alone (found by the simulation, seed 1240).
7. **Hang up while ringing** declines.
8. **The limit's value is never in the repository**: `VOICE_MONTHLY_LIMIT_GB` is set on Cloudflare
   as a Worker secret; tests use made-up limits; the only number kept is Cloudflare's published
   free allowance (1,000 GB), as the upper bound of a valid setting.
9. **Secret names**: `REALTIME_APP_ID` and `REALTIME_APP_SECRET` (owner).

### 0.4 Tests

See [testing.md](testing.md), "Voice calls", for the list and how to run each. In short: the call
machine (every input in every state, and a property that nothing joins without the person's own
Talk or Accept), two runners through the Rust relay model, two simulated apps through a seeded
rough network (random presses, cuts, crashes, relay restarts; the two sides never end in
different calls), the relay with a fake Cloudflare API (model and workerd), the `talk` crate
through a stand-in SFU and a seeded lossy network, the window (unit and Playwright), the real
apps through a local relay and a local stand-in SFU with virtual audio, and `pnpm voice:live`:
two runners through the local relay and **Cloudflare's real SFU** (opt-in, never in CI).

---

## 1. Decisions already taken (owner, 2026-12-12)

1. Games, lesson boards and chat stay on our relay; Cloudflare Realtime is used **only for voice**.
2. Voice is **not a lesson feature**: it is an isolated feature usable wherever two or more people
   are connected through our relay, **first in 1-to-1 online games** (0.6.0 rooms). Consent: a call
   request must be accepted; either side can hang up or mute at any time; nothing starts without
   consent.
3. Signalling (request / accept / decline / hang up, SDP) goes through the **existing encrypted game
   channel and the relay's room**; the App Secret stays a Worker secret.
4. A monthly limit so Cloudflare never charges unexpectedly: **`VOICE_MONTHLY_LIMIT_GB`, a
   Worker secret** set on Cloudflare only; checked before any new voice session; past it a clear,
   general message ("Voice is not available this month."); never unlimited; calls in progress finish.
5. Limits are **set on Cloudflare, not in the repository** (also `LESSON_MAX_STUDENTS`,
   `LESSON_MINUTES` later); a missing or invalid setting turns the feature off.
6. No usage numbers are shown in the app; if Cloudflare refuses, "Voice is not available right now".

---

## 2. Verified facts (sources in the table at the end)

### 2.1 Cloudflare Realtime SFU: the API today (S1, S2, S3; schema dated 2024-05-21, pages modified 2026-12-09)

- Base URL `https://rtc.live.cloudflare.com/v1`; header `Authorization: Bearer <APP_SECRET>`;
  "Keep the App Secret on trusted backend infrastructure." (S1)
- Endpoints (S1, S2):
  - Sessions and tracks: `POST /apps/{appId}/sessions/new`, `POST …/sessions/{sessionId}/tracks/new`,
    `PUT …/tracks/update` (simulcast), `PUT …/renegotiate`, `PUT …/tracks/close`,
    `GET …/sessions/{sessionId}` (state: tracks and DataChannels, status `active`/`inactive`/`initializing`).
  - DataChannels: `POST …/datachannels/establish`, `POST …/datachannels/new`, `PUT …/datachannels/update`,
    `PUT …/datachannels/close`.
  - WebSocket adapters: `POST /apps/{appId}/adapters/websocket/new` and `/close`.
- Newer than the tutor plan: `tracks/update`, the session-state `GET`, `datachannels/*`, WebSocket
  adapters, `force: true` closes, a `thirdparty` query flag ("Session is intended to connect to an
  ICE-lite peer like a third party SFU/server"), and "SFU can generate an offer to push a local
  track" (`tracks/new` with `kind` and no offer) (S2).
- `sessions/new`: "To start without an SDP offer, send the POST with no body … An unconnected
  session can expire before its first use." (S2)
- Publishing: `tracks/new` with `location: "local"`, the endpoint's offer and `{mid, trackName}`;
  the SFU answers; "No `/renegotiate` call is needed for this answer." Subscribing: `tracks/new` on
  the receiving session with `location: "remote"`, the publisher's `sessionId` and `trackName`; the
  SFU returns an **offer** with `requiresImmediateRenegotiation: true`, answered through
  `/renegotiate` (S4).
- "Serialize mutations that target the same SFU session … The SFU can reject the conflicting
  request with HTTP `406`." A lost response leaves the outcome unknown; for a lost `/renegotiate`
  or SDP response: "replace the connection" (S5).
- Closing: `tracks/close` with `force: false` needs the endpoint's offer; "With force=true, no SDP
  exchange is required." (S2) **The relay can stop a call's media on its own** with a forced close.
- Public error codes include `unauthorized`, `not_found` (the app), `invalid_params`,
  `payload_too_large`, `session_error` (425/410), `invalid_session_description`,
  `not_found_track_error`, `empty_track_error`, `retryable_transient_error`,
  `temporarily_unavailable_error`, `transport_unavailable_error`, `backend_error`, `internal_error`
  (S6). **None is about a quota or the free allowance.**
- Codecs: "Audio: Opus, G.711 A-law, G.711 µ-law" (S7).

### 2.2 Native clients and SDKs

- Clients: "Use standard HTTPS APIs and WebRTC from browsers, embedded firmware, native
  applications, and servers." (S8) "Native applications use the equivalent peer in their WebRTC
  library … a native endpoint supplies the corresponding encoded media through its WebRTC
  implementation." (S9)
- **No Rust or desktop SDK.** RealtimeKit "lets you build your own audio and video experiences
  inside web and mobile apps"; its FAQ: "RealtimeKit support all the popular frameworks for web and
  mobile platforms." (S10) Nothing for Rust, Windows, macOS or Linux desktop.
- **Cloudflare's own native example is Rust + str0m** (S11, S12): the Pocket Radio diagram reads
  "Device firmware: ESP32-S3 + Rust / str0m, One peer and UDP socket, Opus source + application
  channels". The walkthrough: "`Peer::open` binds a nonblocking IPv4 UDP socket, installs the
  certificate and crypto provider, adds a host candidate, and creates one send-only Opus media
  section … str0m handles ICE, DTLS, SRTP, SCTP, and channel state." It pins `str0m = "=0.25.0"`
  with RTP mode and `enable_opus(true, false)`, sends "an already encoded 20 ms stereo Opus frame",
  and "sends Opus silence while paused" (S12, source `radio-webrtc/src/connection.rs`).
- Its errata (S13), which matter to us:
  - **"The SFU can send `ufrag` before `generation` on an ICE candidate. str0m 0.25.0's SDP parser
    expects these extensions in a fixed order and can silently discard the candidate. The board then
    receives HTTP 200 at startup and times out waiting for WebRTC."**
    - Checked in str0m **0.26.0**'s source: the parser still expects `generation` then `ufrag`
      (`src/sdp/parser.rs` lines 278–280).
    - str0m's changelog lists the fix as *Unreleased*: "Accept SDP ICE candidate extensions in any
      order #1218" (S14).
    - Workaround: rewrite the candidate lines in the answer, or add the SFU's candidates through
      `Candidate::from_sdp_string` (the `is` crate's parser accepts either order, S15) with
      `add_remote_candidate`. Or wait for the next str0m release.
  - "The SFU can return only a channel's ID and name, without echoing `ordered` or
    `maxRetransmits`." This only matters for DataChannels, which we do not need.
- Negotiation note: "After setting a local description, gather network candidates before sending
  `pc.localDescription` to your backend." (S4) Whether an offer **without** host candidates works
  (so private LAN addresses never pass our relay) is unknown (U4).

### 2.3 Limits and timeouts (S7)

- "API requests per session: 50 requests per second … per session rather than per app"; "Tracks
  added in one API request: Up to 64"; "Tracks in a session: No fixed upper bound."
- "A media track receives no incoming media packets: 30 seconds: The track is garbage-collected."
- "A session loses WebRTC connectivity: 30-second session/track reuse window … Replace failed or
  closed connections immediately, or reconnect with a new session after the window."
- "Application limits such as room admission or a device's viewer cap are separate policies."
  There is no participant cap.

### 2.4 TURN (S16, S17, S18)

- Ports: TURN over UDP 3478 (alternate 443/udp), TCP 3478 (alternate 80/tcp), **TLS 5349 (alternate
  443/tcp)**; STUN `stun.cloudflare.com:3478`. TLS 1.2/1.3 cipher list given.
- Credentials: "Your back-end service generates these credentials with a TURN key, which stays on
  your server … Clients never receive the TURN key." Endpoint `POST
  https://rtc.live.cloudflare.com/v1/turn/keys/$TURN_KEY_ID/credentials/generate-ice-servers` with
  `Authorization: Bearer $TURN_KEY_API_TOKEN` and `{"ttl": 86400}`. The answer includes `turns:turn.cloudflare.com:443?transport=tcp`.
  `ttl` at most 48 h. A TURN key is made in the dashboard (Realtime > TURN Server), with the
  Cloudflare CLI (`cf realtime turn keys create`) or the API (token permission Realtime Admin).
- Billing of TURN: "data sent from the TURN server to the TURN client and captures all data,
  including TURN overhead"; "Traffic between Cloudflare Realtime TURN and Cloudflare Realtime SFU …
  does not incur any charges" (S18); the SFU pricing page: "not charged twice" (S19).
  **(Correction)** The tutor plan read "TURN is free with the SFU" as zero cost. The leg from TURN
  to the client is still egress from the shared pool. Only the TURN↔SFU leg is free.
- No TCP relaying (RFC 6062), IPv4 relay addresses only; "TURN usage shows up in analytics in 30
  seconds." (S18)

### 2.5 Creating an SFU app (S20, S21)

- Dashboard: "go to **Realtime** > **Serverless SFU** … Create an app and save its **App ID** and
  **App Secret** … Use separate apps for environments that need isolation." (S20)
- API: `POST /accounts/{account_id}/calls/apps` (body `{name}`), token permission `Realtime Admin`,
  `Realtime` or `Calls Write`. The response carries `uid` (the App ID) and `secret` (S21). Whether
  the secret can be shown again later is not stated.
- **Wrangler has no Realtime commands** (none in its command index, S22). The Cloudflare CLI `cf`
  has `realtime turn keys create`. An SFU-app command was not found.

### 2.6 Pricing, and what happens past 1,000 GB

- "The SFU and TURN services cost $0.05 per GB of egress … The first 1,000 GB each month is free …
  SFU and TURN share this allowance … Traffic published into Cloudflare is free, including when no
  client subscribes." (S19, dateModified 2026-09-22)
- **Not found anywhere in Cloudflare's docs:**
  - whether an account **without a payment method** is refused, throttled or billed past 1,000 GB;
  - whether **"each month" means the calendar month or the billing period**. The billing dashboard
    says "Usage data is aligned to your billing cycle, not the calendar month" (S23), but the
    Realtime page does not say which one applies.
  - The public error codes have no quota error (S6). A broad web search found nothing
    authoritative (only third-party calculators, which guess).
- Spending limits (which *block* usage) exist only "for Workers and Durable Objects" (S24). "Budget
  alerts are informational only. They do not pause or limit usage" (S25).
- **Conclusion:** Cloudflare gives us no documented stop. The relay's own budget (§5) is the
  guard. The dashboard alerts (§5.4) are a second warning, not a block.

### 2.7 Reading Realtime usage from a Worker

- TURN usage dataset (official, S26): `callsTurnUsageAdaptiveGroups`, metrics `egressBytes`,
  `ingressBytes`, `concurrentConnections`, filters by datetime, key, username and custom identifier.
  Token: "You will need the "Account Analytics" permission". Endpoint
  `https://api.cloudflare.com/client/v4/graphql`.
- **SFU usage dataset: `callsUsageAdaptiveGroups`. This is not in Cloudflare's docs; evidence:**
  - Cloudflare's own dashboard strings (datamined) list
    `"custom_dashboards.edit_chart.form.dataset.callsUsageAdaptiveGroups": "Calls Usage"` next to
    `"callsTurnUsageAdaptiveGroups": "Calls Turn Usage"` (S27).
  - At least three independent projects query `callsUsageAdaptiveGroups { sum { egressBytes } }`
    with `date_geq/date_leq` or `datetimeMinute_geq/_lt` filters (S28).
  - Field names, sampling and delay for the SFU dataset are **unverified (U6)**. The trial checks
    them with the owner's token by introspection.
- Limits: "300 GraphQL queries over 5-minute window"; Adaptive datasets keep "at least 31 days"
  (S29). Datasets named *Adaptive* may be sampled: "If the number of records is relatively small,
  sampling is not used" (S30).

### 2.8 Notifications and alerts (S23, S25, S31, S32)

- Budget alerts: "Manage Account > Billing > Billable Usage > Create budget alert … Budget
  threshold (USD) … Email recipients". "Budget alerts are available to Pay-as-you-go accounts only."
- Per-product usage notifications: "Notifications > Add … Usage Based Billing … You can choose the
  product … and the threshold". One page says "If you are on a Professional plan or higher". Whether
  **Realtime** appears in its product list is unknown (U8).

### 2.9 Worker settings that survive deploys (S33, S34, S35)

- Secrets: "`wrangler secret put` creates a new version of the Worker and deploys it immediately."
  Values "are not visible within Wrangler or Cloudflare dashboard after you define them".
- The trap: "Deploying a variable with the same name as an existing secret does not fail. The
  variable replaces the secret, and the secret is deleted."
- `secrets.required` in the Wrangler config: "`wrangler deploy` and `wrangler versions upload` will
  fail with a clear error if any required secrets are not configured on the Worker."
- Dashboard variables: "If you change your environment variables in the Cloudflare dashboard,
  Wrangler will override them the next time you deploy. If you want to disable this behavior, add
  `keep_vars = true`" (`keep_vars`: "Whether Wrangler should keep variables configured in the
  dashboard on deploy").
- Recommendation: §6.

### 2.10 Rust WebRTC

| | `str0m` | `webrtc` / `rtc` (webrtc-rs) |
|---|---|---|
| Version, date, licence | 0.26.0, 2026-11-22, MIT OR Apache-2.0 (S36) | 0.21.3, 2026-12-07, MIT/Apache-2.0 (S36) |
| Shape | "A Sans I/O WebRTC implementation"; sync, `&mut self`; we own sockets and time (S14) | `rtc`: "Sans-I/O protocol core"; `webrtc`: "a thin async layer over `rtc`", Tokio or smol (S37) |
| ICE/DTLS/SRTP | yes; DTLS by its own `dimpl` crate; crypto backends `aws-lc-rs` (default), `rust-crypto`, `openssl`, `apple-crypto`, `wincrypto` | yes; ICE "with STUN/TURN", ICE over TCP, trickle, ICE restart |
| Opus | packetizes Opus; RTP mode or frame mode; no codec, capture or playback | same: transport only |
| BWE | TWCC + GoogCC-style BWE ("Bandwidth Estimation ✅") | yes |
| TURN | **not included**: "We consider TURN similar to enumerating local network interfaces" | client built in (`rtc-turn` 0.21.3, "the Sans-I/O client: allocate a relayed address, create permissions, bind channels", UDP or TCP) |
| Platforms | tested on Windows, Linux, macOS (x86-64 and ARM) | all three |
| Status | "developed … as a server SFU … works for peer-2-peer, though that aspect has received less testing" | async API being reworked toward 1.0 |
| With Cloudflare's SFU | **Cloudflare's own Pocket Radio (str0m 0.25.0, patched)** | no example found |

- `str0m` has `Candidate::relayed(addr, local, proto)` for a TURN allocation we make ourselves
  (S15). TURN over TLS therefore needs a TURN client next to str0m: `rtc-turn` 0.21.3 in its TCP mode
  over a rustls stream, or a small client of our own.
- The app already has `aws-lc-rs` 1.19.0 (through rustls), so `str0m`'s default backend adds no new
  native crypto.
- **Choice: `str0m`.** Cloudflare's own example uses it. Its sans-I/O design matches
  `online/session.rs`. Deterministic tests with no sockets are natural. webrtc-rs is the fallback
  if the trial fails on str0m.

### 2.11 SFrame (S38, S39)

- RFC 9605 (August 2024): suites `AES_128_CTR_HMAC_SHA256_80/64/32`, `AES_128_GCM_SHA256_128`,
  `AES_256_GCM_SHA512_128`. On short tags: "In many cases, it is simpler to use full-size tags and
  tolerate slightly higher bandwidth usage." For audio, "typically a one-to-one relationship between
  frames and packets", so SFrame applies per packet. The header is a config byte, then KID and CTR
  (a KID below 8 and a CTR below 8 fit in the config byte).
- Crate `sframe` 2.1.0 (2026-10-15, MIT/Apache-2.0, maintained 2026): backends `ring` (default; "Aes-CTR
  mode ciphers are not supported"), `openssl`, `rust-crypto` (AES-GCM, SHA-512, HKDF, AES-CTR),
  or a custom backend; ratchets (RFC 9605 §5.1); replay protection. Its `rust-crypto` deps are
  `hkdf 0.13`, `sha2 0.11`, `aes-gcm 0.11`, the same versions the app pins.
- **Does Cloudflare's SFU forward SFrame-encrypted Opus untouched?** Not documented.
  - Cloudflare's E2EE "Orange Me2eets" (2025-06-26) encrypts every frame in a Rust worker through
    the browser's encoded-stream API, and "We did not have to make any changes to the SFU to get
    end-to-end encryption working" (S40).
  - **(Correction)** That post does not use SFrame. For VP8 it leaves the first 1–10 bytes in the
    clear and says nothing specific about Opus.
  - So forwarding of a fully encrypted Opus payload is still unknown (U3), and the trial checks it.
- Our choice: **`AES_128_GCM_SHA256_128`**, per packet. Overhead: 1 config byte + 0 KID bytes (KID
  0/1 in the config byte) + up to 3 CTR bytes + 16-byte tag, about 20 bytes.

### 2.12 Audio crates (crates.io, S36)

| Need | Crate | Version, licence | Notes |
|---|---|---|---|
| Capture / playback | `cpal` | 0.18.2 (in the app), Apache-2.0 | 0.18.0: "PipeWire: New host for Linux … PulseAudio: New host"; "Default output and input configs now prefer 48 kHz" (S41) |
| Opus | `opus` | 0.4.0, MIT/Apache-2.0 | over `opusic-sys` 0.7.9 (BSD-3-Clause, libopus **1.6.1**); `bundled` (default) builds libopus with **cmake + a C compiler**; `bindgen` only with `build-bindgen` (S42). Encoder has `set_dtx`, `set_inband_fec`, `set_packet_loss_perc`, `set_bitrate` (source read) |
| Opus, pure Rust | `ropus` 0.12.18 (BSD-3, "bit-exact against the reference"), `opus-rs` 0.1.42 (BSD-3), `mousiki` 0.2.1 (MIT) | young | kept as fallbacks if cmake is a problem |
| Jitter buffer | `neteq` | 1.0.4 (2026-11-30), (MIT OR Apache-2.0) AND BSD-3-Clause | "line-by-line Rust port of Google WebRTC's NetEq"; its README says "early preview" (S43). Or a small buffer of our own |
| Echo cancel, NS, AGC | `sonora` | 0.3.0, BSD-3-Clause | "Pure Rust implementation of WebRTC audio processing … Ported from the WebRTC Native Code (M145)" with a C++ validation CI (S44) |
| | `webrtc-audio-processing` | 2.1.0, BSD-3 (non-standard field) | `bundled` needs clang/gcc, pkg-config, **meson, ninja** (S45): harder on Windows |
| | `aec3` | 0.5.0, MIT OR BSD-3 | AEC3 port, smaller |
| Noise | `nnnoiseless` | 0.5.2 (in the app), BSD-3 | RNNoise |

### 2.13 Testing tools

- `str0m` ships integration tests over simulated networks (`tests/network-conditions.rs`, `loss.rs`,
  `ice-lite-connectivity.rs`, `malformed-packet-injection.rs`) and an SFU example (`examples/chat.rs`:
  "connect multiple browsers together and act as an SFU") (source of 0.26.0). Pocket Radio has
  "host loopback tests … real UDP, DTLS and channels between host peers" (S12).
- `turn` 0.17.3 (webrtc-rs, MIT/Apache-2.0) includes a TURN server, usable as a local test server.
- The app already has `scripts/virtual-audio.mjs` (private PipeWire with null sinks) and the 0.6.0
  harness (`pnpm online:local`, `online:chaos`, workerd relay tests).

---

## 3. What remains unknown

| # | Unknown | How it gets settled |
|---|---|---|
| U1 | What Cloudflare does past 1,000 GB on an account with or without a payment method | Not testable safely; our budget stops first; optionally ask Cloudflare support |
| U2 | Whether "each month" is the calendar month or the billing period | Ask Cloudflare or read the account's Billable Usage page; until then count by calendar month (UTC), with the margin between the limit and the free allowance |
| U3 | The SFU forwards fully SFrame-encrypted Opus unchanged | Trial day 1: zero decrypt failures over 30 min |
| U4 | An offer with no host candidates (or only a STUN-derived one) connects | Trial day 1 |
| U5 | Whether Cloudflare counts IP/UDP (and SRTP/TURN) headers in egress GB, and GB = 10⁹ or 2³⁰ | Trial day 2: measured vs counted bytes; we use 10⁹ (the smaller unit, safe) |
| U6 | `callsUsageAdaptiveGroups` fields (`sum.egressBytes`), filters, sampling, delay | Trial day 2: introspection and a query with the owner's read-only token |
| U7 | Whether the SFU offers TCP/TLS candidates itself (making TURN unnecessary on UDP-blocked networks) | Trial day 1: read the SFU's answer |
| U8 | Whether Realtime is in the "Usage Based Billing" notification list; whether budget alerts exist on this account | Owner looks in the dashboard (§7.1 step 4) |
| U9 | Echo cancelling quality of `sonora` on laptop speakers | Trial day 3, by ear, plus an ERLE measurement on recorded echo |
| U10 | `opusic-sys` (cmake) builds on the three CI images with no new setup | Trial CI run |
| U11 | Mouth-to-ear latency through Cloudflare from India, across two networks | Trial days 1 and 3 |

---

## 4. Design

### 4.1 The pieces

```text
 window (React)                     app (Rust)                                  Cloudflare
 ┌────────────┐  commands/events  ┌──────────────────────────────┐
 │ Call bar:  │ ◄───────────────► │ online/call.rs  (consent,    │  sealed frames (game channel)
 │ Talk, Mute,│                   │   sans-IO, knows the game)   │ ◄──────────────► our relay ◄─► other app
 │ Hang up,   │                   │        │ ChannelConfig, keys │                  (Room DO)
 │ levels,    │                   │        ▼                     │  voice-* control       │ HTTPS + App Secret
 │ devices    │                   │ talk::Channel (no chess)     │ ◄──────────────►       ▼
 └────────────┘                   │  str0m · SFrame · Opus ·     │               Realtime SFU API
                                  │  jitter buffer · AEC · TURN  │
                                  │        │ UDP (or TURN/TLS 443)                     ▲
                                  └────────┼─────────────────────┘                     │
                                           └──────── SRTP(SFrame(Opus)) ───► Realtime SFU (media)
```

- Media never passes our relay; signalling never passes Cloudflare without the relay.
- The relay sees SDP (ICE credentials and the DTLS fingerprint): it is our own backend. A
  compromised relay could interfere with DTLS, but **SFrame keys never leave the two apps**, so
  neither the relay nor Cloudflare can hear a call.

### 4.2 The `talk` crate: the isolated module

- **Boundary:** a separate crate in a Cargo workspace (`src-tauri/crates/talk`), which the app
  depends on.
  - It cannot import the app (`online`, chess, Tauri, specta): the compiler enforces the isolation.
  - It has its own tests and coverage, so `pnpm coverage:rust` gains `--workspace`.
  - Its dependencies: `str0m`, `sframe`, `opus`, `cpal`, `sonora` or `neteq` (if chosen), `rtc-turn`
    (if chosen), `rustls` (already in the build). No `tauri`, no `serde_json`.
- **It knows:** channels, members (small integers), keys (bytes), signalling messages (opaque SDP
  strings), devices, audio. **It never knows:** games, rooms, codes, names, the relay's address.

```rust
/// Opaque to `talk`; the app picks them.
pub struct ChannelId(pub [u8; 16]);
#[derive(Copy, Clone, Eq, PartialEq, Hash)]
pub struct MemberId(pub u16);

/// SFrame keys, all from the app (`talk` never derives them from anything it sees on the wire).
pub struct ChannelKeys {
    pub epoch: u8,                          // goes into the SFrame KID with the member
    pub send: [u8; 32],                     // this member's base key
    pub receive: Vec<(MemberId, [u8; 32])>, // the others' base keys
}

pub struct AudioSettings {
    pub bitrate: u32,        // 24_000
    pub frame_ms: u8,        // 20
    pub dtx: bool,           // true
    pub fec: bool,           // true (in-band FEC, packet loss 10%)
    pub echo_cancel: bool,   // true (sonora) unless the trial says otherwise
    pub noise_suppress: bool,
}

pub struct ChannelConfig {
    pub channel: ChannelId,
    pub me: MemberId,
    pub keys: ChannelKeys,
    pub audio: AudioSettings,
    pub max_members: u16,    // 2 for a call; up to 21 for a lesson later
}

/// What `talk` asks its owner to carry to the signalling server (the app maps these to relay messages).
pub enum SignalOut {
    Publish { offer: String },            // first offer: this member's microphone track
    Answer { sdp: String },               // answer to an offer from the SFU (receiving tracks)
    Listen { member: MemberId },          // start hearing someone (lessons choose; a call listens to the other)
    StopListening { member: MemberId },
    NeedRelay,                            // UDP failed: ask for TURN credentials
    Replace { offer: String },            // reconnect: a new session for the same channel
    Leave,
}

/// What the signalling server said, fed back in by the owner.
pub enum SignalIn {
    Answer { sdp: String },
    Offer { sdp: String },                // the SFU's offer (someone to hear); answer comes back as SignalOut::Answer
    MemberTrack { member: MemberId, on: bool },
    Relay { servers: Vec<IceServer> },    // TURN credentials (urls, username, credential)
    Refused(Refusal),
    Closed { why: CloseWhy },
}

pub enum Refusal { ThisMonth, NotNow, NetworkBlocked }

pub enum Event {
    State(ChannelState),
    Level { member: MemberId, dbfs: f32 },       // ~10 per second, own level as `me`
    Speaking { member: MemberId, speaking: bool },
    Hearing { member: MemberId, ok: bool },      // packets arriving / stopped (10 s) while not muted
    Devices(Devices),                             // list changed (plugged/unplugged)
    Error(ChannelError),
}

pub enum ChannelState { Connecting, Connected, Reconnecting { attempt: u8 }, Closed(CloseWhy) }

pub enum ChannelError {
    NotAvailable(Refusal),
    NoMicrophone, MicrophoneSilent, MicrophoneDenied, DeviceLost,
    CannotConnect,          // ICE failed on UDP and on TURN/TLS
    Decrypt { member: MemberId, count: u32 }, // wrong keys or tampering: never played
    Internal(String),
}

pub trait Signaller: Send + Sync + 'static { fn send(&self, msg: SignalOut); }

pub struct AudioEngine;       // one per app: devices, capture, mixing, AEC reference
impl AudioEngine {
    pub fn start(input: Option<DeviceId>, output: Option<DeviceId>) -> Result<AudioEngine, ChannelError>;
    pub fn devices() -> Devices;                 // inputs, outputs, defaults
    pub fn set_input(&self, d: Option<DeviceId>) -> Result<(), ChannelError>;
    pub fn set_output(&self, d: Option<DeviceId>) -> Result<(), ChannelError>;
}

pub struct Channel;
impl Channel {
    pub fn join(cfg: ChannelConfig, engine: &AudioEngine, signaller: Arc<dyn Signaller>,
                events: Arc<dyn Fn(Event) + Send + Sync>) -> Result<Channel, ChannelError>;
    pub fn signal(&self, msg: SignalIn);
    pub fn set_muted(&self, muted: bool);          // muted: encoded silence + DTX, so the SFU keeps the track
    pub fn set_talking(&self, on: bool);           // lessons: which channel the microphone goes to
    pub fn listen(&self, m: MemberId, on: bool);
    pub fn set_volume(&self, m: MemberId, gain: f32);
    pub fn rekey(&self, keys: ChannelKeys);        // lessons: a removed member loses the next epoch
    pub fn stats(&self) -> ChannelStats;           // bytes, loss, jitter, round trip, decrypt failures
    pub fn leave(self);                            // closes the PeerConnection, then SignalOut::Leave
}
```

- **Inside, sans-I/O** (as `online/session.rs`): `talk::core::Core` holds one `str0m::Rtc`, the
  SFrame contexts, the Opus encoder and decoders, the jitter buffers and the reconnect state.
  - It takes `Input::{Datagram, Tcp, Timeout, Signal, Mic(frame), Command}` with the time.
  - It returns `Output::{Transmit, Signal, Play(member, pcm), Event, Timeout}`.
  - `talk::runner` owns the sockets (UDP, plus TCP+TLS for TURN), one thread per channel and the
    cpal streams.
  - The same core runs in the simulation tests (§8.2).
- **Audio path:** cpal 48 kHz mono → AEC (sonora; the reference is our own playback mix) → noise
  suppression → Opus encode (24 kbit/s, 20 ms, DTX, FEC) → SFrame → str0m (frame mode,
  one Opus frame per RTP packet) … → str0m → SFrame decrypt (failures counted, never played) →
  jitter buffer (40–200 ms adaptive) → Opus decode or PLC/FEC → per-member gain and level → mix →
  cpal output.
- No DataChannels and no SCTP: mute state and the like travel in the app's sealed messages, which
  keeps the attack surface small.

### 4.3 First use: a 1-to-1 call inside an online game

New sealed message kinds in the game channel (a free range, for example `0x40–0x47`), sequenced,
acknowledged and resent like chat, **never saved** in the game record or the diary text:

| Kind | Body | Meaning |
|---|---|---|
| `call-request` | `call` (16 random bytes) | "I want to talk" |
| `call-accept` | `call` | consent |
| `call-decline` | `call` | no |
| `call-end` | `call`, `why` (hang-up / left / error) | either side, any time |
| `call-mute` | `call`, `muted` | shows "Friend muted" |

- **Version gate:** 0.6.0 apps refuse unknown kinds ("Reading is strict: an unknown type … is
  refused", `message.rs`). So **Talk is shown only when the friend's `hello` says 0.7.0 or later**.
  Older friends get "Your friend's app is too old for calls".
- **Consent state machine** (`online/call.rs`, sans-IO, property-tested):
  `Idle → Calling(call, since) → InCall | Declined | NoAnswer(30 s) | Cancelled`;
  `Idle → Ringing(call, since) → (Accept) InCall | (Decline) Idle | (30 s) Missed`.
  - A request older than 30 s (relay stamp) is ignored, so a request resent after a reconnect
    cannot ring late.
  - Two requests crossing each other: the lower `call` bytes win (as 0.6.0's "lower seq wins").
  - `call-end` from either side ends the call.
  - Leaving the game, resigning, or the room closing ends the call.
- **Keys:** `RoomKeys` (HKDF from the SPAKE2 key, `online/keys.rs`) gets
  `voice_key(call, from) = HKDF-Expand(label "voice <hex(call)> <from> to <to>")`.
  - A fresh `call` for every call means a fresh key, so the SFrame counter never repeats under a key.
  - The KID is the member (creator 0, joiner 1).
  - The relay never holds `RoomKeys`.
- **What runs after Accept** (both apps, each for itself): build `ChannelConfig {channel: call,
  me: role, keys, max_members: 2}` and `Channel::join`. The app's `Signaller` maps `SignalOut` to
  `voice-*` control messages on the room's existing WebSocket (`runner.rs`).
- **Consent at the relay** follows from the structure. Each app opens voice only after its own
  person pressed Talk or Accept. The relay subscribes A to B's track only when **both** seats have
  published under the same call tag. Ingress is free and unheard, so a publisher with no listener
  costs nothing.

### 4.4 Signalling through the relay (new control messages, protocol 1 extended)

- **Size:** today an app→relay control message is "at most 256 bytes". The `voice-open`,
  `voice-answer` and `voice-replace` messages may be **up to 4,096 bytes** (an audio-only offer is
  about 1–2 KB). Every other type keeps 256. All of them take a token from the existing bucket.
- **Feature flag:** the relay adds `"voice": true` to `ticket` and `resumed` (apps ignore unknown
  fields). An app sends `voice-*` only to a relay that said so, because an old relay closes 4400 on
  unknown types.

App → relay:

```json
{"type":"voice-open","call":"<22 b64url: SHA-256(call)[0..16]>","sdp":"<offer, ≤ 4 KiB>"}
{"type":"voice-answer","call":"…","sdp":"<answer to the SFU's offer>"}
{"type":"voice-turn","call":"…"}
{"type":"voice-replace","call":"…","sdp":"<new offer>"}
{"type":"voice-close","call":"…"}
```

Relay → app:

```json
{"type":"voice-answer","call":"…","sdp":"<SFU answer>"}
{"type":"voice-offer","call":"…","sdp":"<SFU offer: the friend's track>"}
{"type":"voice-peer","call":"…","state":"on"}
{"type":"voice-turn","call":"…","iceServers":[{"urls":["turns:turn.cloudflare.com:443?transport=tcp"],"username":"…","credential":"…"}]}
{"type":"voice-unavailable","call":"…","reason":"month"}
{"type":"voice-closed","call":"…","why":"hangup"}
```

- `reason` is one of `month`, `off`, `service`, `busy`. `why` is one of `hangup`, `left`,
  `max-length`, `expired`, `replaced`.

What the Room object does, in order, for the seat's socket (one queue per SFU session, S5):

1. **`voice-open`**:
   - The relay checks the seat, that voice is on (settings valid, §6), that this room has no other
     call, and that the offer is well formed and ≤ 4 KiB.
   - It asks the **Budget** object to *reserve* the first lease for the two listeners (§5.5).
     Refused: `voice-unavailable month`.
   - It calls `POST sessions/new`, then `POST tracks/new` with `{location:"local", mid, trackName:"s<seat>"}`
     and the offer.
   - It returns `voice-answer`, stores `{call, sessionId, pubMid}` in the socket's attachment
     (which survives hibernation), and tells Budget the session ids.
2. **When both seats have published:**
   - `POST tracks/new` on A's session with `{location:"remote", sessionId: B's, trackName:"s1"}`
     sends A a `voice-offer`. A's `voice-answer` goes to `PUT renegotiate`. The same is done for B.
   - `voice-peer on` goes to each seat.
3. **`voice-turn`:** the relay mints TURN credentials (`generate-ice-servers`, `ttl` = the maximum
   call length) and sends them back. TURN credentials are minted only on request.
4. **`voice-replace`** (reconnect): the relay force-closes the seat's old tracks and makes a new
   session as in step 1, without a new reservation, because the lease continues. Then it
   re-subscribes both directions.
5. **`voice-close`, the socket's close, the friend leaving, or the end of the game room:**
   - `PUT tracks/close {force:true}` on both sessions; then `voice-closed`.
   - Budget is told the end time, so the unused part of the lease is returned.
- Cloudflare API errors (S6) become `voice-unavailable service` ("Voice is not available right
  now"). Nothing is retried blindly: a lost `tracks/new` or `renegotiate` response means
  `voice-replace` (S5).
- **Privacy:** the app strips `a=candidate … typ host` lines before sending the offer, if the trial
  shows the SFU still connects (U4). Otherwise only a STUN-derived public candidate is included,
  which is the address the relay already sees. Nothing about a call goes into logs. The stats keep
  totals only.

### 4.5 Errors the person sees

| Situation | Text |
|---|---|
| Monthly limit reached | **Voice is not available this month.** |
| Settings missing or invalid, Cloudflare refused or failed, relay too old | **Voice is not available right now.** |
| Friend's app is older than 0.7.0 | Your friend's app is too old for calls. |
| Declined / 30 s without answer / ended | Your friend declined. / No answer. / Call ended. |
| UDP and TURN/TLS both failed | Voice could not connect from this network. |
| No input device / nothing heard for 5 s / macOS denied | No microphone found. / We hear nothing from your microphone (with the way to Windows' "Let desktop apps access your microphone" or macOS Privacy & Security). |
| Network lost during a call | Reconnecting voice… then, after 60 s, Voice was lost. Call again? |
| UDP blocked from the start (a call that never connected) | Voice could not connect: this network may block calls (some office, college or hotel Wi-Fi do). The game goes on. The friend: Your friend's network blocked the call. The game goes on. |

### 4.6 Reconnect behaviour

(As built for 0.7.0, with what differs from the design below: §0.2a. TURN and `NeedRelay` come
in 0.7.1.)

- **Relay socket drops** (0.6.0 resumes it): media does not use the relay, so **the call goes on**.
  - Voice signalling waits for the resume.
  - On resume the app sends nothing new. The Room rebuilds the seat's voice state from Budget's
    ledger (one Budget call), because the old socket's attachment is gone.
  - If the seat does not come back within the lease, Budget's alarm closes the tracks (§5.5).
- **ICE or DTLS fails** (Wi-Fi to hotspot, sleep): str0m reports `Disconnected`.
  - The module tries `Replace` after 2 s, then 4, 8, 16 s, within 60 s; Cloudflare's reuse window is
    30 s, and its advice is "Replace failed or closed connections immediately" (S7).
  - After a UDP failure on a new network, it asks for TURN (`NeedRelay`) and tries TURN over UDP,
    then TLS on 443.
- **Media stops arriving** while the friend is not muted: `Hearing {ok:false}` after 10 s, shown
  as "Your friend's voice is not arriving"; the module asks the friend's side to replace.
- **Muted:** encoded silence with DTX still sends a small packet every 400 ms, so the 30 s
  garbage collection (S7) never takes the track. Unmuting is instant.

### 4.7 Later: lessons

- **One lesson channel** (`ChannelId` = lesson, members = seats, `max_members` 21) and **private
  channels** (teacher + one student) are separate `Channel`s on the same `AudioEngine`.
- The microphone goes to the channel chosen with `set_talking`. Playback mixes every channel
  listened to.
- Group keys come from the lesson's group key (tutor plan §4) with `rekey` per epoch.
- The relay subscribes members to tracks as the lesson's rules allow.
- The `talk` API above needs no change.

---

## 5. The monthly voice limit

### 5.1 (a) What Cloudflare does past 1,000 GB

**Unknown** (§2.6). The docs give the price and the shared monthly allowance, but say nothing about
refusing, throttling or billing past it, with or without a payment method. The error codes have no
quota error, and spending limits cover only Workers and Durable Objects. **So we assume Cloudflare
bills**, and the relay stops first.

### 5.2 (b) Reading real usage

- A Worker can query `https://api.cloudflare.com/client/v4/graphql` with an API token holding
  **Account · Account Analytics · Read** (S26, S46).
- Datasets: `callsTurnUsageAdaptiveGroups` (documented, S26) and `callsUsageAdaptiveGroups`
  (undocumented, strong evidence, S27–S28). Query once, totals only:

```graphql
query RealtimeEgress($account: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter: { accountTag: $account }) {
    sfu:  callsUsageAdaptiveGroups(limit: 1, filter: { datetimeMinute_geq: $start, datetimeMinute_lt: $end }) { sum { egressBytes } }
    turn: callsTurnUsageAdaptiveGroups(limit: 1, filter: { datetimeMinute_geq: $start, datetimeMinute_lt: $end }) { sum { egressBytes } }
  } }
}
```

- Delay: TURN "shows up in analytics in 30 seconds" (S18); the SFU dataset's delay is U6.
- Rate: 300 queries per 5 minutes (S29); we query at most every 10 minutes.
- Settings: `CF_ACCOUNT_ID` and `CF_ANALYTICS_TOKEN`, both Worker secrets, both optional. Without
  them the relay uses the estimate only, which is still safe.
- `measured = sfu.sum.egressBytes + turn.sum.egressBytes`. TURN↔SFU traffic is not charged twice
  (S19), so the sum may count a relayed listener twice. That errs on the safe side.

### 5.3 (c) The relay's own estimate

- The relay sets up every session and every subscription, so it knows **listener-seconds**: from
  each `tracks/new` remote until the forced close.
- Charge rate per listener (per packet of 20 ms at 24 kbit/s):

| Part | Bytes |
|---|---|
| Opus payload | 60 |
| SFrame (config + CTR ≤ 3 + 16-byte tag) | ≤ 20 |
| RTP header + extensions (str0m's standard set, about 3 one-byte extensions) | ≈ 24 |
| SRTP tag (str0m prefers AEAD-AES-GCM: 16) | 16 |
| UDP + IPv4 (IPv6: +20) | 28 |
| **Total** | **≈ 148** (168 on IPv6) |

  - At 50 packets a second that is **≈ 59 kbit/s** (≈ 67 on IPv6), so the tutor plan's 53 kbit/s
    was a little low. Through TURN over TLS, add ChannelData (4) and a TLS record (≈ 22) per packet:
    ≈ 70–78 kbit/s.
  - **Default charge: 80 kbit/s per listener for every second the subscription is open**, talking or
    not. This is 36 MB per listener-hour and covers IPv6, TURN and the case where DTX never
    engages.
  - Calibrate after the trial (U5) with `VOICE_ESTIMATE_KBITS` (allowed range 48–200).
- Each GB of the limit is **≈ 27.8 listener-hours ≈ 13.9 hours of 1-to-1 calls**.

### 5.4 (d) Second guard: the owner's dashboard alerts (informational, they do not block)

1. **Budget alert** (Pay-as-you-go accounts only, S25): Manage Account → Billing → Billable Usage →
   Create budget alert → name "Any usage charge", threshold **$1**, your e-mail → Save.
2. **Usage notification** (if Realtime is offered, U8): Notifications → Add → Usage Based Billing →
   product Realtime (or Calls) → threshold **800 GB** → your e-mail → Save.
3. The relay's own stats (`GET /v1/stats`, STATS_TOKEN) add voice totals (§5.6), so you can read the
   month's estimate and measurement whenever you like.

### 5.5 (e) Design: a monthly ledger in the Budget object

- **Where:** the **Budget** Durable Object, which already has SQLite storage and one row per UTC
  day. Room objects stay storage-free (design §5.2 of online-play). New table `voice_period(period
  TEXT PRIMARY KEY, reserved_bytes, ended_bytes, measured_bytes, measured_at, refused_month,
  refused_off, refused_service, calls)` and `voice_lease(room, call, seat, session, mids, started,
  lease_end)`. Rows are deleted when the call ends; no names, no addresses.
- **Period:** the calendar month in UTC (U2). If the account's billing period turns out to start on
  another day, an optional `VOICE_PERIOD_START_DAY` (1–28) shifts it.
- **Lease:** a new call reserves **10 minutes × 2 listeners × the rate** (about 12 MB).
  - The Room renews a lease when it has under 5 minutes left. Renewal piggybacks on any message
    from either seat: 0.6.0 sends a `sync` after 15–30 s of quiet, so a live call always has
    traffic.
  - Renewal is **always granted** (calls in progress finish) until `VOICE_MAX_CALL_MINUTES`
    (default 120).
  - At the end the unused part of the lease is returned: `ended_bytes` = real listener-seconds × rate.
- **The check before every new call:**
  `used = max(estimate, measured + estimate_since(measured_at − 10 min))`, where `estimate` is the
  period's reserved + ended bytes. Allow only if `used + first_lease ≤ VOICE_MONTHLY_LIMIT_GB × 10⁹`.
  Otherwise `voice-unavailable month`.
  - The measurement is refreshed lazily (older than 10 min) when a call asks, and in the alarm.
    If it fails, the estimate is used alone.
  - The `max` means a leak or an under-estimate found by Cloudflare's own numbers can only make the
    relay stricter.
- **Budget's alarm** (Durable Object alarms: "guaranteed at-least-once execution"; a pending alarm
  does not prevent hibernation; each `setAlarm` is one row written, S47):
  - It fires at the earliest `lease_end`.
  - For each expired lease it calls `tracks/close {force:true}` on that call's sessions and tells
    the Room (`voice-closed expired`).
  - So a call whose room vanished (eviction, a crashed or modified app) is cut off within one
    lease. Closing twice is harmless (`close_track_error` = already closed, S2).
- **Margin:** the free allowance minus the limit (≈ 27.8 listener-hours per GB) covers calls finishing after the limit, on top
  of the over-estimating rate.
- **Missing or invalid `VOICE_MONTHLY_LIMIT_GB`:** voice is off, with `voice-unavailable off` →
  "Voice is not available right now". Never unlimited.
- **Tests (relay, workerd/vitest):**
  - Allow up to the limit and refuse the next call with `month`.
  - A call in progress keeps renewing past the limit; it is cut at the maximum length.
  - Period rollover at 00:00 UTC on the 1st, or the start day.
  - `measured > estimate` makes the relay stricter; a GraphQL error or timeout falls back to the
    estimate. Mock GraphQL answers: empty `[]`, `null` sum, `errors`.
  - An expired lease leads to a forced close (mock API asserts the calls).
  - Alarm runs twice: one close.
  - Every missing or invalid setting turns voice off: `""`, `"abc"`, `"-1"`, `"0"`, `"1e3"`,
    `"1001"`, `" 5"`, `"5GB"`.
  - The stats show totals only; a test asserts no row holds a session id after the call ends.
  - One shared scenario list runs against the Worker and the Rust relay model (as in 0.6.0).

### 5.6 Stats added (daily row and month totals)

`voice.calls`, `voice.refused.month`, `voice.refused.off`, `voice.refused.service`,
`voice.listenerMinutes`, `voice.estimatedGB` (period), `voice.measuredGB` (period, or null),
`voice.limitGB` (the effective setting, so the owner can read a hidden secret's effect),
`voice.measureFailed`.

---

## 6. Worker settings: set on Cloudflare, never in the repository

**Recommendation: Worker secrets**, set by piping a value:
`printf "$LIMIT_GB" | pnpm exec wrangler secret put VOICE_MONTHLY_LIMIT_GB` (from `workers/online-relay`),
as RELAY_SECRET was set.

- **Why secrets rather than `keep_vars`:**
  - A secret is not touched by `wrangler deploy` unless a `[vars]` entry has the same name.
    Then "the variable replaces the secret, and the secret is deleted" (S33). A relay test will
    assert that `wrangler.toml` never names these settings.
  - `keep_vars = true` would make Wrangler keep **every** variable edited in the dashboard, so
    `wrangler.toml` would stop being the source of truth for the existing ones (`DAILY_GAME_CAP` …).
    Its interaction with a same-named entry in `wrangler.toml` is not documented.
- **The cost of secrets:**
  - A secret cannot be read back. So the relay reports the effective values in `/v1/stats` (§5.6).
  - Each `secret put` deploys a new version at once (S34).
- **`secrets.required`** in the Wrangler config: `REALTIME_APP_ID`, `REALTIME_APP_SECRET`,
  `VOICE_MONTHLY_LIMIT_GB`. "`wrangler deploy` … will fail with a clear error if any required
  secrets are not configured" (S35). This needs a Wrangler version that has it; check the project's
  pinned 4.172.1.

| Setting | Required | Valid | Missing | Invalid |
|---|---|---|---|---|
| `REALTIME_APP_ID`, `REALTIME_APP_SECRET` | yes | 32 / 64 characters | voice off | voice off |
| `VOICE_MONTHLY_LIMIT_GB` | yes | decimal number, > 0 and ≤ 1000 (above the free allowance counts as a typo until the owner decides to pay) | voice off | voice off |
| `VOICE_MAX_CALL_MINUTES` | no | 5–240 | 120 | voice off |
| `VOICE_ESTIMATE_KBITS` | no | 48–200 | 80 | voice off |
| `VOICE_PERIOD_START_DAY` | no | 1–28 | 1 | voice off |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | no | as issued | no TURN: voice works only where UDP does | voice off |
| `CF_ACCOUNT_ID`, `CF_ANALYTICS_TOKEN` | no | 32 hex / token | estimate only | estimate only (and `measureFailed` counted) |
| `LESSON_MAX_STUDENTS` (later) | yes, for lessons | 1–20 | lessons off ("Lessons are not available right now") | lessons off |
| `LESSON_MINUTES` (later) | yes, for lessons | 10–90 | lessons off | lessons off |

- Parsing is strict (`^\d{1,4}(\.\d{1,3})?$` for the limit; integers elsewhere). Settings are read
  per request, so a `secret put` takes effect at once.
- **Fail closed:** a present but invalid optional setting turns the feature off rather than
  guessing.

---

## 7. The go/no-go trial (3 days)

### 7.1 What the owner does in the Cloudflare dashboard (about 15 minutes)

1. **Make the SFU app:** Realtime → Serverless SFU → Create → name `8th Rank voice trial`. Copy the
   **App ID**, then the **App Secret**, into files in your own terminal, so they never pass through
   chat:

   ```sh
   umask 077; mkdir -p ~/.secrets/eighth-rank
   cat > ~/.secrets/eighth-rank/realtime-trial-app-id       # paste, Enter, Ctrl-D
   cat > ~/.secrets/eighth-rank/realtime-trial-app-secret   # paste, Enter, Ctrl-D
   ```

   Later, a separate `8th Rank voice` app for production, so "Use separate apps for environments
   that need isolation" (S20) holds.
2. **Make a TURN key** (for day 2): Realtime → TURN Server → Create → `8th Rank trial`. Put the key
   ID and the secret into `~/.secrets/eighth-rank/turn-trial-key-id` and `turn-trial-key-secret`
   the same way. "The secret is only shown when you create the key." (S17)
3. **Make a read-only analytics token** (for day 2): Manage Account → Account API tokens → Create
   Token → Custom token → name `8th Rank voice usage (read)` → Permissions: **Account · Account
   Analytics · Read** → Account resources: this account → TTL one year → Create. Put it in
   `~/.secrets/eighth-rank/cf-analytics-token`. Put the account ID (from the dashboard's URL or
   overview, not secret) in `cf-account-id`.
4. **Look, and report back** (U8): does Notifications → Add → Usage Based Billing list Realtime or
   Calls? Does Billing → Billable Usage offer "Create budget alert"? If yes, set them as in §5.4.

### 7.2 How the secrets are used without being shown

- The trial programs read the files into memory and never print them. Logs show only lengths and
  the first 4 characters of the App ID.
- If the trial says go, the same files go into the relay **piped, never read by Claude**:

  ```sh
  cd workers/online-relay
  pnpm exec wrangler secret put REALTIME_APP_ID     < ~/.secrets/eighth-rank/realtime-app-id
  pnpm exec wrangler secret put REALTIME_APP_SECRET < ~/.secrets/eighth-rank/realtime-app-secret
  printf "$LIMIT_GB" | pnpm exec wrangler secret put VOICE_MONTHLY_LIMIT_GB   # the owner's chosen limit
  ```

  (Production files come from the production app; the TURN and analytics ones likewise.)

### 7.3 What runs

- A dev-only program `talk-trial` (an example in the `talk` crate, never shipped) contains a small
  in-process **signalling stub**. The stub makes exactly the Cloudflare calls the relay will make
  (`sessions/new`, `tracks/new` local and remote, `renegotiate`, `tracks/close` forced, TURN
  credentials, GraphQL).
- Two processes, **A** and **B**, on this computer each use their own private PipeWire
  (`virtual-audio.mjs`) or WAV in and out.
- Test signal: a "talking clock": 30 ms tone bursts every 100 ms, the pitch encoding a counter, plus
  a recorded phrase.
- No production relay or app change is deployed during the trial.

**Day 1: through Cloudflare, encrypted.**

1. A publishes, B subscribes, then both directions. Check that str0m 0.26.0 connects with the
   candidate-order workaround (§2.2).
2. Offers with no host candidate, and with only a STUN-derived one (U4). Read the SFU's answer for
   TCP or TLS candidates (U7).
3. SFrame `AES_128_GCM_SHA256_128` per packet: **zero decrypt failures over 30 minutes** (U3).
4. Latency: burst send time against arrival time at B on the same clock. Median and p95,
   one-way through the nearest Cloudflare location (U11).
5. Mute A for 5 minutes (DTX and silence): the track is not collected; audio resumes on unmute.
6. Hang up: forced close; B's sink goes silent within 1 s.

**Day 2: hard networks, reconnects, bytes.**

1. **UDP blocked:** B runs in a Docker container with `iptables -A OUTPUT -p udp -j DROP`, except
   DNS. B must fall back to TURN over TLS on `turn.cloudflare.com:443`. This is a sans-I/O TURN
   client (`rtc-turn` in TCP mode over rustls, or our own) plus `Candidate::relayed`.
2. **Forced relay mode** on the host as well, measuring latency over TURN.
3. **Reconnect:** cut B's UDP for 10 s, then for 40 s (past the reuse window). Then move B to
   another interface (phone hotspot). Expect audio back within 5 s through `Replace`.
4. **Bytes:** 30 minutes of continuous speech, 30 minutes of mostly silence (DTX), and 10 minutes
   over TURN/TLS.
   - Count our own sent and received bytes (str0m stats and the socket counters).
   - Query `callsUsageAdaptiveGroups` and `callsTurnUsageAdaptiveGroups` (U6): introspect the
     fields, check the 1-minute buckets, and note how long until the numbers appear.
   - Compare: Cloudflare egress per listener-hour against our count (U5). Set the default
     `VOICE_ESTIMATE_KBITS`.

**Day 3: real people, real devices, three systems.**

1. CI builds `talk-trial` on Linux, Windows and macOS (U10: `opusic-sys` with cmake, `str0m` with
   aws-lc-rs, cpal).
2. The owner and one helper on different networks (one on a phone hotspot; ideally one Windows or
   Mac) talk for 15 minutes using laptop speakers:
   - with `sonora` echo cancelling on, then off (U9), recording what each side receives;
   - then with a Bluetooth headset.
3. Latency across the two networks (U11).

### 7.4 Go / no-go

**Go** when all of these hold:

1. A str0m client connects through Cloudflare's SFU on all three systems, with first audio within
   3 s in at least 19 of 20 attempts.
2. Zero SFrame decrypt failures in 30 minutes: the SFU forwards encrypted Opus untouched.
3. Mouth-to-ear (one computer, through Cloudflare): median ≤ 250 ms, p95 ≤ 400 ms. Across two
   networks: median ≤ 400 ms.
4. A 5-minute mute keeps the track; unmute is instant.
5. Reconnect after a network change: audio back within 5 s (10 s past the reuse window).
6. Measured egress per listener-hour ≤ the 80 kbit/s estimate. Usage can be read with the
   read-only token; it appears within 10 minutes.
7. It builds on the three CI systems with nothing new installed beyond what the images have.

Soft criteria, where the owner decides:

- TURN/TLS on a UDP-blocked network works. If not: ship with "Voice could not connect from this
  network" there.
- Echo cancelling is good enough with laptop speakers. If not: ship with a "use headphones" hint
  and push to talk (no echo possible while the other side's microphone is closed).

**No-go** if 1, 2 or 6 fails. Then:

- try the webrtc-rs `rtc` core instead of str0m (1–2 days), and if that fails too,
- take the tutor plan's fallbacks (TURN-only §9.4, or our relay §9.2).

---

## 8. Test plan for the module

The project's rules apply: every test stands alone, tests are silent (null sinks), expected values
come from references, seeds are printed and kept, and flaky tests get a found cause.

### 8.1 Unit (all three systems)

- **SFrame:**
  - RFC 9605 Appendix C test vectors through our wrapper (the RFC's values, not our output).
  - Our KID/CTR encoding for KID 0/1 and CTR rollover at 8, 2⁸ and 2¹⁶ (the header must match
    §4.3 of the RFC byte for byte).
  - The key labels: a known-answer test with HKDF inputs written out by hand.
  - A wrong key or a flipped bit means nothing is played and the failure is counted.
- **Opus:** encode and decode a 1 kHz sine; the decoded frequency is measured with a Goertzel
  filter (1 kHz ± 10 Hz). DTX produces packets of ≤ 3 bytes in silence. FEC recovers one lost
  packet. The level of a full-scale sine is −3.01 dBFS (from the definition of RMS).
- **Jitter buffer:** in-order, reordered (up to 5), duplicates, a 20% loss burst, late packets
  (dropped), clock drift ±0.1%; output continuity (no gaps longer than 20 ms of zeros without PLC).
- **The core state machine:** every `SignalIn` in every state (proptest: any sequence, never a
  panic, never sends media before `Connected` and keys); mute sends only DTX/keepalive; `leave`
  stops all packets.
- **Signalling codec** (app side): sizes ≤ 4 KiB, strict JSON, unknown fields ignored, unknown
  types ignored.
- **Consent machine** (`online/call.rs`, proptest against an ideal model):
  - no `Channel::join` without the person's own Talk/Accept;
  - a stale request never rings;
  - crossing requests resolve to one call;
  - `call-end` from either side or the game's end always reaches `Idle`.

### 8.2 Deterministic simulation (sans-I/O, no sockets; extends the style of `online/sim.rs`)

- Two `talk` cores and a **stand-in SFU core** (a str0m `Rtc` per session in ICE-lite and RTP
  mode, forwarding RTP between sessions as Cloudflare does), on a seeded network: delay, jitter,
  burst loss, reordering, duplicates, one-way blackholes, NAT rebinding (new source port), and
  "UDP blocked" (then only the TURN path works).
- Virtual audio: the talking clock in, recorded out.
- **Checked:**
  - every burst is decoded or concealed;
  - latency is within the bound for the scenario;
  - zero decrypt failures with the right keys, and 100% refusal with the wrong ones;
  - after a blackhole of N s, audio is back within N + 5 s through `Replace`;
  - no media before consent, and no media after `leave` or `call-end`;
  - muted means only keepalive-size packets.
- About 2,000 seeds in CI and 100,000 nightly; failing seeds are kept in a regressions file (as
  `sim_regressions.txt`).

### 8.3 Process-level loopback (real sockets, CI on Linux, Windows, macOS)

- **`fake-realtime`** (a test binary): an HTTP server answering Cloudflare's paths and shapes from
  the OpenAPI schema (S2), checking the bearer, and running the stand-in SFU on real UDP.
  - Switches: refuse (`unauthorized`, 5xx, 406), lose a response, GC a track after 30 s without
    media, close sessions.
- **A UDP chaos relay** (seeded; delay, jitter, loss bursts, reorder, duplicates, blackhole, "UDP
  blocked").
- **A local TURN server** (`turn` 0.17.3's server) behind a rustls listener with a test
  certificate, for the TURN-over-TLS path.
- Two `talk-trial` processes with WAV sources and sinks (no audio devices on Windows or macOS
  runners).
- Ports are chosen per test (bound to 0), so tests never collide.

### 8.4 Relay (workerd/vitest, as 0.6.0)

- The `voice-*` control messages and their size and rate limits, the feature flag, the order of API
  calls per session, forced close on hang-up, leave or room end, `voice-replace`, and TURN minting.
  All of it runs against a mock of Cloudflare's API that asserts each request.
- The monthly ledger tests of §5.5.
- Settings parsing (§6).
- A test that `wrangler.toml` contains none of the secret names.
- The scenario list shared with the Rust relay model.

### 8.5 Real apps (Linux, `pnpm e2e:app`, tauri-driver; ports 4460+ as 0.6.0)

- Two apps, the local relay (workerd) with `REALTIME_API_BASE` → `fake-realtime`, and a private
  PipeWire per app.
- **Flows:**
  - Talk → Accept: the talking clock from A is recorded at B, and the other way.
  - Talk → Decline. Talk → no answer for 30 s.
  - Mute and unmute; hang up from each side.
  - A leaves the game during a call; the relay socket is cut (the call goes on), then UDP is cut
    (the call reconnects).
  - The relay's limit is reached (a test ledger preset just below the limit) → "Voice is not
    available this month."
  - Settings missing → "Voice is not available right now."
  - The friend's version is 0.6.0 → no Talk button.
  - Device list and switching.
- **Checks:** latency and loss against the chaos relay's own list of dropped packets. The phrase is
  heard by the app's own speech recogniser as the text that was played (the expected text is the
  recording's, never what the code printed). Silence after hang-up.
- Screenshots of the call bar, as with every UI change.

### 8.6 Live, opt-in

- `pnpm online:live` grows a voice step: two scripted clients through the deployed relay and the
  real SFU, one minute of the talking clock.
- Checks: latency, zero decrypt failures, and that Budget's estimate and the GraphQL measurement
  for that minute agree within the margin.

### 8.7 By hand (small)

- Two people on different networks: laptop speakers (echo), a Bluetooth headset (HSP switching),
  Windows with "Let desktop apps access your microphone" off, and macOS's first-use permission
  prompt.

---

## 9. Crates to add (all compatible with GPL-3.0-or-later)

| Crate | Version | Licence | Build needs | Why |
|---|---|---|---|---|
| `str0m` (no default features; `aws-lc-rs`) | 0.26.x (or the next release with #1218) | MIT OR Apache-2.0 | none new (`aws-lc-rs` 1.19.0 already in the build) | WebRTC: ICE, DTLS (`dimpl` 0.9.0), SRTP, RTP |
| `str0m-aws-lc-rs`, `dimpl`, `is`, `str0m-proto`, `sctp-proto` | 0.7.0, 0.9.0, 0.12.1, 0.8.x, 0.10.x | MIT OR Apache-2.0 | none | str0m's parts (SCTP is compiled in but unused) |
| `sframe` (`rust-crypto`) | 2.1.0 | MIT/Apache-2.0 | none (aes-gcm 0.11, hkdf 0.13, sha2 0.11: the app's versions) | E2EE of each Opus frame |
| `opus` (+ `opusic-sys`, libopus 1.6.1) | 0.4.0 (0.7.9) | MIT/Apache-2.0 (BSD-3-Clause) | **cmake + C compiler** (bundled) | codec |
| `sonora` | 0.3.0 | BSD-3-Clause | none (pure Rust) | echo cancelling, noise suppression, gain |
| `neteq` (if chosen over our own buffer) | 1.0.4 | (MIT OR Apache-2.0) AND BSD-3-Clause | none | adaptive jitter buffer, PLC |
| `rtc-turn` (+ `rtc-stun`, `rtc-shared`, `rtc-crypto`) (if chosen over our own) | 0.21.3 | MIT/Apache-2.0 | none | sans-I/O TURN client, UDP and TCP |
| `cpal`, `nnnoiseless`, `rustls`, `tokio` | in the app | Apache-2.0, BSD-3, Apache/MIT/ISC, MIT | – | devices, sockets, TLS |
| dev: `turn` (server) | 0.17.3 | MIT/Apache-2.0 | none | local TURN in tests |

- MIT, Apache-2.0, BSD-3-Clause and ISC are all GPL-3.0-compatible (Apache-2.0 with GPLv3, not
  GPLv2; the app is GPL-3.0-or-later).
- Pre-1.0 crates are pinned to exact versions, as the project does for the online crates.

---

## 10. Risks

1. **str0m as a client** is the less-tested side ("peer-2-peer … has received less testing").
   - Cloudflare's own client needed patches on 0.25.0: the ICE candidate order, plus SCTP receive
     limits for DataChannels, which we avoid.
   - Mitigation: the trial; pin versions; the candidate workaround with its own test; webrtc-rs
     as the fallback.
2. **Echo in two-way calls** (new with the 1-to-1 decision). Pure-Rust AEC3 is young on real
   laptops. Mitigation: trial day 3; headphones hint; push to talk.
3. **Spending:** behaviour past 1,000 GB is unknown (U1); the SFU usage dataset is undocumented
   (U6); calendar month vs billing period (U2).
   - Mitigation: our ledger with an over-estimating rate, the `max` with measured usage, a
     margin, a maximum call length, lease expiry by alarm, and the dashboard alerts.
4. **A moving API:** the SFU docs changed on 2026-12-09 (new endpoints and wording). The schema is
   still "2024-05-21". Mitigation: the request shapes are pinned in the mock, and the live opt-in
   test runs before each release.
5. **Networks without UDP** need TURN over TLS: more code (TURN client and TLS framing) and more
   egress.
6. **The relay grows:**
   - SDP messages up to 4 KiB.
   - Budget calls per call (start, renew every ~5 min, end), so a few more Durable Object requests
     per call-hour.
   - Budget alarms, which are new for this relay.
   - The single Budget object is a hot spot only far above our scale (1,000 requests/s soft limit).
7. **Compatibility:** 0.6.0 apps refuse unknown message kinds and 0.6.0 relays refuse unknown
   control types, so both need the version and feature gates of §4.3–4.4. Getting either gate
   wrong breaks games, not only voice. Real-app tests cover mixed versions.
8. **Attack surface:** DTLS, SRTP, STUN and RTP parsers now read network input. str0m has
   malformed-input tests. SFrame failures are counted, never played. The TURN client parses only
   Cloudflare's replies over TLS.
9. **Platforms:**
   - Windows' microphone privacy switch: what capture returns when it is off is undocumented, so
     the app shows a level meter and "We hear nothing".
   - macOS permission: already declared for blindfold listening.
   - Bluetooth headsets drop to narrowband when the microphone opens.
   - PipeWire and PulseAudio variety on Linux.
10. **Privacy:** Cloudflare sees each person's address and when and how much they talk, but not what
    they say. The relay sees SDP. The privacy page (online-privacy.md) must say so before release.

## 11. Effort after a GO (rough)

| Part | Days |
|---|---|
| `talk` crate: core (str0m, SFrame, Opus, jitter buffer), audio engine (cpal, AEC, mixing, devices), TURN/TLS, runner | 8–10 |
| Relay: voice signalling in Room, ledger, leases, alarm and GraphQL in Budget, settings, stats | 3–4 |
| App: `online/call.rs`, sealed call messages, version and feature gates, Tauri commands and events, call bar UI | 3 |
| Tests: simulation + stand-in SFU, `fake-realtime`, chaos, TURN, relay, real-app, live | 4–5 |
| **Total** | **18–22** (plus the 3-day trial) |

---

## Sources (all read 2026-12-12)

| | Source |
|---|---|
| S1 | Realtime SFU Connection API: https://developers.cloudflare.com/realtime/sfu/api/ (dateModified 2026-12-09) |
| S2 | OpenAPI schema: https://developers.cloudflare.com/realtime/static/realtime-api-2024-05-21.yaml |
| S3 | SFU docs index: https://developers.cloudflare.com/realtime/sfu/llms.txt |
| S4 | Connection patterns: https://developers.cloudflare.com/realtime/sfu/get-started/connection-patterns/ |
| S5 | Negotiation and session lifecycle: https://developers.cloudflare.com/realtime/sfu/concepts/negotiation/ (2026-12-09) |
| S6 | Error codes: https://developers.cloudflare.com/realtime/sfu/observability/error-codes/ |
| S7 | Limits, timeouts and quotas: https://developers.cloudflare.com/realtime/sfu/platform/limits/ (2026-12-09) |
| S8 | Realtime SFU overview: https://developers.cloudflare.com/realtime/sfu/ (2026-09-22) |
| S9 | Sessions and tracks: https://developers.cloudflare.com/realtime/sfu/concepts/sessions-tracks/ (2026-12-09) |
| S10 | RealtimeKit: https://developers.cloudflare.com/realtime/realtimekit/ and …/realtimekit/faq/ |
| S11 | Embedded devices example: https://developers.cloudflare.com/realtime/sfu/examples/embedded-devices/ |
| S12 | Pocket Radio firmware walkthrough and source: https://github.com/cloudflare/realtime-examples/blob/main/esp32-radio/firmware/docs/sfu.md, `firmware/Cargo.toml`, `crates/radio-webrtc/src/connection.rs`, `network.rs` |
| S13 | Pocket Radio errata and patches: …/esp32-radio/ERRATA.md, THIRD_PARTY.md, firmware/vendor/str0m/PATCH.md, vendor/str0m-rust-crypto/PATCH.md |
| S14 | str0m README, CHANGELOG, Cargo.toml (main) and the 0.26.0 crate source: https://github.com/algesten/str0m |
| S15 | `is` 0.12.1 crate source (candidate.rs, parse.rs) |
| S16 | Realtime TURN: https://developers.cloudflare.com/realtime/turn/ |
| S17 | TURN credentials: https://developers.cloudflare.com/realtime/turn/generate-credentials/ |
| S18 | TURN FAQ: https://developers.cloudflare.com/realtime/turn/faq/ |
| S19 | SFU pricing: https://developers.cloudflare.com/realtime/sfu/platform/pricing/ (2026-09-22) |
| S20 | SFU get started: https://developers.cloudflare.com/realtime/sfu/get-started/ |
| S21 | API, create SFU app: https://developers.cloudflare.com/api/resources/calls/subresources/sfu/methods/create/ |
| S22 | Wrangler commands index: https://developers.cloudflare.com/workers/wrangler/commands/ |
| S23 | Monitor billable usage: https://developers.cloudflare.com/billing/manage/billable-usage/ |
| S24 | Spending limits: https://developers.cloudflare.com/billing/manage/spend-management/ and usage-based billing: https://developers.cloudflare.com/billing/understand/usage-based-billing/ |
| S25 | Budget alerts: https://developers.cloudflare.com/billing/manage/budget-alerts/ |
| S26 | TURN analytics (GraphQL): https://developers.cloudflare.com/realtime/turn/analytics/ |
| S27 | Cloudflare dashboard strings (datamined): https://github.com/Cloudflare-Mining/Cloudflare-Datamining, `data/dashboard-translations/custom_dashboards.json` line 1325 |
| S28 | Third-party code querying `callsUsageAdaptiveGroups` (GitHub code search, 44 results), e.g. oqzl/cfFreeUsage README, livediagram-app/liveworkspace.app `livehuddle/apps/api/src/calls/realtime-usage.ts`, Plovatto/API-SparkChat `src/modules/realtime-quota/usage-meter.ts` |
| S29 | GraphQL Analytics limits: https://developers.cloudflare.com/analytics/graphql-api/limits/ (2026-11-23) |
| S30 | GraphQL sampling: https://developers.cloudflare.com/analytics/graphql-api/sampling/ |
| S31 | Notifications available: https://developers.cloudflare.com/notifications/notification-available/ |
| S32 | Data-localization GraphQL dataset list (non-exhaustive; no Calls datasets listed): https://developers.cloudflare.com/data-localization/metadata-boundary/graphql-datasets/ |
| S33 | Workers secrets: https://developers.cloudflare.com/workers/configuration/secrets/ (2026-11-30) |
| S34 | Wrangler `secret put`: https://developers.cloudflare.com/workers/wrangler/commands/workers/ |
| S35 | Wrangler configuration (`keep_vars`, `secrets.required`, source of truth): https://developers.cloudflare.com/workers/wrangler/configuration/ and environment variables: https://developers.cloudflare.com/workers/configuration/environment-variables/ |
| S36 | crates.io API (`/api/v1/crates/<name>` and `/dependencies`) for str0m, str0m-*, dimpl, is, webrtc, rtc, rtc-turn, turn, sframe, opus, opusic-sys, audiopus, opus-rs, ropus, mousiki, unsafe-libopus, webrtc-audio-processing, sonora, aec3, neteq, cpal, nnnoiseless, turmoil |
| S37 | webrtc-rs READMEs: https://github.com/webrtc-rs/webrtc, https://github.com/webrtc-rs/rtc |
| S38 | RFC 9605 (SFrame): https://www.rfc-editor.org/rfc/rfc9605.txt |
| S39 | sframe-rs README and Cargo.toml: https://github.com/TobTheRock/sframe-rs |
| S40 | Cloudflare blog, Orange Me2eets (2025-06-26): https://blog.cloudflare.com/orange-me2eets-we-made-an-end-to-end-encrypted-video-calling-app-and-it-was/ |
| S41 | cpal CHANGELOG: https://github.com/RustAudio/cpal/blob/master/CHANGELOG.md |
| S42 | opusic-sys README and features: https://github.com/DoumanAsh/opusic-sys; `opus` 0.4.0 source |
| S43 | neteq README: https://github.com/security-union/videocall-rs/tree/main/neteq |
| S44 | sonora README: https://github.com/dignifiedquire/sonora |
| S45 | webrtc-audio-processing README: https://github.com/tonarino/webrtc-audio-processing |
| S46 | GraphQL API token: https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/ |
| S47 | Durable Objects alarms, lifecycle, pricing: https://developers.cloudflare.com/durable-objects/api/alarms/, …/concepts/durable-object-lifecycle/, …/platform/pricing/ |

Pages that could not be read or did not answer: a third-party gist about Cloudflare GraphQL
(404); Cloudflare's docs search returned nothing for `callsUsageAdaptiveGroups`. The API page for
creating an SFU app does not say whether its secret can be shown again.
