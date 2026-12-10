import { describe, expect, it } from "vitest";
import { canStartPhrase, isAllowedListenKey, keyLabel, normaliseKey, startsListening } from "./listenKey";

const press = (key: string, extra: Partial<KeyboardEvent> = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  ...extra,
});

describe("the listening key", () => {
  it("refuses the keys the app uses: stepping, Escape, typing and modifiers", () => {
    for (const key of [
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
      "Escape",
      "Enter",
      "Tab",
      " ",
    ])
      expect(isAllowedListenKey(key), key).toBe(false);
    for (const key of ["Backspace", "Delete", "Shift", "Control", "Alt", "Meta", "CapsLock", ""])
      expect(isAllowedListenKey(key), key).toBe(false);
    for (const key of ["i", "j", "m", "F2", "F12", "`", ";", "5"])
      expect(isAllowedListenKey(key), key).toBe(true);
    expect(isAllowedListenKey("I")).toBe(false); // stored as "i"
  });

  it("I and i are one key; labels are shown in capitals", () => {
    expect(normaliseKey("I")).toBe("i");
    expect(normaliseKey("F2")).toBe("F2");
    expect(keyLabel("i")).toBe("I");
    expect(keyLabel("F2")).toBe("F2");
  });

  it("knows which keys can begin a typed move or command", () => {
    for (const key of [
      "e",
      "N",
      "k",
      "q",
      "r",
      "b",
      "p",
      "o",
      "0",
      "4",
      "c",
      "s",
      "t",
      "u",
      "x",
      "l",
      "h",
      "w",
    ])
      expect(canStartPhrase(key), key).toBe(true);
    for (const key of ["i", "j", "m", "v", "y", "z", "F2", "`"]) expect(canStartPhrase(key), key).toBe(false);
  });

  it("starts listening on the page, and in the empty move box only with a key no move begins with", () => {
    expect(startsListening(press("i"), "i", "page")).toBe(true);
    expect(startsListening(press("I"), "i", "page")).toBe(true); // with Shift or Caps Lock
    expect(startsListening(press("i"), "i", "empty-move-box")).toBe(true);
    expect(startsListening(press("i"), "i", "other-field")).toBe(false);
    expect(startsListening(press("n"), "n", "page")).toBe(true);
    expect(startsListening(press("n"), "n", "empty-move-box")).toBe(false); // "n" begins "knight"…: it types
    expect(startsListening(press("j"), "i", "page")).toBe(false);
    expect(startsListening(press("i", { ctrlKey: true }), "i", "page")).toBe(false);
    expect(startsListening(press("i", { repeat: true }), "i", "page")).toBe(false); // holding the key
    expect(startsListening(press("F2"), "F2", "empty-move-box")).toBe(true);
  });
});
