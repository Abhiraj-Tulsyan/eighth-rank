# Sound credits

Every sound file shipped with 8th Rank, with its source and licence. A test checks that each
`.wav` in this folder is listed here.

There are five move sounds, the same for both sides: `move.wav` for every normal move,
`capture.wav` for captures, `castle.wav` for castling, `check.wav` for check and
`checkmate.wav` for checkmate; `wrong_move_puzzle.wav` for a move that is not the
solution of a puzzle; and `game_over.wav` for a game that ends other than by checkmate
(a resignation or a draw), played once the last move's sound has finished.

| File                                                                  | Source                                                                                   | Licence                                                | Changes                                                                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `move.wav`, `capture.wav`, `castle.wav`, `check.wav`, `checkmate.wav` | Supplied by the project owner, Abhiraj Tulsyan (original source to be added)             | Used with written permission held by the project owner | Silence at the start and end trimmed; the sound itself is unchanged          |
| `wrong_move_puzzle.wav`                                               | Supplied by the project owner, Abhiraj Tulsyan, 2026-12-11 (original source to be added) | Used with written permission held by the project owner | Silence at the end trimmed (1.06 s to 0.52 s); the sound itself is unchanged |
| `game_over.wav`                                                       | Supplied by the project owner, Abhiraj Tulsyan, 2026-12-11 (original source to be added) | Used with written permission held by the project owner | Silence at the start (0.4 s) and end trimmed; the sound itself is unchanged  |

The owner's original files were `move_piece.mp3` (→ `move.wav`), `capture.mp3`, `castle.mp3`,
`check_sound.mp3` (→ `check.wav`), `check_mate.mp3` (→ `checkmate.wav`), `wrong_puzzle_move.wav`
(→ `wrong_move_puzzle.wav`; it replaced the first one, `wrong_sound.mp3`, on 2026-12-11) and `game_over.mp3` (→ `game_over.wav`). Each
began with about half a second of silence, which would make the sound play late, so only the
silence was removed:

```
ffmpeg -i <original> -af "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.005,areverse,silenceremove=start_periods=1:start_threshold=-60dB:start_silence=0.03,areverse" -c:a pcm_s16le <name>.wav
```

No pitch, speed or volume change.
