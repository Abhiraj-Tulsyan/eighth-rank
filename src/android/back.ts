import { onBackButtonPress } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";

/** The last one on the screen, the one on top: not one that is closing (Mantine fades it out). */
const last = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)]
    .filter(({ style }) => style.display !== "none" && style.opacity !== "0")
    .at(-1);

/**
 * Android's Back does what the button on the screen that goes back does (#171), so that a window or
 * a page decides that once. In this order:
 * 1. an open menu or list closes;
 * 2. the window on top closes, by its X or by the button marked `data-back`. That is a "no" to a
 *    question. A window without either cannot be closed now (a report on its way): it stays;
 * 3. the page goes one step up, by the last button marked `data-back`: a lesson's comes after its list's;
 * 4. another tab goes to Play, whose button is marked then;
 * 5. from Play the app goes to the background, as with Home: a game, a call or a session goes on.
 * Android closes the keyboard first by itself.
 */
export function goBack(): void {
  const lists = ".mantine-Menu-dropdown, .mantine-Popover-dropdown, .mantine-Select-dropdown";
  const list = last(lists);
  if (list) {
    // As a touch beside it: in the menu it is part of, if any.
    const beside = list.parentElement?.closest(lists) ?? document.body;
    beside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    return;
  }
  const box = last('[role="dialog"]');
  const button = box
    ? (box.querySelector<HTMLElement>("[data-back]") ??
      box.querySelector<HTMLElement>(".mantine-Modal-close, .mantine-Drawer-close"))
    : (last("main [data-back]:enabled") ?? last("nav [data-back]"));
  if (button) button.click();
  else if (!box) void invoke("leave_app").catch(() => {});
}

/** Without a listener Android leaves the app by itself, as before. */
export const listenForBack = () => void onBackButtonPress(goBack).catch(() => {});
