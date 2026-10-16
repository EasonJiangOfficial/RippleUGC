// @vitest-environment jsdom
/**
 * B8 on the composer's batch POST path (NewVideoComposer runBatch): a row the
 * posting partner held, refused or did not take is never reported as a plain
 * success, and the results line names each outcome.
 *
 * The mocks below are the same seams components/posts/composer/__tests__/
 * batch-entry-and-organiser.test.tsx uses to walk the real composer.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

const toastError = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: (...a: unknown[]) => toastError(...a),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

let uploadCount = 0;
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => {
    uploadCount += 1;
    return { videoId: `vid-${uploadCount}` };
  }),
  isUploadCancelled: () => false,
}));

const uploadEditAssetFile = vi.fn(async () => ({
  assetId: "a1",
  kind: "VIDEO",
  filename: "f",
  sizeBytes: 1,
}));
vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: (...a: unknown[]) =>
    (uploadEditAssetFile as unknown as (...x: unknown[]) => unknown)(...a),
  deleteEditAsset: vi.fn(),
  isUploadCancelled: () => false,
}));

/** An assigned editor, so the Plan batch is the hand-off shape. */
const access = {
  status: "ready" as const,
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Mia" as string | null,
  label: "Send clips to Mia",
  editors: [{ userId: "u-mia", name: "Mia" }] as {
    userId: string;
    name: string | null;
  }[],
  defaultEditorUserId: "u-mia" as string | null,
  autoEditingEnabled: true,
  remainingPostsToday: null as number | null,
};
vi.mock("@/components/posts/SendClipsAccess", () => ({
  useSendClipsAccess: () => access,
  SendClipsAccessProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
/**
 * ⛔ THE RATE IS A FIXTURE, AND IT IS DELIBERATELY NOT 4.
 *
 * Every credit figure in the UI must be READ from `/api/credits/balance`
 * (`priceCredits("EDIT", 1)`), never typed into a component — two docblocks in
 * this repo said "50 credits" for a month after the rate moved to 30. A test
 * that stubs the real rate cannot tell a read apart from a hardcode, so this
 * stubs a rate the rate table has never used: an assertion on "7 credits"
 * fails the moment somebody types a literal.
 */
const creditBalance = {
  metered: true as boolean,
  plan: "PRO",
  balanceCredits: 40,
  monthlyAllotmentCredits: 60,
  postCostCredits: 0.5,
  editCostCredits: 7,
  accountStatus: "ACTIVE",
  currentCycleKey: "2026-08",
  lowBalance: false,
};
vi.mock("@/components/credits/use-credit-balance", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useCreditBalance: () => ({ balance: creditBalance, refresh: vi.fn() }),
}));

vi.mock("@/components/posts/ClipsHandoffPanel", () => ({
  ClipsHandoffPanel: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="clips-handoff-panel">{children}</div>
  ),
  useHasEditAssets: () => null,
}));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => <button type="button">Send clips</button>,
}));
/**
 * ⛳ A FUNCTIONAL STUB, NOT `() => null`.
 *
 * The reference step is now per video and can BLOCK (a video going to an
 * editor must carry a reference), so a walk has to be able to satisfy it. The
 * real panel fetches three catalogues and is exercised by its own tests; what
 * matters here is the contract the composer depends on — pick-only mode hands
 * back a `PendingReference` and the composer replays it against the real row.
 *
 * The stub records the campaignId it was scoped to, which is how the per-video
 * campaign scoping is asserted without rendering the real tabs.
 */
const pickerScopes: (string | null)[] = [];
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: ({
    open,
    campaignId,
    onPickOnly,
  }: {
    open: boolean;
    campaignId: string | null;
    onPickOnly?: (p: unknown) => void;
  }) => {
    if (!open) return null;
    pickerScopes.push(campaignId);
    return (
      <button
        type="button"
        data-testid="stub-pick-reference"
        onClick={() =>
          onPickOnly?.({
            kind: "catalogue",
            type: "LIBRARY",
            referenceVideoId: `ref-for-${campaignId ?? "none"}`,
            snapshot: { title: `Ref ${campaignId ?? "none"}` },
          })
        }
      >
        Pick this reference
      </button>
    );
  },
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
    minLeadMinutes,
  }: {
    value: string;
    onChange: (v: string) => void;
    triggerAriaLabel?: string;
    minLeadMinutes?: number;
  }) => (
    <input
      type="datetime-local"
      data-testid="datetime-picker"
      data-min-lead-minutes={minLeadMinutes}
      aria-label={triggerAriaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: ({ onChange }: { onChange: (value: unknown) => void }) => <div data-testid="tiktok-settings"><button onClick={() => onChange({ privacyLevel: "INVALID" })}>Clear privacy</button><button onClick={() => onChange({ privacyLevel: "PUBLIC_TO_EVERYONE" })}>Choose public</button></div>,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "PUBLIC_TO_EVERYONE" },
  isTikTokSettingsValid: (value: { privacyLevel: string }) => value.privacyLevel !== "INVALID",
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div data-testid="youtube-settings" />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
  isYouTubeSettingsValid: () => true,
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => <div data-testid="instagram-settings" />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
  shouldShowInstagramSettings: (_platform: string, options: { boosted: boolean }) => !options.boosted,
}));
vi.mock("@/components/posts/VideoCoverPicker", () => ({ VideoCoverPicker: ({ videoId }: { videoId: string }) => <div data-testid={`cover-${videoId}`} /> }));

import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";

const GLOW: ComposerCampaign = {
  id: "camp-glow",
  name: "Glow Skincare",
  defaultHashtags: "#glow",
  connectedAccounts: [
    {
      id: "acc-tiktok",
      platform: "TIKTOK",
      username: "sunnyhaul",
      tokenExpiresAt: null,
    },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;
/** By the n-th POST /api/posts: the fields answered beside `id`. */
let answers: Array<{ status: number; body: Record<string, unknown> }>;

beforeEach(() => {
  vi.clearAllMocks();
  pickerScopes.length = 0;
  uploadCount = 0;
  answers = [];
  let created = 0;
  fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url) === "/api/posts" && init?.method === "POST") {
      const answer = answers[created] ?? { status: 201, body: {} };
      created += 1;
      return new Response(JSON.stringify({ id: `post-${created}`, ...answer.body }), { status: answer.status });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

const advance = () => screen.getByRole("button", { name: /Continue|Schedule|Send/ });

async function postBatch(files: number) {
  const user = userEvent.setup();
  render(<NewVideoComposer campaigns={[GLOW]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: /^Post/ }));
  await user.click(screen.getByRole("button", { name: /^Many at once/ }));
  await user.click(advance()); // videos -> reference
  await user.click(advance()); // reference -> the file step
  fireEvent.change(screen.getByTestId("batch-video-input"), {
    target: { files: Array.from({ length: files }, (_, i) => new File(["x"], `v${i + 1}.mp4`, { type: "video/mp4" })) },
  });
  await waitFor(() => expect(screen.getByTestId(`batch-queue-when-video-${files}`)).toBeTruthy());
  await user.click(advance()); // -> caption
  await user.click(advance()); // -> platforms
  await user.click(advance()); // -> schedule
  await user.click(screen.getByRole("button", { name: new RegExp(`Schedule ${files} videos?`) }));
  await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
  return screen.getByTestId("batch-results-line").textContent;
}

describe("the composer's batch POST results are honest per row", () => {
  it("an all-success batch keeps its own line", async () => {
    expect(await postBatch(2)).toBe("All 2 are in your planner.");
    expect(screen.queryByTestId(/^batch-boosted-/)).toBeNull();
  });

  it("held, refused and not-sent rows are named in the line and on their rows", async () => {
    answers = [
      { status: 201, body: {} },
      { status: 201, body: { held: true, swello: "RECEIPT_PENDING" } },
      { status: 201, body: { swello: "REFUSED", scheduleWarning: "The partner refused this time." } },
    ];
    expect(await postBatch(3)).toBe("1 scheduled, 1 waiting for approval, 1 not taken by the posting partner.");
    const notes = screen.getAllByTestId(/^batch-boosted-/).map(el => el.textContent);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/on hold/i);
    expect(notes[1]).toBe("The partner refused this time.");
  });

  it("an unconfirmed (202) row is not a success", async () => {
    answers = [{ status: 202, body: {} }];
    expect(await postBatch(1)).toBe("1 not confirmed by the posting partner yet.");
  });
});
