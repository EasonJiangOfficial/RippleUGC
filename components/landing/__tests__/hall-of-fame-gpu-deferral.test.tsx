// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
const state = vi.hoisted(() => ({ near: false }));
vi.mock("../warm-ahead", () => ({
  useNearViewport: () => state.near,
  whenIdle: () => () => {},
  warmAssets: () => () => {},
  decodeInWorker: vi.fn(),
}));
import HallOfFameField from "../HallOfFameField";
afterEach(() => { vi.restoreAllMocks(); state.near = false; });
it("does not allocate a GPU context until the field is near, including low-capability fallback", () => {
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const view = render(<HallOfFameField label="Creator portraits" />);
  expect(context).not.toHaveBeenCalled();
  state.near = true;
  view.rerender(<HallOfFameField label="Creator portraits" />);
  expect(context).toHaveBeenCalledTimes(1);
  expect(context).toHaveBeenCalledWith("webgl2", expect.any(Object));
  view.rerender(<HallOfFameField label="Creator portraits" />);
  expect(context).toHaveBeenCalledTimes(1);
  view.unmount();
});
