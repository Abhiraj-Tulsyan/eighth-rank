import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { goBack } from "./back";

// What Back does on every window and page is tested in the browser (e2e/android/back.spec.ts), where windows
// close at once. On a phone they fade out.
it("a window that is fading out is not pressed again: a second Back in that moment goes on", () => {
  const under = vi.fn();
  const closing = vi.fn();
  render(
    <>
      <div role="dialog">
        <button type="button" data-back onClick={under} />
      </div>
      <div role="dialog" style={{ opacity: 0 }}>
        <button type="button" data-back onClick={closing} />
      </div>
    </>,
  );
  goBack();
  expect(under).toHaveBeenCalledOnce();
  expect(closing).not.toHaveBeenCalled();
});
