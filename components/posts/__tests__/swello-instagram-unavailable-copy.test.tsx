// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SwelloInstagramSettings } from "../SwelloInstagramSettings";
afterEach(cleanup);
const fbSwitch = () => screen.getByRole("switch", { name: "Also post to Facebook" });
it("shows the named reason when Boosted Instagram is unavailable and sends nothing", () => {
  const onChange = vi.fn();
  render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available={false} facebookAvailable={false} linkState="not_linked" />);
  expect(screen.getByRole("alert").textContent).toMatch(/not linked to Boosted posting yet/);
  expect(screen.queryByRole("switch")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});
// Owner, 2026-10-04: boosted cannot do Trial Reels, so a standard Reel is
// inferred, never a box the creator has to tick. Owner, 2026-10-12: Facebook is
// a switch that follows the UGC deal until the creator changes it.
it("is a switch, writes nothing on mount, and follows the deal when it has no choice", () => {
  const onChange = vi.fn();
  const view = render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available facebookAvailable />);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText(/Trial Reel/)).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  expect(fbSwitch()).toHaveAttribute("aria-checked", "false");
  expect(fbSwitch()).toBeEnabled();
  view.rerender(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available facebookAvailable defaultFacebook />);
  expect(fbSwitch()).toHaveAttribute("aria-checked", "true");
  expect(onChange).not.toHaveBeenCalled();
});
it("deal ON + linked: turning OFF stores false; OFF then ON goes back to null", () => {
  const onChange = vi.fn();
  const view = render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available facebookAvailable defaultFacebook />);
  fireEvent.click(fbSwitch());
  expect(onChange).toHaveBeenLastCalledWith(false);
  view.rerender(<SwelloInstagramSettings accountId="a" username="handle" value={false} onChange={onChange} available facebookAvailable defaultFacebook />);
  expect(fbSwitch()).toHaveAttribute("aria-checked", "false");
  fireEvent.click(fbSwitch());
  expect(onChange).toHaveBeenLastCalledWith(null);
});
it("deal OFF: turning ON stores true", () => {
  const onChange = vi.fn();
  render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available facebookAvailable defaultFacebook={false} />);
  fireEvent.click(fbSwitch());
  expect(onChange).toHaveBeenLastCalledWith(true);
});
it("deal OFF + explicit true: turning OFF stores false, never null", () => {
  const onChange = vi.fn();
  render(<SwelloInstagramSettings accountId="a" username="handle" value onChange={onChange} available facebookAvailable defaultFacebook={false} />);
  fireEvent.click(fbSwitch());
  expect(onChange).toHaveBeenLastCalledWith(false);
});
it("deal ON + Page unlinked + explicit true: turning OFF stores false, so a relink cannot re-enable it", () => {
  const onChange = vi.fn();
  render(<SwelloInstagramSettings accountId="a" username="handle" value onChange={onChange} available facebookAvailable={false} defaultFacebook />);
  fireEvent.click(fbSwitch());
  expect(onChange).toHaveBeenLastCalledWith(false);
});
it("does not follow a deal that is ON when the Page is not linked", () => {
  render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={vi.fn()} available facebookAvailable={false} defaultFacebook />);
  expect(fbSwitch()).toHaveAttribute("aria-checked", "false");
  expect(fbSwitch()).toBeDisabled();
});
it("never defaults a disabled card", () => {
  const onChange = vi.fn();
  render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={onChange} available facebookAvailable disabled />);
  expect(onChange).not.toHaveBeenCalled();
  expect(fbSwitch()).toBeDisabled();
});
it("lets a creator turn Facebook OFF after it becomes unavailable, never back ON", () => {
  const onChange = vi.fn();
  const view = render(<SwelloInstagramSettings accountId="a" username="handle" value onChange={onChange} available facebookAvailable={false} />);
  expect(screen.getByRole("alert").textContent).toMatch(/Facebook crossposting is unavailable/);
  fireEvent.click(fbSwitch());
  // A creator's OFF is always stored, never folded back into "follow".
  expect(onChange).toHaveBeenCalledWith(false);
  view.rerender(<SwelloInstagramSettings accountId="a" username="handle" value={false} onChange={onChange} available facebookAvailable={false} />);
  expect(fbSwitch()).toBeDisabled();
});
it("says whether the post follows the UGC deal or has its own choice", () => {
  const view = render(<SwelloInstagramSettings accountId="a" username="handle" value={null} onChange={vi.fn()} available facebookAvailable defaultFacebook />);
  expect(screen.getByTestId("swello-instagram-facebook-source").textContent).toBe("Uses the UGC deal setting.");
  view.rerender(<SwelloInstagramSettings accountId="a" username="handle" value={false} onChange={vi.fn()} available facebookAvailable defaultFacebook />);
  expect(screen.getByTestId("swello-instagram-facebook-source").textContent).toBe("This post only.");
});
