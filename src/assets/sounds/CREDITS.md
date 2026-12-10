# Sound credits

Every sound file shipped with 8th Rank, with its source and licence. A test checks that each
`.wav` in this folder is listed here.

There are five sounds, the same for both sides: `move.wav` for every normal move,
`capture.wav` for captures, `castle.wav` for castling, `check.wav` for check and
`checkmate.wav` for checkmate.

| File                                                                  | Source                                                                       | Licence                                                | Changes                                                             |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| `move.wav`, `capture.wav`, `castle.wav`, `check.wav`, `checkmate.wav` | Supplied by the project owner, Abhiraj Tulsyan (original source to be added) | Used with written permission held by the project owner | Silence at the start and end trimmed; the sound itself is unchanged |

The owner's original files were `move_piece.mp3` (→ `move.wav`), `capture.mp3`, `castle.mp3`,
`check_sound.mp3` (→ `check.wav`) and `check_mate.mp3` (→ `checkmate.wav`). Each began with about half a second of silence, which
would make the sound play late, so only the silence was removed:

```
ffmpeg -i <original> -af "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.005,areverse,silenceremove=start_periods=1:start_threshold=-60dB:start_silence=0.03,areverse" -c:a pcm_s16le <name>.wav
```

No pitch, speed or volume change.
