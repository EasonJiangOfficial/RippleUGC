// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SwelloInstagramSettings } from "../SwelloInstagramSettings";
afterEach(cleanup);

const trialSwitch = () => screen.queryByRole("switch", { name: "Boosted trial reel" });
const props = { accountId: "a", username: "kentinvests", value: null, onChange: () => {}, available: true, facebookAvailable: true };

it("shows the trial reel switch only for an eligible account, and never under the native name", () => {
  const view = render(<SwelloInstagramSettings {...props} />);
  expect(trialSwitch()).toBeNull();
  view.rerender(<SwelloInstagramSettings {...props} trialReelAvailable />);
  expect(trialSwitch()).toHaveAttribute("aria-checked", "false");
  expect(screen.getByText("Post as a trial reel")).toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: "Post as a Trial Reel" })).toBeNull();
  view.rerender(<SwelloInstagramSettings {...props} available={false} trialReelAvailable />);
  expect(trialSwitch()).toBeNull();
});

it("turns on through the callback and explains itself, plus the Facebook line when cross-posting", () => {
  const onTrialReelChange = vi.fn();
  const view = render(<SwelloInstagramSettings {...props} value={false} trialReelAvailable onTrialReelChange={onTrialReelChange} />);
  fireEvent.click(trialSwitch()!);
  expect(onTrialReelChange).toHaveBeenLastCalledWith(true);
  view.rerender(<SwelloInstagramSettings {...props} value={false} trialReelAvailable trialReel onTrialReelChange={onTrialReelChange} />);
  expect(screen.getByText("Shown to non-followers first and kept off your profile grid. Up to 10 a day per account.")).toBeInTheDocument();
  view.rerender(<SwelloInstagramSettings {...props} value={true} trialReelAvailable trialReel onTrialReelChange={onTrialReelChange} />);
  expect(screen.getByText(/Also shared to your linked Facebook page\./)).toBeInTheDocument();
});

it("keeps a saved ON visible after eligibility is lost, so it can only be turned off", () => {
  const onTrialReelChange = vi.fn();
  render(<SwelloInstagramSettings {...props} trialReel onTrialReelChange={onTrialReelChange} />);
  expect(trialSwitch()).toBeEnabled();
  expect(screen.getByRole("alert").textContent).toMatch(/hasn't turned on trial reels/);
  fireEvent.click(trialSwitch()!);
  expect(onTrialReelChange).toHaveBeenLastCalledWith(false);
});

it("is read-only once the post is with Boosted posting (Swello cannot change trial_reel)", () => {
  const onTrialReelChange = vi.fn();
  const onChange = vi.fn();
  render(<SwelloInstagramSettings {...props} value={true} onChange={onChange} trialReelAvailable trialReel readOnly onTrialReelChange={onTrialReelChange} />);
  // F5: the Facebook switch is frozen too (a save would 409 POST_TRANSPORT_OWNED).
  const facebook = screen.getByRole("switch", { name: "Also post to Facebook" });
  expect(facebook).toBeDisabled();
  fireEvent.click(facebook);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByTestId("swello-instagram-read-only")).toHaveTextContent("can't change now");
  expect(trialSwitch()).toBeDisabled();
  expect(trialSwitch()).toHaveAttribute("aria-checked", "true");
  fireEvent.click(trialSwitch()!);
  expect(onTrialReelChange).not.toHaveBeenCalled();
});
