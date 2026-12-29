import { useCallback, useEffect, useRef } from "react";

/** Asks whether this screen is still open: an answer that comes after it was left changes nothing. */
export function useStillHere(): () => boolean {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return useCallback(() => here.current, []);
}
