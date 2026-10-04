// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SwelloInstagramSettings } from "../SwelloInstagramSettings";
it("shows the named reason when Boosted Instagram is unavailable and sends nothing", () => {
  const onChange = vi.fn();
  render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available={false} facebookAvailable={false} linkState="not_linked" />);
  expect(screen.getByRole("alert").textContent).toMatch(/not linked to Boosted posting yet/);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});
// Owner, 2026-10-04: boosted cannot do Trial Reels, so a standard Reel is
// inferred, never a box the creator has to tick.
it("has no Standard Instagram Reel box and resolves an available account to a standard Reel, Facebook off", () => {
  const onChange = vi.fn();
  const view = render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available facebookAvailable />);
  expect(screen.queryByRole("checkbox", { name: "Standard Instagram Reel" })).toBeNull();
  expect(screen.queryByText(/Trial Reel/)).toBeNull();
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith(false);
  view.rerender(<SwelloInstagramSettings accountId="a" username="handle" value={false} onChange={vi.fn()} available facebookAvailable />);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("checkbox", { name: "Also post to Facebook" })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Also post to Facebook" })).toBeEnabled();
});
it("never defaults a disabled card", () => {
  const onChange = vi.fn();
  render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available facebookAvailable disabled />);
  expect(onChange).not.toHaveBeenCalled();
});
it("lets a creator turn Facebook OFF after it becomes unavailable, never back ON", () => {
  const onChange = vi.fn();
  const view = render(<SwelloInstagramSettings accountId="a" username="handle" value onChange={onChange} available facebookAvailable={false} />);
  expect(screen.getByRole("alert").textContent).toMatch(/Facebook crossposting is unavailable/);
  fireEvent.click(screen.getByRole("checkbox", { name: "Also post to Facebook" }));
  expect(onChange).toHaveBeenCalledWith(false);
  view.rerender(<SwelloInstagramSettings accountId="a" username="handle" value={false} onChange={onChange} available facebookAvailable={false} />);
  expect(screen.getByRole("checkbox", { name: "Also post to Facebook" })).toBeDisabled();
});
