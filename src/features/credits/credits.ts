/**
 * What 8th Rank is built from and ships, each with what it is used for, where
 * it comes from and its licence (shown on the Credits page, opened from the
 * status bar). The facts come from the repository: README "Built with",
 * src/features/learn/data/README.md, src/assets/sounds/CREDITS.md,
 * scripts/engines.lock.json, the voice pack (src-tauri/src/voice), the voice
 * calls' crate (src-tauri/crates/talk/Cargo.toml) and each package's own
 * licence field. Every library, with its version and licence,
 * is also in libraries.json (written by scripts/credits-libraries.mjs).
 */

/** The licence texts the entries link to (each also allowed by src/lib/links.ts). */
export const LICENCES = {
  gpl3: { name: "GPL-3.0", url: "https://www.gnu.org/licenses/gpl-3.0.html" },
  gpl3Later: { name: "GPL-3.0-or-later", url: "https://www.gnu.org/licenses/gpl-3.0.html" },
  agpl3: { name: "AGPL-3.0", url: "https://www.gnu.org/licenses/agpl-3.0.html" },
  gpl2Later: { name: "GPL-2.0-or-later", url: "https://www.gnu.org/licenses/old-licenses/gpl-2.0.html" },
  ccBySa4: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
  cc0: { name: "CC0 1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" },
  apache2: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
  mit: { name: "MIT", url: "https://opensource.org/license/mit" },
  mitOrApache2: { name: "MIT or Apache-2.0", url: "https://opensource.org/license/mit" },
  bsd3: { name: "BSD-3-Clause", url: "https://opensource.org/license/bsd-3-clause" },
  sqlite: { name: "Public domain", url: "https://sqlite.org/copyright.html" },
} as const;

export interface Licence {
  name: string;
  /** The licence's text, when it has one to link to. */
  url?: string;
}

export interface Credit {
  name: string;
  /** What the app uses it for. */
  usedFor: string;
  /** Where it comes from. */
  source: { label: string; url: string };
  licence: Licence;
  /** What was changed, or anything else the licence or the source asks to say. */
  note?: string;
}

export interface CreditGroup {
  title: string;
  /** A line under the title. */
  about?: string;
  credits: Credit[];
}

/** The engines. The phone, which has no Credits page, shows these in Help and about. */
export const ENGINE_CREDITS: Credit[] = [
  {
    name: "Stockfish 19",
    usedFor: "The chess engine: the computer opponent, analysis, hints and move feedback",
    source: { label: "stockfishchess.org", url: "https://stockfishchess.org" },
    licence: LICENCES.gpl3,
  },
  {
    name: "Maia-3 5M",
    usedFor: "The human-like opponent, and what players of a rating play in analysis",
    source: { label: "github.com/CSSLab/maia3", url: "https://github.com/CSSLab/maia3" },
    licence: LICENCES.agpl3,
    note: "By the Computational Social Science Lab of the University of Toronto. Changed on 27 December 2026: the network is converted to another file format, with its numbers stored in 16 bits. The scripts that do it are in 8th Rank's source code (scripts/maia); the original network and its code are attached to each release on GitHub.",
  },
];

export const CREDIT_GROUPS: CreditGroup[] = [
  {
    title: "Chess",
    credits: [
      ...ENGINE_CREDITS,
      {
        name: "chessground",
        usedFor: "The board and its pieces' movement",
        source: {
          label: "github.com/lichess-org/chessground",
          url: "https://github.com/lichess-org/chessground",
        },
        licence: LICENCES.gpl3Later,
      },
      {
        name: "cburnett pieces",
        usedFor: "The piece pictures, by Colin M.L. Burnett (as chessground ships them)",
        source: {
          label: "lichess's list of its pieces and their licences",
          url: "https://github.com/lichess-org/lila/blob/master/COPYING.md",
        },
        licence: LICENCES.gpl2Later,
      },
      {
        name: "chessops",
        usedFor: "The rules of chess, reading and writing PGN and FEN",
        source: { label: "github.com/niklasf/chessops", url: "https://github.com/niklasf/chessops" },
        licence: LICENCES.gpl3Later,
      },
    ],
  },
  {
    title: "Games, puzzles and openings",
    credits: [
      {
        name: "Lichess puzzle database",
        usedFor: "About 290,000 puzzles, and the positions of the Checks and captures drill",
        source: { label: "database.lichess.org", url: "https://database.lichess.org/#puzzles" },
        licence: LICENCES.cc0,
      },
      {
        name: "Lichess chess-openings",
        usedFor: "The names, ECO codes and moves of the openings",
        source: {
          label: "github.com/lichess-org/chess-openings",
          url: "https://github.com/lichess-org/chess-openings",
        },
        licence: LICENCES.cc0,
      },
      {
        name: "lichess.org broadcasts",
        usedFor:
          "The games of the 2026 World Championship match, and of World Rapid and World Blitz 2024 and 2025",
        source: { label: "lichess.org/broadcast", url: "https://lichess.org/broadcast" },
        licence: LICENCES.ccBySa4,
        note: "Changed: only the moves and basic headers are kept (comments, clock times and engine evaluations are left out), with the headers written the same way for every game and the official round and board. In World Rapid and World Blitz, boards with no moves and games whose result is not the official one are left out, and moves recorded after a dead position (where the Laws end the game) are cut. In the 2026 match, Gukesh's name is spelt as in the 2024 match. Otherwise the moves and results are not changed. 8th Rank's copy of these games is also under CC BY-SA 4.0.",
      },
      {
        name: "pgnmentor.com",
        usedFor: "The games of the World Championship matches from 1886 to 2024",
        source: { label: "pgnmentor.com", url: "https://www.pgnmentor.com/files.html" },
        licence: { name: "No licence stated: free to download; game scores are records of fact" },
        note: "Only the moves and basic headers are kept.",
      },
    ],
  },
  {
    title: "Voice",
    about: "Downloaded only when you set up voice (Settings → Voice); eSpeak NG is part of the app.",
    credits: [
      {
        name: "Kokoro 82M, the “Heart” voice",
        usedFor: "Speaking the computer's moves",
        source: {
          label: "huggingface.co/hexgrad/Kokoro-82M",
          url: "https://huggingface.co/hexgrad/Kokoro-82M",
        },
        licence: LICENCES.apache2,
      },
      {
        name: "Cohere Transcribe 2.0 Nano",
        usedFor: "Hearing the moves you say",
        source: {
          label: "huggingface.co/Masterx/cohere-transcribe-2.0-nano-ONNX",
          url: "https://huggingface.co/Masterx/cohere-transcribe-2.0-nano-ONNX",
        },
        licence: LICENCES.apache2,
      },
      {
        name: "eSpeak NG (espeak-ng-rs)",
        usedFor: "Turning the words to say into sounds for the voice",
        source: {
          label: "github.com/eugenehp/espeak-ng-rs",
          url: "https://github.com/eugenehp/espeak-ng-rs",
        },
        licence: LICENCES.gpl3Later,
      },
      {
        name: "ONNX Runtime",
        usedFor: "Running the voice models on your computer",
        source: { label: "onnxruntime.ai", url: "https://onnxruntime.ai" },
        licence: LICENCES.mit,
      },
    ],
  },
  {
    title: "Voice calls",
    about: "Used only in a call during an online game, after your friend accepts it.",
    credits: [
      {
        name: "Opus (libopus 1.6.1)",
        usedFor: "Compressing the sound of your voice to send it, and opening your friend's",
        source: { label: "opus-codec.org", url: "https://opus-codec.org" },
        licence: LICENCES.bsd3,
        note: "Built from source into the app (through the opusic-sys crate).",
      },
      {
        name: "str0m",
        usedFor: "The WebRTC connection that carries the call (ICE, DTLS, SRTP, RTP)",
        source: { label: "github.com/algesten/str0m", url: "https://github.com/algesten/str0m" },
        licence: LICENCES.mitOrApache2,
      },
      {
        name: "sframe",
        usedFor: "Encrypting each piece of the call end to end (SFrame, RFC 9605)",
        source: {
          label: "github.com/TobTheRock/sframe-rs",
          url: "https://github.com/TobTheRock/sframe-rs",
        },
        licence: LICENCES.mitOrApache2,
      },
      {
        name: "cpal",
        usedFor: "The microphone and the speaker",
        source: { label: "github.com/RustAudio/cpal", url: "https://github.com/RustAudio/cpal" },
        licence: LICENCES.apache2,
      },
      {
        name: "sonora",
        usedFor:
          "Echo cancelling and noise suppression on your microphone in a call (a pure-Rust port of WebRTC's audio processing, AEC3)",
        source: {
          label: "github.com/dignifiedquire/sonora",
          url: "https://github.com/dignifiedquire/sonora",
        },
        licence: LICENCES.bsd3,
      },
      {
        name: "pulseaudio (pulseaudio-rs)",
        usedFor:
          "On Linux, the microphones and speakers by the names your desktop shows (through PulseAudio or PipeWire)",
        source: {
          label: "github.com/colinmarc/pulseaudio-rs",
          url: "https://github.com/colinmarc/pulseaudio-rs",
        },
        licence: LICENCES.mit,
      },
      {
        name: "Cloudflare Realtime",
        usedFor:
          "The service that passes the call's sound between the two apps; it cannot hear it, as the voice is encrypted end to end",
        source: {
          label: "developers.cloudflare.com/realtime",
          url: "https://developers.cloudflare.com/realtime/",
        },
        licence: { name: "An online service, not part of the app (Cloudflare's terms)" },
      },
    ],
  },
  {
    title: "The app",
    about: "No fonts are shipped: the app uses your system's own.",
    credits: [
      {
        name: "Tauri",
        usedFor: "The desktop app around the window",
        source: { label: "tauri.app", url: "https://tauri.app" },
        licence: LICENCES.mitOrApache2,
      },
      {
        name: "React",
        usedFor: "Drawing the screens",
        source: { label: "react.dev", url: "https://react.dev" },
        licence: LICENCES.mit,
      },
      {
        name: "Mantine",
        usedFor: "Buttons, lists, dialogs and the rest of the screens",
        source: { label: "mantine.dev", url: "https://mantine.dev" },
        licence: LICENCES.mit,
      },
      {
        name: "Tabler Icons",
        usedFor: "The icons",
        source: { label: "tabler.io/icons", url: "https://tabler.io/icons" },
        licence: LICENCES.mit,
      },
      {
        name: "SQLite",
        usedFor: "Storing your games, puzzles and settings",
        source: { label: "sqlite.org", url: "https://sqlite.org" },
        licence: LICENCES.sqlite,
      },
      {
        name: "Sounds",
        usedFor: "Move, capture, castling, check, checkmate, wrong-move and game-over sounds",
        source: {
          label: "supplied by the project owner",
          url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/blob/main/src/assets/sounds/CREDITS.md",
        },
        licence: { name: "Used with written permission held by the project owner" },
      },
    ],
  },
];

/** Every page the Credits page links to: its sources and licences (src/lib/links.ts allows exactly these). */
export function creditLinks(): string[] {
  const urls = CREDIT_GROUPS.flatMap((g) => g.credits.flatMap((c) => [c.source.url, c.licence.url]));
  return [...new Set(urls.filter((u): u is string => Boolean(u)))].sort();
}
