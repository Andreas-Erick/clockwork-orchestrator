import { afterEach, expect, it, vi } from "vitest";
import { whileVisible } from "../src/lib/while-visible.ts";

afterEach(() => vi.unstubAllGlobals());

it("a live stream is given back while its tab is hidden, and opened again when it is shown", () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", page);
  let open = 0;
  let opened = 0;
  const stop = whileVisible(() => (open++, opened++, () => void open--));
  const show = (visible: boolean) => {
    page.hidden = !visible;
    page.dispatchEvent(new Event("visibilitychange"));
    return open;
  };
  expect([open, show(true), show(false), show(false), show(true)]).toEqual([1, 1, 0, 0, 1]);
  stop();
  expect([open, show(false), show(true), opened]).toEqual([0, 0, 0, 2]);
});
