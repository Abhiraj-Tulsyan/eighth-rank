/**
 * Copying text to the clipboard (a game code, diagnostics). The browser test
 * build swaps in a writer that records what was copied, so tests can read it
 * in both browsers without clipboard permissions.
 */
import { onTestReset } from "./resettable";

type Writer = (text: string) => Promise<void>;

const system: Writer = (text) => navigator.clipboard.writeText(text);
let writer: Writer = system;

onTestReset(() => setClipboardWriter(undefined));

/** Tests and the browser test build swap in a fake; `undefined` restores the system clipboard. */
export function setClipboardWriter(next: Writer | undefined): void {
  writer = next ?? system;
}

export function copyText(text: string): Promise<void> {
  return writer(text);
}
