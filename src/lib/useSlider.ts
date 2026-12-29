import { useRef, useState } from "react";

/**
 * A slider for a stored value. It keeps its own place while it is moved, and saves when it is let
 * go: from then on it shows the stored value, also when the save fails and the old one comes back.
 */
export function useSlider(stored: number, save: (value: number) => void) {
  const [moved, setMoved] = useState<number | null>(null);
  /** The last place told, until it is saved. */
  const place = useRef<number | null>(null);
  const letGo = (value: number) => {
    place.current = null;
    setMoved(null);
    save(value);
  };
  return {
    value: moved ?? stored,
    onChange: (value: number) => {
      place.current = value;
      setMoved(value);
    },
    onChangeEnd: (value: number) => {
      letGo(value);
      // Let go while it still moves: Mantine tells the last place in the next frame, after the end.
      requestAnimationFrame(() => {
        if (place.current !== null) letGo(place.current);
      });
    },
  };
}
