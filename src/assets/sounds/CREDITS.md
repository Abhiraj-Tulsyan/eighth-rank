# Sound credits

Every sound file shipped with 8th Rank, with its source and licence. A test checks that each
`.wav` in this folder is listed here.

There are five move sounds, the same for both sides: `move.wav` for every normal move,
`capture.wav` for captures, `castle.wav` for castling, `check.wav` for check and
`checkmate.wav` for checkmate; `wrong_move_puzzle.wav` for a move that is not the
solution of a puzzle; `game_over.wav` for a game that ends other than by checkmate
(a resignation or a draw), played once the last move's sound has finished; `chime.wav`, a
soft chime when a friend moves on an online board that is not the main one; and `ring.wav`,
played once when a friend asks to talk.

| File                                                                  | Source                                                                                   | Licence                                                | Changes                                                                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `move.wav`, `capture.wav`, `castle.wav`, `check.wav`, `checkmate.wav` | Supplied by the project owner, Abhiraj Tulsyan (original source to be added)             | Used with written permission held by the project owner | Silence at the start and end trimmed; the sound itself is unchanged          |
| `wrong_move_puzzle.wav`                                               | Supplied by the project owner, Abhiraj Tulsyan, 2026-12-11 (original source to be added) | Used with written permission held by the project owner | Silence at the end trimmed (1.06 s to 0.52 s); the sound itself is unchanged |
| `game_over.wav`                                                       | Supplied by the project owner, Abhiraj Tulsyan, 2026-12-11 (original source to be added) | Used with written permission held by the project owner | Silence at the start (0.4 s) and end trimmed; the sound itself is unchanged  |
| `chime.wav`                                                           | Made for 8th Rank with ffmpeg, 2026-12-13 (the command below)                            | CC0 1.0 (a plain synthesised tone)                     | None                                                                         |
| `ring.wav`                                                            | Made for 8th Rank with ffmpeg, 2026-12-14 (the command below)                            | CC0 1.0 (two plain synthesised tones)                  | None                                                                         |

The owner's original files were `move_piece.mp3` (→ `move.wav`), `capture.mp3`, `castle.mp3`,
`check_sound.mp3` (→ `check.wav`), `check_mate.mp3` (→ `checkmate.wav`), `wrong_puzzle_move.wav`
(→ `wrong_move_puzzle.wav`; it replaced the first one, `wrong_sound.mp3`, on 2026-12-11) and `game_over.mp3` (→ `game_over.wav`). Each
began with about half a second of silence, which would make the sound play late, so only the
silence was removed:

```
ffmpeg -i <original> -af "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.005,areverse,silenceremove=start_periods=1:start_threshold=-60dB:start_silence=0.03,areverse" -c:a pcm_s16le <name>.wav
```

No pitch, speed or volume change.

`chime.wav` is synthesised, not recorded: a 1046.5 Hz tone with a faint octave above it, a 4 ms
start and a quick fade, 0.3 s:

```
ffmpeg -f lavfi -i "aevalsrc='0.5*(0.8*sin(2*PI*1046.5*t)+0.2*sin(2*PI*2093*t)*exp(-20*t))*exp(-12*t)*min(1\,t/0.004)*(1-t/0.3)':s=44100:d=0.3:c=stereo" -c:a pcm_s16le chime.wav
```

`ring.wav` is synthesised too: two notes, 1318.5 Hz for 0.2 s then 1046.5 Hz fading out, each with
a 4 ms start, 0.42 s in all:

```
ffmpeg -f lavfi -i "aevalsrc='0.5*(lt(t\,0.2)*sin(2*PI*1318.5*t)*min(1\,t/0.004)*min(1\,(0.2-t)/0.01)+gte(t\,0.2)*sin(2*PI*1046.5*t)*min(1\,(t-0.2)/0.004)*exp(-6*(t-0.2)))*(1-t/0.42)':s=44100:d=0.42:c=stereo" -c:a pcm_s16le ring.wav
```
