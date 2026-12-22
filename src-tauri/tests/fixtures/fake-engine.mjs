#!/usr/bin/env node
// A scripted fake UCI engine for the Rust engine-session tests.
// Usage: node fake-engine.mjs <mode>
//   normal       answers uci / isready / go / quit
//   crlf         same, but with Windows "\r\n" line endings
//   chunked      the uci answer arrives split across several writes
//   crash        exits with code 3 when it receives "go"
//   ignore-quit  never exits on its own (must be killed)
//   deaf         never reads its input (what is sent fills the pipe) and never exits on its own
//   stderr       writes a warning to stderr at start
// Any mode: "burst" prints 100 lines, then exits 0; "pid" prints "pid <its process id>".

import readline from "node:readline";

const mode = process.argv[2] ?? "normal";
const eol = mode === "crlf" ? "\r\n" : "\n";
const out = (s) => process.stdout.write(s + eol);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exitAfterFlush = (code) => process.stdout.write("", () => process.exit(code));

if (mode === "stderr") process.stderr.write("warning: fake engine started\n");
if (mode === "ignore-quit" || mode === "deaf") setInterval(() => {}, 1000);

const rl = mode === "deaf" ? null : readline.createInterface({ input: process.stdin });
rl?.on("line", async (line) => {
  switch (line.trim()) {
    case "uci":
      if (mode === "chunked") {
        process.stdout.write("id na");
        await sleep(30);
        process.stdout.write("me Fake Engine\nid author Tests\nuci");
        await sleep(30);
        process.stdout.write("ok\n");
        return;
      }
      out("id name Fake Engine");
      out("id author Tests");
      out("option name Hash type spin default 16 min 1 max 1024");
      out("uciok");
      return;
    case "isready":
      out("readyok");
      return;
    case "go":
      if (mode === "crash") process.exit(3);
      out("info depth 1 score cp 10 pv e2e4");
      out("bestmove e2e4");
      return;
    case "burst":
      for (let i = 0; i < 100; i++) out(`info string line ${i}`);
      exitAfterFlush(0);
      return;
    case "pid":
      out(`pid ${process.pid}`);
      return;
    case "quit":
      if (mode !== "ignore-quit") exitAfterFlush(0);
      return;
  }
});
rl?.on("close", () => {
  if (mode !== "ignore-quit") exitAfterFlush(0);
});
