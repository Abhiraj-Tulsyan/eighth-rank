import { useState } from "react";

/**
 * A slider for a stored value. It keeps its own place while it is moved, and saves when it is let
 * go: from then on it shows the stored value, also when the save fails and the old one comes back.
 */
export function useSlider(stored: number, save: (value: number) => void) {
  const [moved, setMoved] = useState<number | null>(null);
  return {
    value: moved ?? stored,
    onChange: setMoved,
    onChangeEnd: (value: number) => {
      setMoved(null);
      save(value);
    },
  };
}
