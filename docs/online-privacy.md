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
