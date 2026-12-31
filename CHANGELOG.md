# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org).

## Unreleased

- Snap installations explain how to refresh through the Snap Store when an update is available.

## [1.0.1] — 2026-12-31

### Changed

- The coach gives a reason for more of your mistakes. It now also says what you lose a few moves
  later, or what you could have won, and shows the moves: "White can now win your bishop on
  g4: 9. Nxf6+ Qxf6 10. Qxg4."
- When there is no such reason, the coach says how the game changed in plain words instead of
  percentages, and what the better move does: "O-O was better: it brings your king to safety. You
  were a little better, and now it is about equal."
- The eight computer levels are in order now: each one is stronger than the one below, and the
  rating shown is honest. Levels 2 and 3 are easier than before, levels 4 to 6 are harder.
- Every board in Learn can be turned round, and an opening for Black is shown from Black's side.
- Puzzles remembers the level, phase and theme you chose last.
- Analysis asks before your own moves are lost: with Delete, with New board, and when you analyse
  another game.
- On Android, Back closes a window or goes one step up. Before, it closed the whole app.
- When you are on another page, 8th Rank tells you when your friend online joins, moves, offers a
  draw or leaves, also with only one game.
- Analysis: the coach's reason for a move of the player at the top of the board starts with
  "For Black:" or "For White:". Before, it said "your" and meant the other player.
- Parallel view shows "Your move" as a small green sign, so the names of the boards have more room.

### Fixed

- Starting 8th Rank a second time says that it is already open. Before, two copies could write over
  each other's games.
- Games: a deleted game no longer comes back at the next start, the list shows a result as soon as a
  game ends, the buttons of every game stay in view in a small window, and a game you tapped no
  longer opens after you changed the list.
- On Windows, an update no longer closes 8th Rank while you play a game without a clock. When an
  update fails, 8th Rank says why, and an update that only waits for a restart is not downloaded
  again.
- On Android, Cancel stops an update until the last moment, and an update that was cut off leaves
  nothing on the phone.
- On Android, an update no longer closes 8th Rank in the middle of an online game, a session, a
  call or a game with a clock after you closed the update's window.
- The board: the numbers 8, 6, 4 and 2 can be read, and in a small window every letter stands under
  its own file.
- Promotion with the keyboard: Enter takes the queen, and the arrow keys go to the other pieces.
- The coach no longer calls a piece "free" when it was taken back after a fair swap, and no longer
  takes castling for winning a rook.
- Learn: every section can be seen in the menu, and the openings are found by their British spelling
  too, such as "French Defence".
- On Android, Learn shows the reason and Next after an answer without scrolling, Analysis keeps the
  shown move in view, and Games counts whole moves.
- Online: a chat message right after a rematch is no longer lost, and when your friend's connection
  dies just before their time runs out, you win on time sooner.
- Online: the Join window stays until the board is there. Before, closing it in that moment left your
  friend in a game that you could not see.
- Closing 8th Rank no longer says that you can come back to an online game you left, or to a game
  that nobody has joined yet.
- Sessions: the buttons beside a notice, such as Group chat and Leave session, can be pressed while
  it shows.
- The result of a finished game that you closed stays closed when you come back to Play: on Android,
  and in online games on computers.
- Sessions: an answer that arrives after the end says "Too late" instead of "No attempt", and the
  chat names every student as the list does.

## [0.9.9] — 2026-12-29

### Added

- Play Maia, a computer opponent that plays like people: choose Stockfish or Maia when you start
  a game, and for Maia a rating from 600 to 2600. It makes the moves, and the mistakes, that
  players of that rating make, and it does not always answer the same way. It works offline, on
  computers and on Android. Stockfish still gives the eval bar, the hints and the move feedback.
- On Android, the app from GitHub updates itself: Update downloads the new version and Android
  installs it, with your games and settings kept. Android asks for your permission the first time.
  This works from this version on, so install this one from GitHub once more yourself. The app
  from Google Play still updates through Google Play.

### Fixed

- On Android, when your version is too old for online games and sessions, the message has an
  Update button. Before, it only had Retry, which could not help.
- On Android, when Stockfish could not start or stopped during a game, a new game or a take-back
  starts it again. Before, the message went away and the computer never moved.
- On Android, a hint is only for the position you asked it in: it goes when you move, open another
  game or leave Play. Before, it could appear in another saved game that you opened.
- On Android, Hint now says so when Stockfish is not running. Before, Show where could stay grey.
- Online, a friend whose time runs out loses on time, also when they have left for good. Before,
  the game could go on waiting for them. The result also stays when you close 8th Rank and open
  it again while your friend is away.
- When the result of an online game could not be saved, it is tried again, also when you leave the
  board or start a rematch, and 8th Rank tells you and offers Retry save. A game you open again
  after a restart keeps its day in Games.
- Online, old messages of a long chat no longer count as unread again, and the choice of a
  promotion piece closes when the game ends.
- Taking back a move after a game against the computer has ended keeps the finished game in Games.
  Playing on is a new game. Before, the result was lost.
- A game you delete in Games no longer comes back when a move of it was just being saved, or with
  the next change of its board. Continue opens a game with its last change, never an older copy.
- Continue on a game that is on the board already no longer gives a player clock time back, and a
  saved game that opens late no longer takes the place of a game you began meanwhile. Time that runs
  out while another page is open ends the game then, and the result is saved.
- On a computer, Continue shows your saved game also while online games are open. Before, its clock
  ran unseen behind them.
- When a game could not be saved, you can try again from its own board, and an update waits until
  it is saved. Before, the update closed 8th Rank and the game was lost. An update also waits for
  an online game, a session, a call or a game with a clock that begins while it downloads.
- On Android, Copy works on phones with an older Android System WebView too, and a phone without
  enough free space for an update says so.
- My puzzles: a page left open overnight counts the puzzles due today, and a move the engine could
  not check no longer counts as wrong.
- Sessions: an answer in the last moment of a puzzle round counts, also on a slow connection, and
  students with the same name are told apart everywhere.
- When a setting cannot be saved, it goes back to what was saved last, and a newer change to it stays.
- The backup made before an update is kept, also when the computer's clock was set back.

## [0.9.8] — 2026-12-23

### Fixed

- On a busy computer the engine starts quickly again. In 0.9.7 it could miss its 10 second
  limit, show an error and stay off until you pressed Restart in Engines. It now gives way to the
  board, clocks and sounds once it has loaded, not before, and has up to 2 minutes to start.

## [0.9.7] — 2026-12-22

### Changed

- On a computer, analysis starts at depth 15 (was 22), which most positions reach within
  about a second, and goes up to 28 (was 40). A depth you chose yourself stays, up to 28.
- In analysis, the engine thinks about a position for at most 1 minute on a computer and
  20 seconds on a phone, then keeps the lines it found: "Time's up (1 minute) · depth 13 of 15",
  or "Time's up · 12/15" on a phone. A move not judged in that time gets no mark.
- Analysis has more memory: up to 512 MB on a computer and 256 MB on a phone (was 16 MB).
- On many phones the engine analyses faster: it uses newer processors' faster instructions, and
  up to 4 threads (was 2) with 4 GB of memory or more.
- Level 8 (Maximum) plays stronger on a computer: it uses up to 8 threads (was 1).
  The other levels use 2.
- The engine is set to give way to the board, clocks and sounds while it thinks.

### Fixed

- An engine that stops answering no longer holds up analysis: it is closed, and the next
  position starts a new one.
- A new game from the position just analysed gives your first move its mark.
- Theoretical draws gives a position the same verdict however quickly you move.
- On Android, Learn's engine stops while the app is in the background.
- Reloading the window no longer leaves the old engine running.

## [0.9.6] — 2026-12-20

### Changed

- **Sessions** take up to 25 students (was 10). The teacher and every student need the latest
  version.
- The first tab on the Puzzles page is now called **Puzzles**, and Learn → Tactics and mates no
  longer names where its puzzles come from. The Credits page still names the source.

### Fixed

- Analysis marks every move of the line, also the moves you step past quickly with Forward,
  Back or Last move. Before, a move kept no mark until you stepped back onto it. Once the
  position on the board is analysed, the engine goes on to the positions you skipped, nearest
  first, so the move you are on is marked first (#92).
- On Android, the first Chess.com sync no longer freezes the screen for a few seconds while it
  names the openings.

## [0.9.5] — 2026-12-19

### Required

- Update on every device: online games and Sessions need 0.9.5 on both sides. Finish any
  live online game or class before updating.

### Added

- Bring your Chess.com games into 8th Rank to analyse them, on the desktop and on Android.
  Connect your account in Settings → Accounts with your username: 8th Rank first shows who
  that name belongs to and their latest game, and connects only after "Yes, that's me".
  Your last games of the month (up to 30) come in at first; Sync in Games → Chess.com then
  brings the games you finish later (from the last two months at most). Each game shows
  the kind of game, your opponent and their rating, and a mark for a win, a loss or a draw;
  on the desktop also your rating, the accuracy and the opening. Games against Chess.com's
  computer opponents are not in its public data, so they do not come in. No password and
  no sign-in: 8th Rank reads only what Chess.com shows everyone. 8th Rank is not affiliated
  with Chess.com.
- Games on the desktop has two tabs: the games played in 8th Rank, and your Chess.com games.

### Changed

- On Android, Settings is a short menu of sections: General, Analysis, Accounts, Updates,
  and Help and about. Games opens on your games against the computer, and its filters fit
  on one line.
- On Android, the Yes answer to "Are you 13 or older?" is a green button.

### Fixed

- Online: a move, resignation, draw offer or rematch made while your connection is down is
  kept even if 8th Rank closes before the connection comes back.
- Online: a move that may not have reached your friend is sent again at once, instead of
  after a wait of up to half a minute with your clock running.
- Online: a loss on time becomes final only after your friend's earlier moves have arrived,
  so a resignation or a draw agreed just before the flag is never shown the other way round.
- Online: reloading the window no longer loses the end of a game. A code still waiting for
  your friend is cancelled on a reload, so a friend can never start a game you cannot see.
- Online: a game that keeps failing is never removed while you are returning to it or
  renaming it.

## [0.9.3] — 2026-12-19

### Changed

- Android opens the Play tab on a fresh practice board. Use Home to leave a local
  game, then choose Continue under Computer or Friend to pick it up again.
  Filter saved games by Computer, Local Friend or Online.
- On Android, choose Analyse after a game to explore the moves at your own
  pace. The full-game scan no longer starts on the phone.
- Android checks GitHub for updates. The Update button opens Google Play
  for apps installed from the store and GitHub Releases for direct APK installs.
  A newer Android build can now join Online games and Sessions even when
  GitHub still lists an earlier version.
- Android excludes Online reconnect keys from cloud backups and device transfers.
- Android now stores one copy of the built-in puzzles for both processor types.
  If Android clears the puzzle index, 8th Rank rebuilds it from the bundled puzzles.

### Fixed

- Android recognises a quick first swipe even if the screen has yet to refresh.
  A drag now lands on the square where you lift your finger. Stockfish
  also starts on older Android WebViews that lack a newer JavaScript feature.
- Going back through a finished game keeps the original result. If saving fails
  during a rematch, you can retry the previous save before closing 8th Rank.
- Interrupted analysis no longer locks in a shallow move grade. Completed
  searches still qualify for grading from depth 7.
- The Sessions mode selector fits narrower desktop windows with wider fonts.
- If an offline voice stalls during Blindfold on Android, 8th Rank stops waiting
  and tries another available voice on the next move.

## [0.9.2] — 2026-12-18

### Required

- Finish live games and classes before updating. Use 0.9.2 on every device
  for Online and Sessions. The puzzle scoreboard now shares points separately
  from the teacher's private notes.

### Added

- **8th Rank for Android.** Play against Stockfish 19 or a friend, review games
  and positions, practise puzzles and use the seven Learn sections. The
  engine runs on your device. The APK supports Android 10 and newer on
  64-bit ARM and x86 devices.
- **Online play on Android.** Switch between boards, see which boards need a
  move, chat with a friend or start a voice call. Join a teacher's session
  by code, follow the boards, play an assigned colour and solve timed puzzles.
  Teachers start sessions on desktop.
- Android offers to send an error report to GitHub with one tap. You can
  review the details or decline. A successful report shows the issue number.

### Changed

- **Puzzle scoreboard.** One table shows each puzzle and the session total.
  Students see only published points. Teachers can open details for attempts,
  mistakes, hints and time. Share a solution independently of publishing scores.
- Show up to three engine lines. Move feedback is available from depth 7.
  Blindfold shows each move for 2.5 seconds. Learn exercises use board moves.

### Fixed

- A student who leaves before the teacher ends a puzzle or publishes scores
  keeps their points. Late joiners see earlier published scores and totals.
- Opening the app with an expired saved room no longer prompts for an error
  report. The daily Online limit now shows when to try again and offers **Close**.

## [0.9.0] — 2026-12-17

### Required

- **Finish any live online games before updating.** Online games and Sessions now
  use the same 512-byte encrypted message format. Everyone needs to update
  before starting an online game or joining a session.

### Added

- **Sessions.** Start a session and copy its code for up to ten students. In Free mode
  you can move either colour without turn or legality checks, drag pieces onto the
  board or select one to place once. Right-drag to draw an arrow or right-click
  to circle a square. Students see the current position and up to 12 teacher
  arrows and circles when they join and follow changes live. Only the teacher
  can edit the Free board or draw on either board. Students can switch tabs to look back at either
  board and click the tab with the green dot to follow the teacher again.
  Everyone sees the participant list. Names stay fixed until you leave.
  Teachers see time remaining during the last hour of a 12-hour session.
- **Puzzles in Sessions.** Choose a copy from Made by you or create a puzzle
  on the spot. Saving is optional. Set a goal, a 1, 3, 5 or 10 minute timer and a motif
  to show during review. Students solve privately, with automatic replies
  and immediate feedback. Allow two-step board hints for one student or the
  class, and follow attempts, mistakes and hints as they happen. Use **End round**
  below the board or let time run out. Use ← and → to step through the
  revealed solution, or Home and End to jump. Teachers can draw up to 12
  arrows and circles while reviewing a solution. Each step clears the marks.
  **Undo** reverses setup edits in both Sessions and Made by you.
- **Puzzle scoreboard.** Each solve earns 10 points. Each hint used costs one
  point, even on unfinished puzzles. The teacher can publish any completed
  round, including while the next puzzle is running. Students see scores and
  totals for published rounds only. Highest totals come first and ties share
  a rank. **Puzzle details** shows attempts, mistakes, hints, solve time and
  points. Late arrivals see **Joined later** and zero points for puzzles
  they missed. **All puzzles** compares rounds side by side. Teachers can
  review and reveal any past solution separately from publishing scores.
  Students can replay revealed solutions until they leave the session.
- **Session chat.** Message the group or chat privately between teacher and
  student. The teacher can mute student posts in the group and still send
  announcements and answer private questions. Unread chats have a dot.
  Messages, results and revealed solutions clear when you leave.
- **Student alerts.** A short message and a soft chime announce a new puzzle,
  a change to hints or playing colours, a solve, the end of a round, the
  solution and published results. Sound follows your mute and volume settings.
- **Proper mode in Sessions.** Play both sides in turn, choose a promotion,
  and step through moves. Playing a different move after stepping back replaces
  the rest of the line for everyone. Students follow the selected
  position, checks and results live. Free and Proper mode each keep their own
  board, history, orientation and drawings until the session ends.
  Students see the moves leading up to the displayed position, even when
  joining late. The current move is highlighted. Show code and End session
  sit at the bottom right, where students see Leave session.
- **Student moves in Proper mode.** Click the white or black pawn beside a
  student's name to let them play that colour. Give both to one student or
  split them between two. The teacher stays first in the list and can always
  play either side. Students see their own row in yellow below the teacher,
  a brief notice when their access changes and their current colours below
  the board. Students can keep playing in Proper mode while the
  teacher demonstrates on the Free board. Leaving releases that student's
  colours. Resetting the board returns both to the teacher.
- **Teaching tools in Proper mode.** The teacher sees the evaluation bar and a
  badge on the last move once the engine has judged it. The teacher can share
  either one with students. Both sharing options start off. The bar holds
  the last completed evaluation while the engine calculates. **Top 3 moves**
  shows up to three suggestions with scores below the teacher's board.
  The toolbar underneath includes **Reset board**.

### Fixed

- The piece buttons above and below the board in Sessions and the puzzle editor are
  square and centred, with space between each row and the board.

## [0.8.4] — 2026-12-15

### Added

- **Your name.** Settings has a new field, **Your name**: what your friends see when you play
  online, up to 20 characters. 8th Rank asks for it once at the first start, and once after this
  update; **Skip** keeps none, and your friends see "Friend" as before.
- **Your friend's name in online games.** When your friend's 8th Rank (0.8.4 or later) sends their
  name, it replaces "Friend" everywhere in the game: by the board and the clock, "Asha's move",
  on the small boards and in Parallel view, in chat and calls, at the end of the game, and in
  Games, where a search finds it. A name changed during a game reaches your friend at once. It
  travels inside the game's sealed messages, like the moves: the server never sees it. With a
  friend on an older version, or one who skipped, it stays "Friend".

## [0.8.3] — 2026-12-15

### Changed

- **When online play is full for the day,** the message says when it opens again in your own
  time (no longer in UTC), and that 8th Rank is free and open source while online games have
  network costs, so a donation helps raise the limit for everyone. A **Support 8th Rank** button
  is under it, as when the month's voice hours are used up.

### Fixed

- **The Online badge in the left menu shows "10"** when ten games wait for your move; it showed
  "1…", too narrow for two digits.

## [0.8.2] — 2026-12-14

### Changed

- **Parallel view fits the window.** The boards grow to fill the space, as big as they can be
  while all your games stay in view: two games share the window side by side, three stand in a row.
  With many games the boards keep 0.8.1's size, as many in a row as fit, the others a scroll
  away. They follow the window as it is resized, and stay square.

## [0.8.1] — 2026-12-14

### Added

- **Parallel view: play multiple online games side by side.** With two games or more, a switch
  above the boards picks **Main board** or **Parallel view**, and the choice is kept. Parallel view
  shows each of your games as a board of its own, always the same size, as many in a row as the
  window fits (three in the usual window, five on a wide screen), the others a scroll away. Each is
  the whole game: move on any of them, with its clocks, whose move it is, a draw offer to answer, and the
  result with Rematch. Its ⋯ menu offers or accepts a draw, aborts or resigns (asked first),
  flips the board, opens it as the main board, or leaves. Its moves, chat and call open in small
  pop-ups: a red dot on Chat says your friend wrote, and Talk says **Call** while your friend
  calls, then **In call** or **On hold**. The arrow keys step through no game there.

### Changed

- **A board waiting for your move glows until you look at it**, more strongly than before (on
  the right, on its card in a smaller window, and in Parallel view), and stays lit, without
  moving, when your system asks for reduced motion. **Next: your move** is gone: the glow shows
  where to go.

### Fixed

- **The arrow keys step through an online game's moves**: Left, Right, Home and End, as in every
  other game.

## [0.8.0] — 2026-12-14

### Required

- **This update is needed to keep playing online.** Online play needs both of you on the same
  version, and 0.8.0 changes how online games are played and saved: several boards at once, and
  each game saved under an id both computers share.

### Added

- **Play several online games at once: up to ten boards.** A new **Online** item in the left
  menu shows them, with a badge counting the boards that wait for your move. You play on one
  main board; every other board shows on the right as a small live board (its name, whose move
  it is in words, both clocks, the last move, and small marks for a draw offer, a call or unread
  chat), with a green ring when it is your move (it glows softly for a moment as your friend's move comes,
  unless your system asks for reduced motion). A friend calling on a board you are not looking at
  shows as a red phone flashing in that board's corner. A click on one makes it the main board; **Next:
  your move** goes to the next board waiting for you. Nothing ever moves or switches by itself,
  and a move always goes to the board you made it on. A soft chime says your friend moved on a
  board you are not looking at. **+ Add board** makes or joins another game, with a name only you
  see (rename it with the pencil; the default is the code's first four letters, which Join shows
  in its name box from the first game on, to keep or change). While you play, a
  new code waits in a small list at the top right (**Copy** or **Done** closes the window), where
  you can copy it again or cancel it; a short note says when your friend joins, and the game shows
  as a small board. A finished board stays with its
  result until you leave it. In smaller windows the boards show as a row of cards, then as a
  **Boards** drop-down. With one board the screen looks as before.

- **Voice on several boards, one call at a time.** Each board can have its own call, and one is
  on at a time: while one call has your voice, Invite to talk and Accept on the other boards are
  greyed out, saying which board has it. **Voice off** pauses a call, silent both ways at once,
  without hanging up; your friend sees "On hold" and only you can turn it back on with **Voice
  on** (no new Accept). A small board shows when its call is paused. A ring plays once when a
  friend asks to talk (as your sounds are set).
- **When the month's voice hours are used up**, the note says why (8th Rank is free and open
  source, and calls have network costs) and offers **Support 8th Rank**: donations help raise the
  limit for everyone.
- **Search your games.** Games has a search box: by a board's name, a game's id, an online game's
  id or a player's name. Each game shows its board's name (renaming a board renames its games) and
  its ids, short; the whole id shows when you point at it, and a click copies it. Your friend has
  the same online game id for the same game.

### Changed

- **Voice off replaces Mute** in calls: it pauses the whole call, both ways, so no sound from one
  friend can reach another through your speakers.
- **The microphone and speaker for calls are chosen in Settings, Voice**, for every call; a change
  applies at once, during a call too. The call row has no button for them any more.
- **Online play is ready for several games at once.** Each online game now runs on its own,
  with its own connection, file and timers, so a slow or broken connection, a slow disk or a
  problem in one game never holds up another.
- **Your online game comes back by itself.** When 8th Rank starts, a game you were playing
  reconnects at once, so your friend sees you back without you pressing anything; **Return to
  your online game** shows it.
- **A bug in one online game no longer closes 8th Rank.** The game starts again from its last
  save (your friend sees a short reconnect); if that keeps happening it stops, stays saved to
  return to later, and the app offers to send us a report.
- **Each online game is saved once, under its own id.** Both computers give a game the same
  id and save it under that id, so a game always has exactly one row in Games, after a restart
  or a rematch too. A game left half played in 0.7.0 stays in Games as it was.
- **"Too many attempts from your network"** now makes that game wait a minute before it tries
  again (it used to try again sooner, which kept the network over the server's limit), and a
  code waiting for your friend is no longer given up because of it.

### Fixed

- **An online game you left just before 8th Rank closed, or while its connection was away,** no
  longer comes back as a game when 8th Rank starts again; it finishes leaving. (A Leave made
  while the connection was away was kept only in memory until the connection was back.)
- **The Talk row shows "Friend" in full** (it was cut to "Frie" when the microphone and speaker
  button took the room).
- **Your unfinished game against the computer comes back when 8th Rank starts**, even if you
  played a friend (here or online) after it; until now a newer unfinished game of another kind
  hid it.
- **A finished online game no longer stays "In progress" in Games** when a rematch started while
  its last save was still being written: each save now keeps the game it belongs to.
- **Choosing another microphone or speaker answers in a few seconds** however many online games
  are busy (it used to wait for each in turn).
- **Puzzle editor: the Stop button** next to a picked piece shows its whole name (it read "Sto").

## [0.7.0] — 2026-12-13

### Critical

- **Online games check the whole board after every move.** Each move now carries a short
  fingerprint of the board it makes, and each app compares it with its own board; the apps also
  compare their whole positions now and then while you play. If the two boards ever differ, the
  game stops on both sides at once ("Your boards don't match: the game stops."), is kept in Games
  unfinished with no winner, and the app offers to send us a report, so a bug can never quietly
  give the two of you different games. This is a new version of the online protocol: **both of
  you need 8th Rank 0.7.0 to play online**; 0.6.0 cannot play online any more and is told to
  update.

### Added

- **Create your own puzzle** (Puzzles → Made by you). Press **New puzzle** and set up the
  position: drag pieces from above and under the board onto it, move them, drag one off the board
  to take it away, or pick a piece and click squares. Start from an empty board, the Analysis
  board's position or a FEN you paste; choose the side to play; castling and en passant are
  offered only where the rules allow them. Until the position is one a game can reach, the app
  says what is wrong in plain words ("Pawns never stand on the first or the last rank: move the
  pawn on c8.") and waits. Then play the solution on the board, your moves and the replies, with
  the eval bar, Stockfish's lines and the move marks to help (each can be switched off); take
  back a move or start again. Give it a name and, if you like, a note, and save it. **Your
  puzzles** lists them newest first, each with the side to play, its number of moves and the
  date. Click one to solve it (each move right or wrong, the replies played for you, a hint, the
  solution on request), then **← Your puzzles** to go back; each puzzle's **⋯** menu changes it
  or deletes it (after asking). Each puzzle is kept in the database (a new table; a backup is
  taken before it is added) in the form live lessons will load, and is checked by the rules every
  time it is saved and opened.
- **World Championships: the 2026 match**, Sindarov – Gukesh (Geneva, 24 November to
  10 December 2026), all 13 games. Javokhir Sindarov won 7½–5½ and became the new World
  Champion; game 14 was not needed. The games come from the official lichess broadcast (moves
  and basic headers only), and every one replays legally. Learn → Championships now has
  1,175 World Championship games, from 1886 to 2026.
- **Championships: World Rapid and World Blitz.** Learn → World Championships is now
  **Championships**, with three parts: the World Championship matches (as before), **World
  Rapid** and **World Blitz**, open and women's, 2024 and 2025: 9,414 games from the official
  lichess broadcasts, board by board, every Swiss result the official one (games whose broadcast
  disagrees with the official results are left out: 10). Pick a year and a section to see its
  champion, as FIDE reported them, and its rounds; a round lists its boards; type a player's name
  to see every game they played in that edition. A game opens move by move, as the matches do,
  and goes to Analysis in one click. Each section's games load only when it is opened, so the
  app starts as fast as before. The games are CC BY-SA 4.0, from lichess.org. 2023 and earlier
  editions come later: their broadcasts need more cleaning than is safe to do by script.
- **Credits**, a page opened from the status bar (bottom right): every piece 8th Rank ships that
  others made, what it is used for, where it comes from and its licence (the engine, the board and
  pieces, the rules library, the puzzles, the openings, the championship games, the voice models,
  what voice calls are made with and the service that carries them, the app's libraries and
  sounds), and the full list of open-source libraries with their versions and licences.
- **Request a feature**, at the bottom of the menu under Report an issue: tell us about an idea
  without a GitHub account. Write your idea (up to 100 characters) and what it would help you do
  (up to 2,000), and press Send. It becomes a public issue on GitHub labelled `user report` and
  `enhancement`, with only the app's version, your system and its processor type (shown in the
  dialog), your words as plain text, as with Report an issue. If it cannot be sent it says why,
  keeps what you wrote, and offers **Try again** and **Open on GitHub**; **Open it on GitHub
  instead** opens GitHub's feature-request form with your words filled in. It shares Report an
  issue's limits (3 a day from one computer, 50 from everyone, both kinds together). Report an
  issue and Request a feature each keep their own words until sent. The report service takes the
  new kind and still takes reports from 0.6.0 unchanged.
- **Talk to your friend during an online game (voice calls, first version).** Press **Invite to
  talk**: your friend sees "Your friend wants to talk." with **Accept** and **Decline**, and
  nothing starts until they accept. In a call you see who is speaking, and either of you can
  **Mute** or **Hang up** at any time; the call goes on through a rematch and ends when someone
  leaves. Your voice is encrypted end to end with a key made fresh for each call from your game's
  secret: the Cloudflare service that carries the sound cannot hear it, and neither can our relay.
  When voice cannot be used the app says why in plain words ("Voice is not available this month.",
  "Voice is not available right now.", "Your friend's app is too old for calls.", "Voice could not
  connect: this network may block calls (some office, college or hotel Wi-Fi do). The game goes
  on."; your friend then sees "Your friend's network blocked the call. The game goes on."). Calls
  need the newest app on both sides; networks that block UDP cannot carry voice yet. **Talk** has
  its own section right below the chat, and Mute and Hang up keep their place when you mute.
- **Voice reconnects by itself.** A Wi-Fi blip, a switch to a phone hotspot or a laptop that
  slept does not end the call: it shows "Reconnecting voice…" and makes a new voice connection
  (after 2 s, then 4, 8 and 16 s), with no need to accept again. After a minute without it:
  "Voice was lost. Call again?" Losing the connection to the game's server for a moment does not
  end a call either. When your friend's voice stops arriving for 10 seconds the call says so, and
  your friend's app connects again by itself.
- **Echo cancelling in calls.** With laptop speakers your friend's voice does not come back to
  them from your microphone: WebRTC's echo canceller (AEC3) runs on your microphone, always on,
  with moderate noise suppression; no headphones needed. It is a pure-Rust port (sonora) that
  runs inside the app, on your computer.
- **Choose your microphone and speaker for calls.** A small settings button next to Invite to talk
  (and Mute, in a call) opens two lists, the system's default first. The choice is kept for the
  next call and, during a call, switches at once without dropping it. A saved device that is not
  connected, or one unplugged during a call, gives way to the default with a short note. On Linux
  the devices have the names your desktop shows (through PulseAudio or PipeWire).
- **Chat asks first, as Talk does.** Press **Invite to chat**: your friend sees "Your friend wants
  to chat." with **Accept** and **Decline**, and nothing either of you writes is shown until they
  accept. Either of you can **End chat** for both at any time, and invite again later. Chat and a
  call can be open at the same time; ending one never ends the other.
- **Updates can now be marked required.** A release that closes a hole no one may keep (a way to
  cheat in online games, say) can be marked required (a `### Required` heading in its notes).
  8th Rank then cannot be used until it is updated: a window over the whole app says "Update
  required", shows what is new, and offers **Update now** (checked against 8th Rank's signature,
  your data backed up first) or **Quit**; a .deb or .rpm install offers the download page instead.
  It never interrupts a game: it waits until your game is over. And it never locks you out by
  mistake: it appears only once the update has been downloaded and its signature checked (for a
  .deb or .rpm, once its signature and the package on the server are checked). Offline, or if
  anything fails, 8th Rank keeps working, asks you to update with Later, and tries again at the
  next start. Copies from this version on follow it; older ones show the important-update dialog.

### Changed

- **Puzzles: go through the moves once a puzzle is over, and a hint in two steps.** In Lichess
  puzzles, My puzzles, Made by you and Learn → Tactics and mates, a finished puzzle now lists
  its moves under the feedback, with the step buttons (first, back, forward, last), the arrow
  keys (← → Home End) and a click on a move, as in the Learn replays; the board shows that
  position. **Show solution** no longer jumps to the end: the board stays where the solution
  starts, and you step through it one move at a time (it still counts as not solved). After
  solving, step back through what was played. While a puzzle is being played nothing changes,
  so the list never gives the answer away. **Hint** now works as against the computer: the
  first press marks the piece to move, **Show where** draws its move as an arrow, with the hint
  in words under the feedback, and it starts again on every move you have to find. A puzzle
  solved with a hint still counts as solved, but not at the first try.
- **End chat replaces Mute** in online chat: instead of hiding your friend's messages without
  telling them, you end the chat for both of you.

### Fixed

- **Online games: a result is final only once both apps agree on the times.** After a short drop
  in a time scramble, a move sent twice could carry two different times on the two apps for a
  moment, and a resignation or an accepted draw counted at once on one of them: one app could
  save "Your friend resigned" while the other saved "lost on time", or "draw agreed" against
  "won on time". Every end of a game (a resignation, an agreed draw, checkmate, a flag) now waits
  until the friend's app has confirmed every time, usually a fraction of a second: the game
  shows "The game is over. Waiting for your friend's app to confirm the result." meanwhile, and
  nothing is saved as finished before. If your friend's app is gone before it confirms, the
  game is kept unfinished instead of with a guessed result.
- **Online games: a draw accepted while you were offline is never lost to a flag.** If you
  offered a draw, lost your connection, and your friend accepted while you were away, the move
  you had made meanwhile went out when you came back, and your app could decide your friend had
  run out of time before their acceptance reached it: you saw a win on time, your friend a draw.
  Your app now waits for everything your friend sent while you were away before it decides a
  flag.
- **Online games stop reconnecting to a server that keeps failing.** After an error on the online
  play server the app tried again for ever; a fault that repeated could keep one game reconnecting
  for hours. The third server error within 10 minutes now ends the game with "The online play
  server had a problem. You can return to this game later.", and the game stays saved.
- **Online games: both pressing Rematch at the same moment starts the rematch.** The two offers
  crossed, both screens showed the rematch as agreed, and the next game never started (since
  0.6.0). Your app now answers the crossing offer for you, and the rematch begins.
- **Theoretical draws: the pieces move on a dead position too.** On the questions of "Not enough
  to mate" with a king and a bishop or a knight against a king, the board did not move at all,
  with no word why: the position is a draw by the rules already (FIDE Laws 5.2.2), and the app
  treated it as a finished game. The pieces now move for both sides, so you can chase the king
  and see for yourself that no mate comes. Once you try a move, a line says why: "Dead position:
  whatever either side plays, nobody can ever checkmate." No move gets a mark there, as none is
  better than another. On the stalemate question, where Black has no legal move at all, the box
  now says so instead of being missing.

## [0.6.0] — 2026-12-12

### Added

- **Play a friend online** (Play → Play a friend online), marked **Beta**. One of you
  makes a game: the time (the same choices as Play a friend here, always with a clock) and your
  colour (White, Black or random). The app shows a code such as `03RJ-0XDW-T5HA` with a Copy
  button: "Send this code to your friend. It works once, for 30 minutes." Your friend types it
  in: a typing mistake is caught before anything is sent, then they see "5+3, you play Black" and
  press Join. Moves are encrypted on your computer and opened only on your friend's; a small relay
  on Cloudflare passes them along and keeps the time, and stores nothing about you
  (docs/online-play.md).
  - **The game:** the board, both clocks (yours never shows more time than the relay will
    grant), the move list and a line about the connection: "Connected · 120 ms", "Slow
    connection", "Reconnecting…", "Your friend is away (0:23)" or "Your friend's connection seems
    lost". Under your last move it says whether it is being sent, was sent, or your friend's app
    has it.
  - Resign, offer a draw (it stands until your friend answers or moves), abort while one of you
    has not moved yet, and after the game **Rematch** (colours swap) or **Leave**. If your friend
    is away, the game waits for them: their clock keeps running and a flag falls as in any game.
    A flag decided while the relay could not yet confirm says "Waiting for their app to confirm".
  - **Leave** in the middle of a game only closes the view; the game goes on, your clock keeps
    running, and **Return to your online game** brings it back (also after a restart). Closing
    the window during a game asks first ("Leave the game? Your clock keeps running."); the game
    stays saved and your friend sees you away.
  - When the online play server cannot be reached, it says so, with **Retry**.
  - Every game is saved in Games as You against Friend, marked **Online**, and can be analysed
    there. No database change.
  - Online play needs the newest version: before a game, the app checks GitHub, and asks you to
    update (or says it cannot check: "Online play needs to check for the newest version first",
    with Retry). An update waits until your online game is over.
  - **Copy diagnostics** (in the game's menu, and wherever something went wrong) copies what the
    app knows about the connection, never your moves or the code.
  - **Chat** under the move list: "You" and "Friend", plain text only (markup and links stay
    words), up to 100 characters or 200 bytes (whichever comes first; a small counter shows what
    is left), Enter or Send, at most one message a second. Encrypted and delivered like moves
    (each message once, in order, sent again until your friend's app has it), and never part of
    the game: it moves no clock and decides nothing. It folds away with a count of new messages;
    **Mute** hides your friend's messages (they are not told). Chat is **not saved**: not in
    Games, not in the PGN, not in diagnostics or error reports, and the session file keeps only
    its place in the log, never its words. The conversation goes on in a rematch and is gone
    when you leave.
- **Try moves on a question** (Learn → Theoretical draws). While a question such as "Can White
  win?" is open, the board is free: move pieces for both sides to test your idea. Stockfish marks
  each move as in games (★ best, ! excellent, ✓ good, ?! inaccuracy, ? mistake, ?? blunder), on
  the board and in the list of moves, but shows no score, which would give the answer away.
  **Back to the position** puts the board back. Answering puts it back too, so the explanation
  sits next to the position it is about; the board stays free to play through it.
- **Report an issue**, at the bottom of the menu under Settings: tell us about a problem without
  a GitHub account. Write a title (up to 100 characters) and what happened (up to 2,000; a small
  counter shows near the limit), and press Send. It becomes a public issue on GitHub, labelled
  `user report`, holding your words and only the app's version, your system and its processor
  type (the dialog shows exactly that line). Your words are shown there as plain text: no
  pictures, links, mentions or formatting come through. If it cannot be sent (offline, too many
  reports today, the service not working), it says so in plain words, keeps what you wrote, and
  offers **Try again** and **Open on GitHub**. To add screenshots, **Open it on GitHub instead**
  opens GitHub's bug-report form with your words filled in (needs a GitHub account; a very long
  text is cut to fit). At most 3 reports a day from one computer and 50 from everyone; your
  address is never stored (the relay keeps a one-way code made from it for two days to count).

### Changed

- The clock bars report a clock that reached zero once per run, however often the page around
  them is drawn again.

### Fixed

- **The window opens wholly on small screens.** It used to open at 1280×820, centred, on any
  screen: on a Mac narrower than 1280 points (GitHub's 1024×768 Macs, a MacBook on "Larger
  Text") it hung off the left edge with the sidebar cut off, and on a 1366×768 laptop its bottom
  went under the taskbar. It now fits the screen it opens on, without the menu bar, Dock or
  taskbar: the usual size where it fits with a small margin, otherwise smaller but not below
  900×600, centred. Only a screen smaller than that gets the whole free area. The window is sized
  before it appears, so it never jumps.

## [0.5.0] — 2026-12-11

### Added

- **A clear update dialog at start.** When the start-up check finds a newer version, a dialog
  says "8th Rank x.y.z is available", shows what is new (the same notes as Settings → Updates)
  and offers **Update now** (the usual install: download, signature check, backup, install, then
  "Restart now" in Settings → Updates) or **Later** (the small notice in the status bar stays).
  It comes at most once per start, and never when the check is switched off or the computer is
  offline. It never interrupts a game against the computer: it waits until the game is over (and
  its review closed), or until another page is opened. After Later, that version is not offered
  in a dialog again.
- **Critical updates.** A release whose CHANGELOG section has a `### Critical` heading is marked
  critical in `latest.json`: its dialog says "Important update: it fixes a serious problem. Please
  update." and comes at every start until it is installed (Later still closes it; the app keeps
  working, offline too). The flag changes only the wording and how often the dialog comes, never
  what is installed or how it is checked. The published update check compares it with the
  CHANGELOG.
- **Play a friend here** (Play → Play a friend here): two people take turns on this computer,
  with a chess clock. Choose the time for each player (3+2, 5+0, 5+3, 10+0, 10+5, 15+10, 30+0, one
  of your own from 1 to 180 minutes plus 0 to 60 seconds a move, or no clock) and whether the
  board turns for each player; the choices are remembered. The two clocks sit above and under the
  board, each next to its own side; the clock of the side to move is filled in, turns red under
  ten seconds and shows tenths there. The clocks start after White's first move, and every move
  adds the increment to the clock of the player who made it. When a clock runs out the game is
  lost on time, or drawn when the other side cannot checkmate by any series of legal moves (FIDE
  6.9; for example a lone king, as lichess judges it). Either
  player can resign ("Who resigns?"), the player to move can offer a draw, which the other
  accepts or declines on the same screen (an offer stands until answered or until they move), and
  there are no take-backs. No engine helps: no eval bar, hints, move feedback, safety view or
  blindfold; Analyse opens the game afterwards. The game is saved in Games with its time control
  and the clock after every move (the PGN's TimeControl tag and `[%clk]` comments, as lichess
  writes them; no database change) and can be continued, its clocks going on from where they
  were. Move and game-over sounds as in other games.

## [0.4.1] — 2026-12-11

### Added

- **Tactics and mates** (Learn → Tactics and mates), in two parts:
  - **The puzzle path**: seven steps for beginners, in a suggested order: Mate in 1, Hanging
    pieces, Forks, Pins, Skewers, Discovered attacks and Mate in 2. Each step explains its idea
    in a few plain sentences and shows it in an example position (its move as a green arrow,
    played by stepping forward), then gives 10 puzzles of that kind from the lichess puzzles the
    app ships, easiest first (rated up to 999; the tactics leave out puzzles that end in mate).
  - **Checkmate patterns**: ten mates that come up again and again: back-rank, smothered,
    Anastasia's, Arabian, hook, Opera (the end of Morphy's 1858 game), Boden's, double bishop,
    dovetail and swallow's tail. Each shows its final position, says how to spot it coming,
    then gives 10 puzzles of that pattern (rated up to 1399).
  - **The rule**: a step or pattern is done when you solve 8 of its 10 puzzles at the first try
    (no wrong move, no hint, no solution shown). Boxes above the puzzle show how the round is
    going; after the tenth, your score, and either the next step or 10 new puzzles (the next
    easiest; none comes back until every round of that kind has been played). Everything
    opens in any order; the suggested next one is marked and done ones are ticked. Progress is
    kept between starts, even halfway through a round (a setting: no database change). A puzzle
    solved here counts as solved in Puzzles → Lichess puzzles too.
- **Board vision → Checks and captures**, the habit coaches teach before every move: look at
  all your checks, then all your captures. A position from a real game (500 lichess puzzle
  starts, half with White to move and half with Black) is shown with the side you see the board
  from to move. You play every move that gives check, then Done (or Enter), then every capture,
  then Done; each move goes back once it is counted, and a move that is neither is a wrong try
  with the reason ("Nf3 is not a check.", "Moving your knight from e4 to f6 would leave your
  king in check, so it is not a legal move."). Then both lists: what you found, and what you
  missed, named ("You missed Bxf7+") and drawn on the board. A move that checks and captures is
  in both lists; en passant is a capture, castling never is, and a pawn reaching the last rank
  is one move whatever it becomes. Sessions of 5 or 10 positions are saved with your progress
  like the other drills.
- **Remember a position** (Learn → Board vision): a position is shown for 5, 10, 20 or 30
  seconds with a countdown, then hidden; you put the pieces back (pick a piece, then click its
  squares; click a placed piece to take it off; K Q R B N P pick White's pieces with Shift,
  Black's without), then Check. Every square is marked: a tick when the piece is right, a cross
  when another piece (or one on an empty square) was put there, a dashed square when a piece is
  missing, with the score ("9 of 12 placed right") and the real position; you can switch the
  board to the pieces you placed. Positions have 5, 8 or 12 pieces (always legal: one king each,
  no pawn on the first or last rank, no king in check) or come from the World Championship games,
  between moves 10 and 40, and then say which game. Five positions a session, seen from White,
  Black or either.
- **Moves in your head** (Learn → Board vision): a few moves of a real opening from the starting
  position, in notation and in words ("2. Nf3, knight to f3"), with the board covered; then one
  question with three choices (keys 1–3): which piece is on a square now, is a piece attacked
  (yes, no, or it is not there any more), or which of three squares a piece can go to. After the
  answer the board shows the position with the last move, and a wrong answer gets one sentence
  saying why. It starts at 2 moves (each side's move counts as one), goes up one after two right
  answers in a row and down one after a miss, up to 10, and the next session starts where the last
  one ended. Ten questions a session.
- **Theoretical draws** (Learn → Theoretical draws): ten lessons on the endings the side behind can hold —
  not enough material to mate (two knights included), king and pawn against king (the king in
  front of the pawn, the opposition), the rook pawn, the wrong bishop, rook against bishop (the
  right corner) and against knight, queen against a bishop or rook pawn on the seventh, the
  Philidor position, opposite-coloured bishops, and stalemate and perpetual-check tricks. Each
  explains the idea on a position, asks "Can White win this?", has you find the move that holds,
  and ends with **hold the draw** against the computer. Every move is judged by Stockfish's
  evaluation, as the eval bar shows it: "Stockfish: still a draw (+0.2)" while the side trying to
  win is at most 1.5 pawns ahead with no forced mate, else "Stockfish: this loses (+6.3)" or "(mate
  in 6)", with its best reply and the move it preferred ("After Ke7, Stockfish's best reply is
  Ke5, taking the opposition. Stockfish preferred Kd6."); a losing move can be taken back. A draw
  by the rules (stalemate, insufficient material, repetition, the 50-move rule) or ten moves
  without a losing one count as held. Progress is kept like the Basics'.

### Changed

- **Learn's sections are in the menu.** Basics, Tactics and mates, Board vision, Openings,
  Endgames, Theoretical draws and World Championships are listed under Learn in the left menu while Learn is open, each a page of its
  own, instead of tabs on the panel. Learn takes you back to the section you used last, and
  each section keeps its place. The menu scrolls when a small window or large text does not
  fit it.
- The safety view's button says **Turn the safety view off** while it is on (it said "Safety
  view off", which read like the state).

### Fixed

- **Sound problems are no longer silent.** At start, with sound on, the app checks quietly that
  it can decode its sounds; if it cannot (as with 0.3.2's AppImage), or a sound fails later, the
  error-report window appears once, so the problem can be reported instead of going unnoticed.
- **Links from the Linux AppImage open your browser reliably.** The AppImage handed the
  browser its own library paths, which can keep a browser from starting; links now open with
  your system's own settings, and if the browser still cannot be opened, the app says so and
  shows the address.

## [0.4.0] — 2026-12-11

### Added (Learn)

- **Learn the basics** (Learn → Basics, the first tab): the rules of chess in 16 short lessons,
  from the board and each piece on its own to capturing, check, getting out of check, mate in
  one, castling, en passant, promotion, stalemate and draws. Every step is done on the board
  (collect the stars, capture, give check or mate, castle, take en passant, promote, tap the
  squares a knight reaches, answer a question), and you are told at once whether it is right
  and why: a wrong or illegal move goes back with one sentence giving the rule and its article
  of the FIDE Laws, and the piece that causes it is marked on the board. After two misses a
  hint is offered. Every lesson is open in any order; the suggested next one is marked and
  finished ones are ticked, and your progress is kept between starts. Moves can also be typed
  (Rc7, O-O, e8=N), and answers chosen by their number keys.

### Added

- **Your mistakes become your puzzles.** When a game against the computer ends, **Review this
  game** (on the game-over card) shows the 2–3 moments that cost you most: your move, how good it
  was, and a sentence that says why ("Bc4 was better: your winning chances went from 47% to 5%").
  The engine looks at every position of the game, then looks closer at each moment before keeping
  it: forced moves, positions already lost or still won either way, and the first moves of the
  opening (unless a piece was given away) are left out, and a missed checkmate is always kept.
  **Make puzzles from these?** saves the ones you tick: _find the win_ (one winning move, up to
  three of yours, the replies played for you) or _find a safe move_ (any move about as good as the
  best counts; the move you played never does).
- **Puzzles → My puzzles**, with how many are due today (also next to Puzzles in the menu). Each
  puzzle says which game it came from (date, opponent and level, move), and after it: why it
  mattered, when it comes back, and **See the game** (on the analysis board, at that move). Solved
  at the first try it comes back after 1, 3, 7, 16 and 35 days, then it is learned; with a hint,
  tomorrow; missed, tomorrow and from the start. Puzzles stay when their game is deleted, and the
  same mistake is kept once (made again, it comes back the same day).
- **Offer a review after every game** (on by default; in the review itself and in Settings →
  Games): the review opens by itself when a game against the computer ends.
- The database gains two tables for your puzzles (schema 4); a verified backup is taken before the
  upgrade, as before every migration.
- **A game-over sound** when a game ends without checkmate: at once when you resign, and after
  the last move's sound for a stalemate or a draw. Checkmate keeps its own sound.
- **Safety view** (games against the computer and the analysis board; off until you switch it
  on with the shield button next to the board, and remembered): your pieces that can be taken
  for free get a red ring, and the opponent's threats (a checkmate in one, a capture that wins
  material) are drawn as red arrows. "Free" is decided by the exact exchange on that square with
  only legal captures counted, so a pinned defender does not defend, a king never takes back
  onto a guarded square, and en passant and promotion are counted. Nothing is shown while you
  are in check.
- **The coach says why** a move was an inaccuracy, mistake, blunder or miss, in one plain
  sentence under the move in the move list (games and analysis board; it follows the Move
  feedback switch). For example: "Your queen on a7 can be taken for free. Rxa7 wins it.",
  "After g4, Black can checkmate with Qh4#.", "Nc7+ attacks your king and rook on a8 at once
  (a fork).", "You missed the threat e5: it attacks your knight on d6 and knight on f6 at
  once.", "Your king has no escape square; a check on rank 1 would be mate.", or, when nothing
  more exact holds, "e4 was better: your winning chances went from 53% to 48%." No language
  model: exact chess logic (legal moves, exchanges, forks, pins, skewers, discovered attacks,
  trapped pieces, mates) checks each sentence, and a sentence that says material is lost needs
  the engine's line to agree.

### Changed

- **Settings has tabs:** General (appearance, board, sound, games), Voice (the voice pack and the
  listen key), Updates, Error reports and About (version, licence, support, where your data
  is). The update notice opens Updates, and "Set up voice" opens Voice.
- **Board vision:** after the board turns, the message says "Seen from White" or "Seen from
  Black" instead of "White at the bottom".
- **Piece distance is worked out without looking:** the piece and both squares are named and
  the board stays covered until you answer (with the piece and the square in sight it was only
  counting); then it shows the piece, the square and one shortest route.

### Fixed

- **Sound in the Linux AppImage:** 0.3.2's AppImage carried none of the GStreamer plugins that
  play sounds, so it was silent. It now carries exactly the ones the app uses, and every release
  checks they are inside it.
- **Linux with an NVIDIA graphics card:** the window no longer stays blank or white (WebKitGTK's
  DMABUF renderer is turned off on those machines only).
- **macOS microphone:** the app now declares the microphone, so macOS asks for it and blindfold
  listening hears you.

## [0.3.2] — 2026-12-11

### Fixed

- **Checking for updates no longer fails now and then on some networks.** GitHub's download
  servers have several addresses, and from some networks one of them does not answer: 8th Rank
  waited on it for the whole 20 seconds and then said it could not reach GitHub (about one check
  in four on such a network), and a download could wait minutes before trying another address.
  It now gives each address a few seconds and moves on to the next. Sending an error report does
  the same. (Found by the first real update, 0.3.0 → 0.3.1, which itself worked.)

## [0.3.1] — 2026-12-11

### Added

- **Error reports.** When something goes wrong (an error in a page, a page that cannot be drawn,
  or a crash in 8th Rank's core), you see what happened, that your games and settings are safe,
  and exactly what a report would hold; you choose whether to send it. A report becomes a public
  issue labelled `error report` in 8th Rank's repository, so it can be fixed. It holds only the
  error, the version and the kind of computer: no name, games, files or address, no tracking.
  The same error is offered once per version and counted in one issue. A page that cannot be
  drawn shows a calm message instead, and the menu keeps working.
- **Send error reports automatically** (Settings → Error reports; off unless you turn it on).
- What a report holds and how it travels: `docs/error-reports.md`; the relay that files reports
  (a small Cloudflare Worker that holds the only key) is open source in `workers/error-reports`.

## [0.3.0] — 2026-12-11

0.2.0 was not published on its own: everything made for it ships in 0.3.0, so this section
lists everything new since 0.1.0.

### Added (updates)

- **Updates from inside the app** (Windows, macOS, and Linux with the AppImage). Settings →
  About 8th Rank → **Check for updates**: when a newer version is published, its notes are
  shown, and **Download and install** fetches it with a progress bar, checks it against 8th
  Rank's signature (a file that does not match is refused), makes a verified backup of your
  data, installs it, and **Restart now** opens the new version (Windows closes the app and
  reopens it by itself). Installed from the .deb or .rpm package, you get the release page
  instead (your system's package manager updates those).
- **Check for updates when 8th Rank starts** (on by default, can be switched off): once per
  start, in the background, only when you are online; nothing is said when you are offline or
  up to date, and a small notice in the status bar appears when a new version is out. The
  only thing 8th Rank fetches on its own is GitHub's small file naming the newest version.
- **A backup before every update:** a verified copy of your data in the backups folder
  (`pre-update-<old>-to-<new>-<time>.db`; the last three are kept). If that copy cannot be
  made (a full disk, say), nothing is installed and you are told why; you can try again or
  choose **Install without a backup** (the new version still backs up your data before it
  changes how it is stored). If a new version gives you trouble, the backup and the previous
  version's release page take you back (see the README). Updating from inside the app starts
  with 0.3.0: from 0.1.0, download 0.3.0 once from the Releases page.
- **Support 8th Rank** in Settings → About 8th Rank (Buy Me a Coffee).

### Added (Learn)

- **Board vision** (the first Learn tab): short drills for seeing the board in your head, on the
  way to blindfold play. Answers are clicks on the board or choices (keys 1–3, L/D, Y/N);
  never typing.
  - **Find the square** (click the square named), **Name the square** (one is marked: pick its
    name from three of its colour, always with the square turned round, e4 ↔ d5), **Light or
    dark** (answered from memory; the board shows the square afterwards).
  - **Piece moves:** one piece on an empty board and a move named in words and notation ("Knight
    to c3", "Nc3") to play by clicking or dragging; or **every square it reaches**, then Check
    (found, missed and extra squares are shown).
  - **Diagonals:** are two squares on one diagonal (yes or no, half and half, and many "no"
    squares share a colour), which of three squares shares a diagonal with a square, and naming
    the marked diagonal by its end squares.
  - **Piece distance:** the fewest moves for a knight, bishop, rook, queen or king between two
    squares; then one shortest route is drawn and the reason given in one sentence.
  - Right or wrong is shown at once with an icon and words; a wrong answer shows the right one
    and says what happened ("You clicked d4: one file to the left of e4").
  - Settings for each session: the side the board is seen from (White, Black, or Random: a
    side drawn for each question, never the same more than three times in a row), coordinates
    on the edges, on every square or hidden, and 10 or 20 questions or a 30-second sprint.
  - **The side is always shown,** in its colour (a white or a black pill): "Seen from White" by
    the question, the question itself in that colour, a strip along the board's bottom edge, and
    "White at the bottom" large on the board for a second at the start and whenever the side
    changes (it never holds the question back, and its second is not counted in the answer's
    time).
  - Every square comes up once before any comes up again, never one of the last three, and
    squares you missed or were slow on come a little earlier and once more at the end of a round.
  - **Progress** per drill and side, kept in the app's database: accuracy at the first try,
    median time, a heat map of the board (accuracy or speed) and the last sessions. Each answer
    counts for the side it was asked from, so a Random session adds to both.
- **Learn page** (it was "Soon" in the sidebar), with Board vision (above) and three more tabs:
  - **Openings:** the 3,865 named openings of lichess's opening list (CC0), by family or by
    search (name or ECO code). Step through a line, open it on the analysis board, or
    **practise** it as White or Black: the app plays the other side's book moves, and a move
    that is not the book move goes back ("Show move" draws it).
  - **Endgames:** 14 standard positions (basic mates, key squares, opposition, Réti, queen
    against a pawn, Lucena, Philidor, Vancura, Saavedra) to play out against Stockfish at full
    strength. Each has a goal (checkmate, promote, win, or hold a draw for 20 moves) judged by
    the rules of chess.
  - **World Championships:** 1,162 games of the title matches from 1886 to 2024 (and the
    1948, 2005 and 2007 title tournaments), by year and round; step through a game or open
    it on the analysis board.

### Fixed

- A game that went on past a fifth repetition or 75 moves, as players could before FIDE's 2014
  Laws, now loads whole (Zukertort–Steinitz 1886, game 11, stopped at move 29).
- The Take back / Resign / New game buttons no longer jump down the panel when the first move
  appears: a click at that moment was lost.

### Added (blindfold)

- **Blindfold mode** in a game against the computer (the eye button at the board's bottom-right
  corner; not on the free board): the board shows no pieces.
  Type a move the way you would say it ("knight f3", "e takes d5", "castles short") or in
  notation; it is matched against the legal moves only, and never guessed: two possible moves
  get "Which one?", a wrong square gets "Did you mean …?".
- **Moves said out loud:** the computer's move is announced in words ("knight f 6"), shown large
  and spoken (switchable): by Kokoro once the voice pack is downloaded, before that by the
  system's voice.
- **Speak your moves:** press I (or the key you choose in Settings → Blindfold) and say the
  move; listening stops when you stop talking. Speech is turned into text on your computer by
  Cohere Transcribe 2.0 Nano (Apache-2.0), and the computer's moves are spoken by Kokoro (the
  "Heart" voice, Apache-2.0); the voice pack (about 1.2 GB) is downloaded once in Settings →
  Blindfold → Voice setup, and every file is checked
  against its published SHA-256. Your voice is never sent anywhere.
- **At first start, the voice pack is offered once:** download it now (it goes on in the
  background, with its progress in the status bar) or later in Settings → Blindfold → Voice
  setup. Everything else works without it.
- **Misheard words are matched by sound** to the legal moves ("Rook etched." is rook h8), and
  you are asked when in doubt ("Did you mean …?", answer "yes"). A move heard clearly that is
  not legal is said back ("Knight takes e5 is not a legal move here"), never replaced by a
  legal move that sounds like it.
- Commands by voice or typing: take back, new game, resign, show board, repeat.
- Saying moves is not available on Intel Macs yet (the speech engine has no build for them);
  typing and the spoken replies work there.

### Added (puzzles)

- **Puzzles:** lichess puzzles (CC0) built in, chosen by level (easy to expert), game phase
  and theme. Hint, show the solution, next puzzle, and "solve again later". Your progress is
  kept per level. The opponent's last move is shown as a yellow arrow and in words.
- **A wrong move in a puzzle has its own sound**, and the piece goes back. It follows the sound
  switch and volume in Settings.
- **Free board:** the button is "Reset board" (no game is played there).

### Changed

- **Settings → About 8th Rank** shows the app's version, with a link to the Releases page that
  opens your browser.
- **When a game against the computer ends:** **Play again** starts the next game at once with
  the same settings (no dialog; a random colour is drawn again), and **Analyse** opens the
  finished game on the analysis board at its last move.
- **Analyse** wherever a game is shown, with the same button: an opening line and a World
  Championship game (at the move shown), an endgame you played out against Stockfish, and a
  puzzle once it is finished (with its whole solution; not while you are solving it).
- Backups taken before a new version changes how your data is stored no longer pile up: the
  newest three are kept.
- Releases are published as full releases (not pre-releases), with signed update files,
  `latest.json` and their checksums.

## [0.1.0] — 2026-12-10

### Added (analysis board)

- **Analysis board:** move both sides freely; the engine's lines are always shown, under the
  engine's name, and clicking one plays it on the board. Side lines appear in brackets and can
  become the main line or be deleted. Load a FEN or PGN, or open a saved game from the Games
  page. Arrow keys, Home and End step through the moves.
- **Choose the analysis engine** when more than one is installed.
- **Check your download:** every release file has a SHA-256 checksum (`SHA256SUMS.txt`) and a
  GitHub build attestation.

### Fixed

- **Move feedback no longer calls bad moves Excellent when you are already winning.** Winning
  chances barely move when one side is far ahead, so a hung knight at +13 was "Excellent". A
  move is now also judged by the pawns it gives away: Inaccuracy from 0.8, Mistake from 1.5,
  Blunder from 3 (hanging a piece is a blunder even when the game stays won). New mark: **Miss**,
  when the computer's mistake goes unpunished. Winning-chance lines are lichess's (blunder at 15
  points, not 20). Checked against 518 analysed lichess games and the real Stockfish.
- On Linux, every move sound lost its first 5–20 ms (WebKitGTK), so moves sounded weak and dull.
  All five sounds now also play at the same level.
- The Load box no longer reads German, lowercase or figurine notation (`Sf3`) as a different
  game, and accepts the PGN import format (comment lines, move numbers without periods, several
  games in one file, `e.p.`, Windows line endings).
- The analysis board and imported games follow the FIDE draw rules: threefold repetition and
  the 50-move rule are claims, and fivefold repetition and 75 moves end the game. The Play page
  still ends a game at the claim points, as most sites do.
- Positions no game can reach are refused (engines can crash on them). Exported PGN keeps its
  lines under 80 characters and numbers a game that starts with Black correctly.

### Added (milestone M2: play the computer)

- **Play Stockfish** at eight levels, as White, Black or a random colour. Take back, resign,
  draws by threefold repetition and the 50-move rule, and a card over the board saying who won.
- **A free board** as the start screen: move any piece for either side.
- **Learning tools in games:**
  - a two-step hint (which piece, then where);
  - an eval bar;
  - engine lines (1–5 lines, depth 5–40), each of which can be played through on a greyed board;
  - step back and forward through the moves.
- **Move feedback:** your moves are marked best, excellent, good, inaccuracy, miss, mistake or
  blunder by the winning chances and the material they cost you (see Fixed above). Each move
  is judged once, at depth 14, so marks never flicker.
- **Saved games:** autosave, the unfinished game resumes at startup, and a Games page to
  continue, copy as PGN or delete. Finished games can be kept for 1–10 years or forever.
- **Sounds** for moves, captures, castling, check and checkmate.
- **Tests:**
  - perft reference counts and FIDE rule edge cases;
  - real-app tests that drive the built app in WebKitGTK and WebView2 with real Stockfish;
  - CI on every push and pull request;
  - `pnpm verify:docker` runs the whole suite in a container.

### Changed

- The synthesized sound effects from M1 were replaced by recorded sounds.

### Added (milestone M1: skeleton)

- **Board for two players:**
  - clicking or dragging, with only legal moves allowed;
  - castling, en passant, and promotion with a piece picker;
  - check, checkmate, stalemate and insufficient-material detection;
  - a move list in standard notation;
  - flip board and new game.
- **Stockfish 19 bundled.** It is downloaded with checksum verification, started by the Rust
  backend and connected over UCI. The Engines page lists the engine's options and a live log.
- **Local SQLite database** with forward-only, checksum-locked migrations, a verified backup
  before any migration, and refusal to open data from a newer version.
- **Settings** for the colour scheme (system, light or dark), board coordinates and sound, all
  stored in the database.
- **Original sound effects** synthesized from code (move, capture, castle, check, promotion and
  game end), with volume control and previews.
- **The 8th Rank logo** (half pawn, half queen) and app icons for every platform.
- **Tests and CI:**
  - frontend tests with coverage gates;
  - Rust tests, including upgrades from every released schema and IPC-level command tests;
  - end-to-end tests in Chromium and WebKit;
  - a smoke test of the built app;
  - CI on Windows, macOS and Linux, plus release builds from tags.
