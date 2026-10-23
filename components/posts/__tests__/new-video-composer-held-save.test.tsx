// @vitest-environment jsdom
/**
 * NewVideoComposer: the toast after "Schedule it" (B8).
 *
 * A Boosted save answers with `held` / `swello` / `scheduleWarning`. The
 * composer used to read none of them and always said "Scheduled. Ripple will
 * post it for you."
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { toastMock } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            whileHover,
            variants,
            layout,
            layoutId,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ ...toastMock, dismiss: vi.fn() }),
}));

const uploadVideoFile = vi.fn(async () => ({ videoId: "vid-1" }));
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: (...args: unknown[]) =>
    (uploadVideoFile as unknown as (...a: unknown[]) => unknown)(...args),
  isUploadCancelled: () => false,
}));

// Heavy children the step order does not depend on.
vi.mock("@/components/posts/VideoCoverPicker", () => ({
  VideoCoverPicker: () => <div data-testid="video-cover-picker" />,
}));
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  /**
   * ⛳ A FUNCTIONAL STUB, NOT `() => null`.
   *
   * The per-video schedule rows use the real `DateTimePicker` now (owner:
   * *"use the already availble calendar component for individual
   * scheduling"*), so a stub that renders nothing would delete the only
   * control those tests drive. This renders the one thing the composer
   * depends on — a labelled control that reports a value — and the picker's
   * own behaviour is covered by its own tests.
   */
  DateTimePicker: ({
    value,
    onChange,
    triggerAriaLabel,
  }: {
    value: string;
    onChange: (v: string) => void;
    triggerAriaLabel?: string;
  }) => (
    <input
      type="datetime-local"
      data-testid="datetime-picker"
      aria-label={triggerAriaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => <div data-testid="tiktok-settings" />,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "" },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div data-testid="youtube-settings" />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
}));
vi.mock("@/components/posts/InstagramPostSettings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/posts/InstagramPostSettings")>(),
  InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
}));


import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

const GLOW: ComposerCampaign = {
  id: "camp-glow",
  name: "Glow Skincare",
  defaultHashtags: "#glowskincare #grwm",
  connectedAccounts: [{ id: "acc-tiktok", platform: "TIKTOK", username: "sunnyhaul", tokenExpiresAt: null }],
};

let finalize: { status: number; body: unknown } = { status: 200, body: {} };

beforeEach(() => {
  vi.clearAllMocks();
  finalize = { status: 200, body: {} };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const url = String(input);
      if (method === "PATCH" && url.includes("/api/posts/draft-1") && typeof init?.body === "string" && init.body.includes("postToAccountIds")) {
        return new Response(JSON.stringify(finalize.body), { status: finalize.status });
      }
      return new Response(JSON.stringify({ id: "draft-1" }), { status: 200 });
    }),
  );
});

const stepHeading = () => screen.getByRole("heading", { level: 2 }).textContent?.trim();
const continueButton = () => screen.getByRole("button", { name: /Continue|Schedule it/ });

async function scheduleIt() {
  const user = userEvent.setup();
  const onCreated = vi.fn();
  const { container } = render(<NewVideoComposer campaigns={[GLOW]} onCreated={onCreated} onConnectAccounts={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: /^Post/ }));
  await user.click(screen.getByRole("button", { name: /^Just one/ }));
  for (let i = 0; i < 4 && stepHeading() !== "Add your video"; i++) await user.click(continueButton());
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(["x"], "clip.mp4", { type: "video/mp4" })] } });
  await waitFor(() => expect(continueButton().hasAttribute("disabled")).toBe(false));
  for (let i = 0; i < 8 && screen.queryByRole("button", { name: "Schedule it" }) === null; i++) {
    await user.click(continueButton());
  }
  await user.click(screen.getByRole("button", { name: "Schedule it" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalled());
  return stepHeading;
}

describe("the composer toast after Schedule it", () => {
  it("an ordinary save still says Scheduled", async () => {
    await scheduleIt();
    expect(toastMock.success).toHaveBeenCalledWith("Scheduled. Ripple will post it for you.");
  });

  it("a HELD Boosted save says it is on hold, not Scheduled", async () => {
    finalize = { status: 200, body: { id: "draft-1", held: true, swello: "RECEIPT_PENDING" } };
    await scheduleIt();
    expect(toastMock.info).toHaveBeenCalledTimes(1);
    expect(toastMock.info.mock.calls[0][0]).toMatch(/on hold/i);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a BLOCKED save shows the server's sentence as a warning", async () => {
    finalize = { status: 200, body: { id: "draft-1", held: false, swello: "BLOCKED", scheduleWarning: "Your change was saved, but it is not confirmed with the posting partner yet. Add credits." } };
    await scheduleIt();
    expect(toastMock.warning).toHaveBeenCalledWith(expect.stringContaining("not confirmed with the posting partner yet"));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a REFUSED save is a warning, never Scheduled", async () => {
    finalize = { status: 200, body: { id: "draft-1", swello: "REFUSED", scheduleWarning: "The posting partner did not accept that video." } };
    await scheduleIt();
    expect(toastMock.warning).toHaveBeenCalledWith("The posting partner did not accept that video.");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a save Swello took but has not confirmed is info", async () => {
    finalize = { status: 200, body: { id: "draft-1", held: false, swello: "RECEIPT_PENDING" } };
    await scheduleIt();
    expect(toastMock.info).toHaveBeenCalledTimes(1);
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
