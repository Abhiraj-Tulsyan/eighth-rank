// Copying where the system refuses the clipboard, as a very old Android WebView does (#130).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

const refused = new DOMException("Write permission denied.", "NotAllowedError");
let writeText: ReturnType<typeof vi.fn>;
/** What `execCommand("copy")` would put on the clipboard: the selected text of the field in focus. */
let copied: string[];
let copyWorks: boolean;

beforeEach(() => {
  copied = [];
  copyWorks = true;
  writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  // jsdom has no execCommand.
  document.execCommand = vi.fn((command: string) => {
    const field = document.activeElement as HTMLTextAreaElement;
    if (command !== "copy" || !copyWorks) return false;
    copied.push(field.value.slice(field.selectionStart, field.selectionEnd));
    return true;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  // biome-ignore lint/suspicious/noExplicitAny: as jsdom has it
  delete (document as any).execCommand;
  document.body.replaceChildren();
});

it("uses the clipboard alone where it works", async () => {
  await copyText("1. e4 e5");
  expect(writeText).toHaveBeenCalledExactlyOnceWith("1. e4 e5");
  expect(document.execCommand).not.toHaveBeenCalled();
});

it("copies every line from a field when the clipboard refuses, and leaves nothing behind", async () => {
  writeText.mockRejectedValue(refused);
  const button = document.body.appendChild(document.createElement("button"));
  button.focus();
  const pgn = '[White "You"]\n[Black "Maia 1000"]\n\n1. e4 e5 *\n';
  await copyText(pgn);
  expect(copied).toEqual([pgn]);
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("says so when neither way works", async () => {
  writeText.mockRejectedValue(refused);
  copyWorks = false;
  await expect(copyText("1. e4")).rejects.toBe(refused);
  expect(document.querySelector("textarea")).toBeNull();
});
