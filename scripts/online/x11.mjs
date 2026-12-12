/**
 * Closes a window the way its title bar's close button does, on X11: a
 * WM_DELETE_WINDOW message (ICCCM §4.2.8.1), which the app receives as a
 * close request (Tauri's CloseRequested) and may answer with "Leave the game?".
 * WebDriver cannot do this: ending a session kills the app instead.
 *
 * A few X11 requests over the display's socket (no xdotool or other tool is
 * needed), as the X Window System Protocol (X11R7.7) lays them out: connection
 * set-up with the display's MIT-MAGIC-COOKIE-1 from XAUTHORITY when there is
 * one, InternAtom, QueryTree, GetProperty and SendEvent. Linux and local
 * displays (`:N`) only, as the real-app tests use.
 */
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const pad4 = (n) => (4 - (n % 4)) % 4;

/** The MIT-MAGIC-COOKIE-1 for display `number` in an Xauthority file, or null. */
export function cookieFor(xauthority, number) {
  let bytes;
  try {
    bytes = readFileSync(xauthority);
  } catch {
    return null;
  }
  let i = 0;
  const field = () => {
    const length = bytes.readUInt16BE(i);
    const value = bytes.subarray(i + 2, i + 2 + length);
    i += 2 + length;
    return value;
  };
  while (i + 2 <= bytes.length) {
    i += 2; // family
    field(); // address
    const display = field().toString();
    const name = field().toString();
    const data = field();
    if (name === "MIT-MAGIC-COOKIE-1" && (display === String(number) || display === "")) return data;
  }
  return null;
}

/** One connection to a local X display, with the requests this file needs. */
class X11 {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.waiting = null;
    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.waiting?.();
    });
  }

  static async open(display = process.env.DISPLAY ?? ":0") {
    const number = Number(/^:(\d+)/.exec(display)?.[1]);
    if (!Number.isInteger(number)) throw new Error(`not a local display: ${display}`);
    const socket = createConnection(join("/tmp", ".X11-unix", `X${number}`));
    await new Promise((done, fail) => {
      socket.once("connect", done);
      socket.once("error", fail);
    });
    const x = new X11(socket);
    const cookie = cookieFor(process.env.XAUTHORITY ?? join(homedir(), ".Xauthority"), number);
    const name = cookie ? Buffer.from("MIT-MAGIC-COOKIE-1") : Buffer.alloc(0);
    const data = cookie ?? Buffer.alloc(0);
    const setup = Buffer.alloc(12 + name.length + pad4(name.length) + data.length + pad4(data.length));
    setup.write("l", 0); // little-endian
    setup.writeUInt16LE(11, 2);
    setup.writeUInt16LE(0, 4);
    setup.writeUInt16LE(name.length, 6);
    setup.writeUInt16LE(data.length, 8);
    name.copy(setup, 12);
    data.copy(setup, 12 + name.length + pad4(name.length));
    socket.write(setup);
    const head = await x.read(8);
    const more = head.readUInt16LE(6) * 4;
    const body = await x.read(more);
    if (head[0] !== 1)
      throw new Error(`the X server refused the connection: ${body.toString("latin1", 0, head[1])}`);
    // The first screen's root window: after the vendor string and the pixmap formats.
    const vendorLength = body.readUInt16LE(16);
    const formats = body[21];
    const screens = 32 + vendorLength + pad4(vendorLength) + formats * 8;
    x.root = body.readUInt32LE(screens);
    return x;
  }

  read(n) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error("the X server did not answer")), 5_000);
      const check = () => {
        if (this.buffer.length < n) return;
        clearTimeout(timer);
        this.waiting = null;
        const out = this.buffer.subarray(0, n);
        this.buffer = this.buffer.subarray(n);
        done(out);
      };
      this.waiting = check;
      check();
    });
  }

  /** Sends a request and reads its reply (32 bytes and the reply's extra data). */
  async request(bytes) {
    this.socket.write(bytes);
    for (;;) {
      const reply = await this.read(32);
      if (reply[0] === 0) throw new Error(`X error ${reply[1]} for request ${bytes[0]}`);
      if (reply[0] !== 1) continue; // an event: not asked for, skip it
      const extra = reply.readUInt32LE(4) * 4;
      return Buffer.concat([reply, await this.read(extra)]);
    }
  }

  async atom(name) {
    const n = Buffer.from(name);
    const req = Buffer.alloc(8 + n.length + pad4(n.length));
    req[0] = 16; // InternAtom
    req.writeUInt16LE(req.length / 4, 2);
    req.writeUInt16LE(n.length, 4);
    n.copy(req, 8);
    return (await this.request(req)).readUInt32LE(8);
  }

  async children(window) {
    const req = Buffer.alloc(8);
    req[0] = 15; // QueryTree
    req.writeUInt16LE(2, 2);
    req.writeUInt32LE(window, 4);
    const reply = await this.request(req);
    const count = reply.readUInt16LE(16);
    return Array.from({ length: count }, (_, i) => reply.readUInt32LE(32 + i * 4));
  }

  async property(window, property) {
    const req = Buffer.alloc(24);
    req[0] = 20; // GetProperty
    req.writeUInt16LE(6, 2);
    req.writeUInt32LE(window, 4);
    req.writeUInt32LE(property, 8);
    req.writeUInt32LE(0, 12); // any type
    req.writeUInt32LE(0, 16);
    req.writeUInt32LE(1_000, 20);
    const reply = await this.request(req);
    const format = reply[1];
    const length = reply.readUInt32LE(16) * (format / 8);
    return reply.subarray(32, 32 + length);
  }

  /** A ClientMessage of `type` with 32-bit `data` to `window` (SendEvent, no mask: to its owner). */
  sendClientMessage(window, type, data) {
    const req = Buffer.alloc(44);
    req[0] = 25; // SendEvent
    req.writeUInt16LE(11, 2);
    req.writeUInt32LE(window, 4);
    req.writeUInt32LE(0, 8); // event mask: the client that made the window
    req[12] = 33; // ClientMessage
    req[13] = 32; // format
    req.writeUInt32LE(window, 16);
    req.writeUInt32LE(type, 20);
    data.forEach((value, i) => {
      req.writeUInt32LE(value, 24 + i * 4);
    });
    this.socket.write(req);
  }

  close() {
    this.socket.destroy();
  }
}

/** The windows under the root whose title is `title` (depth-first, top-level windows first). */
async function findByTitle(x, title) {
  const netName = await x.atom("_NET_WM_NAME");
  const wmName = await x.atom("WM_NAME");
  const found = [];
  const visit = async (window, depth) => {
    for (const child of await x.children(window)) {
      const name =
        (await x.property(child, netName)).toString("utf8") ||
        (await x.property(child, wmName)).toString("latin1");
      if (name === title) found.push(child);
      if (depth < 2) await visit(child, depth + 1);
    }
  };
  await visit(x.root, 0);
  return found;
}

/**
 * Asks the window titled `title` to close, as its close button would. Returns
 * how many windows were asked (0: none has that title).
 */
export async function closeWindowByTitle(title, display = process.env.DISPLAY) {
  const x = await X11.open(display);
  try {
    const windows = await findByTitle(x, title);
    const protocols = await x.atom("WM_PROTOCOLS");
    const deleteWindow = await x.atom("WM_DELETE_WINDOW");
    for (const window of windows) x.sendClientMessage(window, protocols, [deleteWindow, 0, 0, 0, 0]);
    // A round trip, so the messages have reached the server before the socket closes.
    await x.atom("WM_PROTOCOLS");
    return windows.length;
  } finally {
    x.close();
  }
}
