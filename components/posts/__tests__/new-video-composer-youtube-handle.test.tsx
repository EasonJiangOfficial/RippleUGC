// @vitest-environment jsdom
/**
 * The composer's "Where should it post?" step renders a stored YouTube handle
 * with exactly ONE "@".
 *
 * THIS IS THE SURFACE FROM THE OWNER'S 2026-08-20 SCREENSHOT: the account
 * picker on the platforms step, showing "@@writingwitheason". YouTube's own
 * handle format INCLUDES the "@", so 5 of 120 live YOUTUBE ConnectedAccount
 * rows store "@name" while INSTAGRAM / TIKTOK / FACEBOOK store bare names, and
 * `PlatformsStep` prepended "@" unconditionally.
 *
 * It has to be a RENDER test. `PlatformsStep` is not exported, and the
 * helper's own unit tests (lib/__tests__/platform-display.test.ts) cannot see
 * a surface that still concatenates its own "@".
 *
 * Harness lifted from new-video-composer-platform-gate.test.tsx, trimmed to
 * what reaching the platforms step needs.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const hoisted = vi.hoisted(() => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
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

vi.mock("@/lib/toast-context", () => ({ useToast: () => hoisted.toast }));

vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));

vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (v: string) => void;
  }) => (
    <input
      aria-label="Schedule"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

// Settings panels are stubbed to EMPTY nodes on purpose: they take their own
// `username` prop and would otherwise contribute their own "@" to the tree,
// which is exactly what this file measures.
vi.mock("@/components/posts/YouTubePostSettings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/posts/YouTubePostSettings")>();
  return { ...actual, YouTubePostSettings: () => <div data-testid="youtube-settings" /> };
});
vi.mock("@/components/posts/TikTokPostSettings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/posts/TikTokPostSettings")>();
  return { ...actual, TikTokPostSettings: () => <div data-testid="tiktok-settings" /> };
});
vi.mock("@/components/posts/InstagramPostSettings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/posts/InstagramPostSettings")>();
  return { ...actual, InstagramPostSettings: () => <div data-testid="instagram-settings" /> };
});

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

/** One YouTube row stored WITH the "@", one stored bare — both live shapes. */
const CAMPAIGN: ComposerCampaign = {
  id: "camp-1",
  name: "Glow Skincare",
  defaultHashtags: null,
  connectedAccounts: [
    {
      id: "acc-yt-at",
      platform: "YOUTUBE",
      username: "@writingwitheason",
      tokenExpiresAt: null,
    },
    {
      id: "acc-yt-bare",
      platform: "YOUTUBE",
      username: "easonshorts",
      tokenExpiresAt: null,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ id: "draft-1" }),
    text: async () => JSON.stringify({ id: "draft-1" }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

const heading = () =>
  screen.getByRole("heading", { level: 2 }).textContent?.trim();
const advanceButton = () =>
  screen.getByRole("button", { name: /Continue|Schedule it/ });

/** Plan path, single campaign: reference → caption → platforms. */
async function toPlatforms(user: ReturnType<typeof userEvent.setup>) {
  const view = render(
    <NewVideoComposer
      campaigns={[CAMPAIGN]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: /^Plan/ }));
  await user.click(advanceButton()); // reference → caption
  await user.click(advanceButton()); // caption → platforms
  expect(heading()).toBe("Where should it post?");
  return view;
}

describe("the account picker renders a YouTube handle with one @", () => {
  it("does not double the @ on a handle stored as @name", async () => {
    const user = userEvent.setup();
    const { container } = await toPlatforms(user);

    expect(screen.getByText("@writingwitheason")).toBeTruthy();
    expect(container.textContent ?? "").not.toContain("@@");
  });

  it("still adds the @ to a handle stored bare", async () => {
    const user = userEvent.setup();
    await toPlatforms(user);

    expect(screen.getByText("@easonshorts")).toBeTruthy();
  });

  it("keeps the account selectable by its rendered handle", async () => {
    // The row is a button labelled by the handle; a doubled "@" would also
    // break every accessible name that quotes it.
    const user = userEvent.setup();
    await toPlatforms(user);

    expect(
      screen.getByRole("button", { name: /@writingwitheason/ }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /@@writingwitheason/ }),
    ).toBeNull();
  });
});
