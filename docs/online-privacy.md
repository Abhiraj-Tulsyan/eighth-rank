# Online play: what happens to your data

When you play a friend online, your moves and chat messages are encrypted on your computer and
can only be opened on your friend's. They travel through a small relay that runs on Cloudflare.
The relay passes the sealed messages along and adds the time it received each one, so both
clocks agree. It cannot read your moves or your chat, and it does not store them. Chat is never
saved: it is gone when you leave the game.

The relay keeps nothing about you or your games: no account, no moves, no address, no rating,
no log.

Your friend never sees your IP address. Cloudflare sees it, as it does for any website, and
handles it under its own privacy policy. The relay uses it only for a moment, as a salted hash,
to limit how often one address can connect.

The secret part of the game code never leaves your two computers. The relay's code is in this
repository ([`workers/online-relay/`](../workers/online-relay/)), so anyone can check all of
this. How it works in detail: [online-play.md](online-play.md).

## Sessions

A session code lets someone join a live class. Send it only to invited students.
The class sees your chosen name or a default label, the participant list, assigned
colours, the shared boards and group messages. A private message goes between
one student and the teacher. Muting group replies still permits those messages.

Puzzle attempts, mistakes, hint requests and solve times stay between the
student and teacher. Publishing shares names and points with the class. A
student's score stays on the teacher's scoreboard after that student leaves.
Revealing a solution is a separate choice. Anyone who joins later can see
published results and revealed solutions while the session is open.

The app keeps the session in memory. Leaving removes the local copy. It does
not recall messages or results already shared with others. Ending the session
closes the room. There is no saved class transcript or attendance history.
A puzzle the teacher explicitly saves stays in the teacher's local puzzle collection.

## Voice calls

A call starts only when you press **Talk** and your friend presses **Accept** (or you both press
Talk). Your microphone is not opened before that, and either of you can pause the call (Voice off:
silent both ways) or hang up at any time. Calls are never recorded or saved.

Your voice is encrypted on your computer, frame by frame, with a key made fresh for each call from
your game's own secret, and only your friend's app can open it. The sound travels through
Cloudflare Realtime, a service that forwards audio between the two of you; our relay only sets
the call up. Neither Cloudflare nor the relay can hear what you say.

What they do see:

- **Cloudflare Realtime** sees the address your sound comes from and goes to (as for any
  website), when a call starts and ends, and how much data passes and when (so roughly when you
  talk and when you are quiet). It handles these under its own privacy policy.
- **The relay** sees that a call is set up in your game, the technical connection details your
  app sends to start it (no address of your home network: the app leaves those out), and how long
  the call lasts. It keeps only daily totals (how many calls, how many minutes in all), never
  anything about a person or a game.

Your friend never sees your IP address in a call either: both of you talk only to Cloudflare.
How it works in detail: [voice-channel-plan.md](voice-channel-plan.md).
