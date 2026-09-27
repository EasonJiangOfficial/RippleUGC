// @vitest-environment jsdom
/**
 * THE FIRST-VISIT WELCOME POPUP (owner, 2026-09-16: *"when they get into
 * ripple for the first time, there should be a popup that has this video of
 * course they can exit out of it"*).
 *
 * Close is optimistic: the modal hides on the click and PATCHes afterwards
 * without awaiting. Absent `seen` reads as seen, so a fixture never pops.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WelcomeVideoModal } from "../WelcomeVideoModal";
import type { CreatorWelcomeVideo } from "@/lib/creator/onboarding-roadmap-shared";

const VIDEO: CreatorWelcomeVideo = {
  lessonId: "welcome-1",
  title: "Welcome to Ripple",
  videoUrl: "https://signed.example/welcome.mp4",
  durationSec: 89,
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("WelcomeVideoModal", () => {
  it("opens with the player when seen is false and a video is set", async () => {
    render(<WelcomeVideoModal video={VIDEO} seen={false} />);
    const modal = await screen.findByTestId("welcome-video-modal");
    expect(modal).toBeTruthy();
    const player = screen.getByTestId("welcome-video-player") as HTMLVideoElement;
    expect(player).toHaveAttribute("src", VIDEO.videoUrl);
  });

  it("close fires PATCH and hides immediately, without awaiting the fetch", async () => {
    const user = userEvent.setup();
    render(<WelcomeVideoModal video={VIDEO} seen={false} />);
    await screen.findByTestId("welcome-video-modal");

    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(screen.queryByTestId("welcome-video-modal")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/user/profile",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ welcomeVideoSeen: true }),
      }),
    );
    // The fetch never resolves. If close awaited it, the modal would still be
    // on screen. That is the owner's "of course they can exit out of it".
    expect(fetchMock.mock.results[0]?.value).toBeInstanceOf(Promise);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it('"Got it" dismisses: hides and stamps welcomeVideoSeen', async () => {
    const user = userEvent.setup();
    render(<WelcomeVideoModal video={VIDEO} seen={false} />);
    await screen.findByTestId("welcome-video-modal");

    await user.click(screen.getByRole("button", { name: "Got it" }));

    expect(screen.queryByTestId("welcome-video-modal")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/user/profile",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ welcomeVideoSeen: true }) }),
    );
  });

  it('"Watch later" hides for now WITHOUT stamping, so it returns next visit', async () => {
    const user = userEvent.setup();
    render(<WelcomeVideoModal video={VIDEO} seen={false} />);
    await screen.findByTestId("welcome-video-modal");

    await user.click(screen.getByRole("button", { name: "Watch later" }));

    expect(screen.queryByTestId("welcome-video-modal")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Escape dismisses and stamps, like the X", async () => {
    const user = userEvent.setup();
    render(<WelcomeVideoModal video={VIDEO} seen={false} />);
    await screen.findByTestId("welcome-video-modal");

    await user.keyboard("{Escape}");

    expect(screen.queryByTestId("welcome-video-modal")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("the dialog is named by its visible title", async () => {
    render(<WelcomeVideoModal video={VIDEO} seen={false} />);
    expect(await screen.findByRole("dialog", { name: "Welcome to Ripple" })).toBeTruthy();
  });

  it("seen === true → no modal", () => {
    render(<WelcomeVideoModal video={VIDEO} seen={true} />);
    expect(screen.queryByTestId("welcome-video-modal")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("seen === undefined → no modal (fixtures never pop)", () => {
    render(<WelcomeVideoModal video={VIDEO} seen={undefined} />);
    expect(screen.queryByTestId("welcome-video-modal")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("video null → no modal", () => {
    render(<WelcomeVideoModal video={null} seen={false} />);
    expect(screen.queryByTestId("welcome-video-modal")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
