/**
 * Copying text to the clipboard (a game code, diagnostics). The browser test
 * build swaps in a writer that records what was copied, so tests can read it
 * in both browsers without clipboard permissions.
 */
import { onTestReset } from "./resettable";

type Writer = (text: string) => Promise<void>;

/** The older way to copy, from a text field nobody sees: a very old Android WebView refuses the newer one (#130). */
function copyFromField(text: string): boolean {
  const focused = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true; // No keyboard comes up.
  field.style.cssText = "position:fixed;top:0;opacity:0";
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

const system: Writer = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (refused) {
    if (!copyFromField(text)) throw refused;
  }
};
let writer: Writer = system;

onTestReset(() => setClipboardWriter(undefined));

/** Tests and the browser test build swap in a fake; `undefined` restores the system clipboard. */
export function setClipboardWriter(next: Writer | undefined): void {
  writer = next ?? system;
}

export function copyText(text: string): Promise<void> {
  return writer(text);
}
