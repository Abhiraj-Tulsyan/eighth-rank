# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through
GitHub: **Security → Report a vulnerability** on this repository. Include the steps to reproduce
the problem and the version you used. We aim to reply within a week.

## What matters most here

8th Rank runs on users' computers and starts other programs (chess engines), so these are the
most important areas:

- **Starting programs.** The app window can only ask to start an engine by its registered id;
  Rust decides which program runs. Any way to make the app run an arbitrary program is a
  vulnerability.
- **Local data.** The database, backups and logs are stored in the user's app-data folder.
- **The content security policy** in `src-tauri/tauri.conf.json`.
- **Downloaded files.** Engines are downloaded at build time and checked against pinned SHA-256
  checksums (`scripts/engines.lock.json`).

## Supported versions

Until version 1.0, only the latest release receives fixes.
