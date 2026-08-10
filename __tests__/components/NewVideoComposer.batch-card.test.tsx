// @vitest-environment jsdom
/**
 * The composer's fork has THREE doors, and adding the third must not have
 * moved the other two.
 *
 * Owner, 2026-08: *"a new 'Batch plan vids' card on the /posts/create Post/Plan
 * chooser."*
 *
 * ⚠️ THE REGRESSION THIS FILE IS REALLY ABOUT. Every composer walk test selects
 * its path by the card's ACCESSIBLE NAME (`/Post.*I have the video/`,
 * `/Plan.*I need to plan it/`, `/^Post/`, `/^Plan/`). A third card whose name
 * matched one of those regexes would silently reroute eight existing tests into
 * the batch panel, where they would fail for reasons that have nothing to do
 * with what they assert. So the names are pinned here, from the OTHER
 * direction: the batch card must not answer to any selector the other two use.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => <div data-testid="datetime-picker" />,
}));
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => ({ videoId: "vid-1" })),
  isUploadCancelled: () => false,
}));
vi.mock("@/components/posts/composer/use-premium-rail-gate", () => ({
  usePremiumRailGate: () => ({
    gate: null,
    loading: false,
    failed: false,
    reload: async () => {},
  }),
}));

import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })),
  );
});

function renderComposer() {
  return render(
    <NewVideoComposer campaigns={[]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />,
  );
}

describe("the fork offers Batch plan vids", () => {
  it("renders a third card beside Post and Plan", () => {
    renderComposer();
    expect(
      screen.getByRole("button", { name: /Batch plan vids/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Post.*I have the video/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Plan.*I need to plan it/i }),
    ).toBeInTheDocument();
  });

  it("⛳ does NOT answer to any selector the other two cards use", () => {
    renderComposer();
    // Each of these must match EXACTLY ONE button, or an existing walk test
    // has been silently rerouted.
    for (const selector of [
      /Post.*I have the video/i,
      /Plan.*I need to plan it/i,
      /^Post/,
      /^Plan/,
    ]) {
      expect(
        screen.getAllByRole("button", { name: selector }),
        `"${selector}" now matches more than one card`,
      ).toHaveLength(1);
    }
  });

  it("opens the batch panel, and Back returns to the fork", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Batch plan vids/i }));
    expect(
      await screen.findByRole("heading", { name: /Where are the videos\?/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Back$/ }));
    expect(
      await screen.findByRole("heading", { name: /What are you making\?/i }),
    ).toBeInTheDocument();
  });

  it("the single-post paths still reach their own first screen", async () => {
    // Not a formality: the fork's grid and its cards were both edited.
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    expect(
      await screen.findByRole("heading", { name: /Add your video/i }),
    ).toBeInTheDocument();
  });
});
