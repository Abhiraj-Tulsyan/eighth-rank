/**
 * The online store as the tests written for one game (0.7.0) read it: the
 * game the window follows (the dialog's, else the main board's), its session,
 * connection, chat and life at the top, and the actions on it without an id.
 * Only those tests use it; the app passes each board's id itself.
 */
import type { ChatAction, GameEvent, GameId, OnlineEvent } from "@/features/online/backend";
import { CONNECTING, chatPressOf, type Session, useOnlineStore } from "@/features/online/onlineStore";

/** The session with `hidden` (0.7.0 kept it there), the same object while nothing changed. */
const views = new WeakMap<Session, Session & { hidden: boolean }>();
function withHidden(session: Session, hidden: boolean): Session & { hidden: boolean } {
  const known = views.get(session);
  if (known?.hidden === hidden) return known;
  const view = { ...session, hidden };
  views.set(session, view);
  return view;
}

export function oneBoard() {
  const s = useOnlineStore.getState();
  const gameId: GameId | null = s.dialogGame ?? s.main;
  const board = gameId === null ? undefined : s.boards[gameId];
  const id = gameId ?? "";
  const press = chatPressOf(s, gameId);
  return {
    ...s,
    gameId,
    life: board?.life ?? 0,
    session: board?.session ? withHidden(board.session, s.hidden) : null,
    connection: board?.connection ?? CONNECTING,
    chatConsent: board?.chatConsent ?? null,
    chatBusy: press.busy,
    chatPressError: press.error,
    /** A game to return to: found at start, or kept after a problem. */
    saved: s.kept[0]?.saved ?? null,
    handle: (event: OnlineEvent, flow: number) => s.take({ game: id, life: board?.life ?? 0, event }, flow),
    take: (event: GameEvent, flow: number) => s.take(event, flow),
    tryMove: (from: Parameters<typeof s.tryMove>[1], to: Parameters<typeof s.tryMove>[2]) =>
      s.tryMove(id, from, to),
    promote: (role: Parameters<typeof s.promote>[1]) => s.promote(id, role),
    cancelPromotion: () => s.cancelPromotion(id),
    offerDraw: () => s.offerDraw(id),
    answerDraw: (accept: boolean) => s.answerDraw(id, accept),
    resign: () => s.resign(id),
    abort: () => s.abort(id),
    claimFlag: () => s.claimFlag(id),
    offerRematch: () => s.offerRematch(id),
    answerRematch: (accept: boolean) => s.answerRematch(id, accept),
    askLeave: () => s.askLeave(id),
    leave: () => s.leave(id),
    dismissFlagCancelled: () => s.dismissFlagCancelled(id),
    sendChat: (text: string) => s.sendChat(gameId, text),
    pressChat: (action: ChatAction) => s.pressChat(gameId, action),
    setChatExpanded: (expanded: boolean) => s.setChatExpanded(id, expanded),
    takeUnsentChat: () => s.takeUnsentChat(id),
    setSavedId: (game: number, rowId: string) => s.setSavedId(id, game, rowId),
  };
}
