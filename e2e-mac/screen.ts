/**
 * What the macOS app shows, as macOS's accessibility tree: the page source
 * Appium's Mac2 driver returns (XCTest's snapshot of the app, WKWebView's
 * content included) parsed into a tree, and the few queries the tests need.
 *
 * Why read the tree here and not with Mac2's locators: WebKit gives its
 * elements no accessibility identifier, and XCTest's own predicate matching
 * does not reliably see web elements' attributes (appium-mac2-driver#412).
 * The page source carries every element's type, label, title, value and
 * frame, so finding "the link Settings in the navigation App" is plain code,
 * and a click goes to the element's centre on the screen, as a person's does.
 */

/** One element of the accessibility tree. Frames are in screen points, top-left origin. */
export interface Ax {
  /** XCTest's type name, e.g. `XCUIElementTypeButton`. */
  type: string;
  label: string;
  title: string;
  value: string;
  x: number;
  y: number;
  width: number;
  height: number;
  children: Ax[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
    if (name.startsWith("#x")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return ENTITIES[name] ?? whole;
  });
}

const TAG = /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*"([^"]*)"/g;

/** Parses Mac2's page source (XML: one element per accessibility element). */
export function parseSource(xml: string): Ax {
  const root: Ax = node("root", {});
  const open: Ax[] = [root];
  for (const [, closing, name = "", attributes = "", selfClosing] of xml.matchAll(TAG)) {
    const parent = open.at(-1) ?? root;
    if (closing) {
      if (open.length > 1) open.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const [, key = "", value = ""] of attributes.matchAll(ATTRIBUTE)) attrs[key] = decode(value);
    const child = node(name, attrs);
    parent.children.push(child);
    if (!selfClosing) open.push(child);
  }
  return root;
}

function node(type: string, attrs: Record<string, string>): Ax {
  const num = (key: string) => Number.parseFloat(attrs[key] ?? "0") || 0;
  return {
    type,
    label: attrs.label ?? "",
    title: attrs.title ?? "",
    value: attrs.value ?? "",
    x: num("x"),
    y: num("y"),
    width: num("width"),
    height: num("height"),
    children: [],
  };
}

/** Every element under `scope`, in document order (not `scope` itself). */
export function descendants(scope: Ax): Ax[] {
  const out: Ax[] = [];
  const walk = (n: Ax) => {
    for (const c of n.children) {
      out.push(c);
      walk(c);
    }
  };
  walk(scope);
  return out;
}

/** The names an element carries: its label, title and value (WebKit fills one or another). */
export function names(n: Ax): string[] {
  return [n.label, n.title, n.value].filter((s) => s !== "");
}

const isText = (n: Ax) => n.type === "XCUIElementTypeStaticText";

/** An element's text: its own name, or else the text inside it. */
export function textOf(n: Ax): string {
  return names(n).find((s) => !/^[01]$/.test(s)) ?? lines(n).join(" ");
}

/**
 * Whether text element `b` goes on where `a` ends, on the same line: the
 * pieces of one sentence touch (a space at most between them); texts of
 * separate elements stand further apart or on another line.
 */
function continues(a: Ax, b: Ax): boolean {
  const sameLine = Math.abs(a.y - b.y) < Math.min(a.height, b.height) / 2;
  const gap = b.x - (a.x + a.width);
  return sameLine && gap > -2 && gap < 6;
}

/**
 * The text under `scope`, one entry per piece of text as it reads on the
 * screen. WebKit may split one sentence into several text elements (one per
 * text node React wrote, as in "Data schema v" "7" " · v" "0.4.1"), so text
 * elements side by side are joined; texts apart (another element, another
 * line) stay apart. Elements with a name and nothing inside (a button WebKit
 * gives only a title) count as an entry of their own.
 */
export function lines(scope: Ax): string[] {
  const out: string[] = [];
  const walk = (n: Ax) => {
    let run: Ax[] = [];
    const flush = () => {
      if (run.length)
        out.push(
          run
            .map((t) => names(t)[0] ?? "")
            .join("")
            .trim(),
        );
      run = [];
    };
    for (const c of n.children) {
      if (isText(c)) {
        const previous = run.at(-1);
        if (previous && !continues(previous, c)) flush();
        run.push(c);
        continue;
      }
      flush();
      if (c.children.length === 0 && names(c).length) out.push(textOf(c));
      walk(c);
    }
    flush();
  };
  walk(scope);
  return out.filter((l) => l !== "");
}

/**
 * The first element under `scope` (document order) that carries `name` (a
 * label, title or value), preferring one that takes room on the screen: a
 * choice's radio button can be an invisible input under its visible label.
 */
export function named(scope: Ax, name: string | RegExp): Ax | undefined {
  const matches = (s: string) => (typeof name === "string" ? s === name : name.test(s));
  const found = descendants(scope).filter((n) => names(n).some(matches));
  return found.find((n) => n.width > 0 && n.height > 0) ?? found[0];
}

/** The first element named `name` that holds other elements (a navigation, a list), not a text of that name. */
export function area(root: Ax, name: string): Ax | undefined {
  return descendants(root).find((n) => n.children.length > 0 && names(n).includes(name));
}

/**
 * The first element named `name` inside an element named `areaName` (a
 * navigation, a list, a group of choices). Several elements may carry the
 * area's name, such as a heading "You play" above the choices labelled
 * "You play": the first that holds `name` counts.
 */
export function within(root: Ax, areaName: string, name: string | RegExp): Ax | undefined {
  for (const scope of descendants(root)) {
    if (!names(scope).includes(areaName)) continue;
    const found = named(scope, name);
    if (found) return found;
  }
  return undefined;
}

/** The same text, whatever the spaces (WebKit may keep or drop them where React split the text). */
export function sameText(a: string, b: string): boolean {
  return a.replace(/\s/g, "") === b.replace(/\s/g, "");
}

/** The element's centre on the screen. */
export function centre(n: Ax): { x: number; y: number } {
  return { x: Math.round(n.x + n.width / 2), y: Math.round(n.y + n.height / 2) };
}
