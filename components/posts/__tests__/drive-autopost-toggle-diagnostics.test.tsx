// @vitest-environment jsdom
/**
 * The Drive auto-post pause/resume toggle — the 2026-08 production bug.
 *
 * WHAT HAPPENED
 *   A user opened "Your accounts" → Drive → Schedule Settings, pressed
 *   "Resume", and got a red toast reading exactly "Failed to update status."
 *   Nothing else. The handler was:
 *
 *     if (!res.ok) throw new Error("Failed to update");
 *     ...
 *     } catch { toast.error("Failed to update status."); }
 *
 *   The PATCH endpoint has TEN refusal paths — a 403 plan gate, three 404s, two
 *   400s, three 422s, a 409 — and a dropped connection makes eleven. All eleven
 *   produced those same six words, with no console line and no status code, so
 *   neither the user nor the owner could say which one fired.
 *
 * WHAT THESE CASES PIN
 *   1. Each failure CLASS produces a DIFFERENT toast, carrying the server's own
 *      sentence and the HTTP status.
 *   2. Each failure also writes one structured console line with the raw body.
 *   3. Resume is not OFFERED when the saved row has no folder — the one refusal
 *      the client can predict, and the leading candidate for what this user hit.
 *      An always-failing button is worse than an absent one, so it is disabled
 *      AND the reason is on screen.
 *   4. Pause is never blocked: deactivating is the escape hatch out of the
 *      corrupt `folderId:"" / isActive:true` shape.
 *
 * HONEST LIMIT: jsdom does no layout and there is no dev server here, so this
 * proves the MECHANISM (which string reaches toast.error, which button carries
 * `disabled`), not the pixels. The panel's appearance still needs a screenshot.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { DriveAutoPostSettings, driveWatchHasNoUsableFolder } from "@/components/posts/DriveAutoPostSettings";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial, animate, exit, transition, whileTap, whileHover,
            variants, layout, layoutId, ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: toastSuccess,
    error: toastError,
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: vi.fn(() => ({ mode: "popup", window: null })),
}));
// Heavy per-platform panels are not under test here.
vi.mock("@/components/posts/TikTokPostSettings", () => ({
  TikTokPostSettings: () => null,
  DEFAULT_TIKTOK_SETTINGS: {
    privacyLevel: "PUBLIC_TO_EVERYONE",
    privacyLevelOptions: [],
    allowComment: true,
    allowDuet: false,
    allowStitch: false,
    disclosureEnabled: false,
    isBrandOrganic: false,
    isBrandedContent: false,
  },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => null,
  DEFAULT_YOUTUBE_SETTINGS: { title: "", privacy: "public", categoryId: "22", madeForKids: null },
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => null,
  DEFAULT_INSTAGRAM_SETTINGS: { trialReel: false, trialReelType: "manual" },
}));
vi.mock("@/components/posts/DriveUploaderInstructions", () => ({
  DriveUploaderInstructions: () => null,
}));
vi.mock("@/components/posts/DriveReadyFolderField", () => ({
  DriveReadyFolderField: () => null,
}));

const CAMPAIGN_ID = "camp-1";

/** A saved, fully-configured watch folder — the happy shape. */
function watchConfig(overrides: Record<string, unknown> = {}) {
  return {
    id: "wf-1",
    campaignId: CAMPAIGN_ID,
    folderId: "legit-folder-id",
    folderName: "Client Videos",
    rawFolderId: null,
    rawFolderName: null,
    readyFolderId: null,
    readyFolderName: null,
    lastCheckedAt: null,
    isActive: false,
    scheduleInterval: null,
    scheduleStartTime: null,
    customTimes: null,
    timezone: "Europe/London",
    autoApprove: true,
    postToAccountIds: ["acct-tiktok"],
    driveConnected: true,
    tiktokPrivacyLevel: null,
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: false,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    youtubePrivacy: null,
    youtubeCategoryId: null,
    youtubeMadeForKids: null,
    igTrialReelType: null,
    ...overrides,
  };
}

const CAMPAIGNS = [
  {
    id: CAMPAIGN_ID,
    name: "Mohammed Studies",
    // ⛳ THE DEAL HAS DEFAULT HASHTAGS. Since 2026-09-02 the panel refuses to
    // connect or re-save a folder whose deal has none (owner: *"if that's not
    // set it should just force you to set them"*), so a fixture without them
    // would be exercising the refusal rather than the behaviour under test.
    // The gate itself is covered by drive-default-hashtags-required.test.tsx.
    defaultHashtags: "#ugc",
    color: null,
    dailyVideos: 1,
    connectedAccounts: [
      {
        id: "acct-tiktok",
        platform: "TIKTOK",
        username: "mohammedstudies",
        tokenExpiresAt: null,
        provider: null,
      },
    ],
    brandId: null,
    brand: null,
  },
];

let patchResponder: () => Promise<Response> | Response;
let consoleError: ReturnType<typeof vi.spyOn>;

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Wire global.fetch for the three GETs the panel makes, plus the PATCH. */
function wireFetch(config: ReturnType<typeof watchConfig> | null) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/user/plan") {
      // ⛳ `softwareFeaturesAvailable` IS THE FIELD THE PANEL READS. It moved
      // off `isPro || trial.isTrialing`, then off `proFeaturesAvailable`
      // (2026-08-15, when Drive import became a feature of every SOLD tier).
      // A stub that answers only `isPro` leaves the component's `isPro` false,
      // which renders the READ-ONLY trial view — every reconfiguration control
      // this file is about is withheld there, so the panel never appears.
      return jsonRes(200, {
        isPro: true,
        softwareFeaturesAvailable: true,
        trial: { isTrialing: false },
      });
    }
    if (url === "/api/campaigns") return jsonRes(200, CAMPAIGNS);
    if (url.endsWith("/drive-watch") && method === "GET") {
      return jsonRes(200, config);
    }
    if (url.endsWith("/drive-watch") && method === "PATCH") {
      return patchResponder();
    }
    return jsonRes(404, { error: `unrouted ${method} ${url}` });
  }) as unknown as typeof fetch;
}

/**
 * ⛳ RE-EXPRESSED 2026-09-02, NOT WEAKENED. Owner: *"the selector shouldnt be a
 * default selector, use the same selector components as the posting flow ...
 * it should have the icon of the ugc deal, name, color stripe, boosted
 * status"*. The deal picker was a native `<select>`, so these helpers drove it
 * with `fireEvent.change`. It is a Radix `Select` mounting `DealOptionRow` now
 * — the trigger is a `button role="combobox"` and the options only exist once
 * it is open. The fact asserted is unchanged (this panel is showing THIS
 * deal); only the way the control is operated has changed, because the control
 * changed. Driven exactly as the batch composer's own deal dropdown is
 * (components/posts/composer/__tests__/batch-entry-and-organiser.test.tsx).
 */
/** Mount, pick the campaign, and wait for the toggle to appear. */
async function openPanel(config: ReturnType<typeof watchConfig> | null) {
  wireFetch(config);
  render(<DriveAutoPostSettings />);
  fireEvent.click(await screen.findByTestId("drive-campaign-select"));
  fireEvent.click(await screen.findByRole("option", { name: /Mohammed Studies/ }));
  return waitFor(() =>
    screen.getByRole("button", { name: config?.isActive ? /Pause/ : /Resume/ }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  patchResponder = () => jsonRes(200, watchConfig({ isActive: true }));
});

afterEach(() => {
  consoleError.mockRestore();
  cleanup();
});

/** The console line this component now emits for every failed Drive request. */
function toggleLog(): string | null {
  const line = (consoleError.mock.calls as unknown[][])
    .map((c) => String(c[0]))
    .find((l: string) => l.includes("[DriveAutoPost toggle]"));
  return line ?? null;
}

// Every failure class the toggle can meet, and what the user must now be told.
// The old code answered all of these with "Failed to update status."
const FAILURE_CLASSES = [
  {
    name: "plan gate (403) — the user is not entitled to Drive at all",
    respond: () => jsonRes(403, { error: "This is a Pro feature. Upgrade to access it." }),
    expect: /Pro feature/,
    status: "HTTP 403",
    kind: "kind=not-entitled",
  },
  {
    name: "read-only View-as session (403 with a code)",
    respond: () =>
      jsonRes(403, {
        error: "Read-only session: action blocked while viewing as a member",
        code: "read_only_session",
      }),
    expect: /Read-only session/,
    status: "HTTP 403",
    kind: "kind=not-entitled",
  },
  {
    name: "ownership / org-root miss (404)",
    respond: () => jsonRes(404, { error: "Campaign not found", code: "campaign_not_found" }),
    expect: /Campaign not found/,
    status: "HTTP 404",
    kind: "kind=not-found",
  },
  {
    name: "the watch row is gone (404)",
    respond: () =>
      jsonRes(404, {
        error: "No Drive watch folder configured for this campaign",
        code: "watch_folder_missing",
      }),
    expect: /No Drive watch folder configured/,
    status: "HTTP 404",
    kind: "kind=not-found",
  },
  {
    name: "validation refusal (400) — the folder-less activation guard",
    respond: () =>
      jsonRes(400, {
        error:
          "Cannot activate auto-import: no Drive folder has been selected for this campaign yet. Set folderId (or readyFolderId) before activating.",
        code: "folder_not_selected",
      }),
    expect: /no Drive folder has been selected/,
    status: "HTTP 400",
    kind: "kind=refused",
  },
  {
    name: "stored READY folder aliases the main folder (422, field error)",
    respond: () =>
      jsonRes(422, {
        error: "Drive folder validation failed",
        fieldErrors: {
          readyFolderId: {
            code: "READY_ALIASES_MAIN",
            message: "The READY folder must be different from the main folder",
          },
        },
        code: "drive_folder_invalid",
      }),
    expect: /READY folder must be different/,
    status: "HTTP 422",
    kind: "kind=refused",
  },
  {
    name: "credential swap mid-write (409)",
    respond: () =>
      jsonRes(409, {
        error: "Drive account changed during save, please retry",
        code: "drive_credentials_changed",
      }),
    expect: /Drive account changed during save/,
    status: "HTTP 409",
    kind: "kind=refused",
  },
  {
    name: "an uncaught server throw — Next's bodyless/HTML 500",
    respond: () => new Response("<!DOCTYPE html><h1>Internal Server Error</h1>", { status: 500 }),
    expect: /something broke on our end/i,
    status: "HTTP 500",
    kind: "kind=server",
  },
] as const;

describe("every PATCH refusal reaches the user as its own explanation", () => {
  it.each(FAILURE_CLASSES)("$name", async ({ respond, expect: pattern, status, kind }) => {
    patchResponder = respond;
    const button = await openPanel(watchConfig({ isActive: false }));

    fireEvent.click(button);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const message = toastError.mock.calls[0][0] as string;

    // The user is told WHAT they were doing, WHY it failed, and the status.
    expect(message).toMatch(/^Couldn't resume auto-post: /);
    expect(message).toMatch(pattern);
    expect(message).toContain(status);
    expect(message).not.toBe("Failed to update status.");

    // ...and the console names the class, for the cases where the copy is generic.
    expect(toggleLog()).toContain(kind);
  });

  it("a dropped connection is NOT reported as a server refusal", async () => {
    patchResponder = () => Promise.reject(new TypeError("Failed to fetch"));
    const button = await openPanel(watchConfig({ isActive: false }));

    fireEvent.click(button);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const message = toastError.mock.calls[0][0] as string;
    expect(message).toMatch(/could not reach the server/i);
    // No status exists, so none is invented.
    expect(message).not.toMatch(/HTTP/);
    expect(toggleLog()).toContain("kind=network");
    expect(toggleLog()).toContain("status=none");
  });

  it("no two failure classes produce the same toast", async () => {
    const seen = new Set<string>();
    for (const failure of FAILURE_CLASSES) {
      toastError.mockClear();
      patchResponder = failure.respond;
      const button = await openPanel(watchConfig({ isActive: false }));
      fireEvent.click(button);
      await waitFor(() => expect(toastError).toHaveBeenCalled());
      seen.add(toastError.mock.calls[0][0] as string);
      cleanup();
    }
    expect(seen.size).toBe(FAILURE_CLASSES.length);
  });

  it("says 'pause' — not 'resume' — when the failing press was a Pause", async () => {
    patchResponder = () => jsonRes(403, { error: "This is a Pro feature. Upgrade to access it." });
    const button = await openPanel(watchConfig({ isActive: true }));

    fireEvent.click(button);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError.mock.calls[0][0]).toMatch(/^Couldn't pause auto-post: /);
  });

  it("a successful resume still just says so", async () => {
    patchResponder = () => jsonRes(200, watchConfig({ isActive: true }));
    const button = await openPanel(watchConfig({ isActive: false }));

    fireEvent.click(button);

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Auto-post resumed."));
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("Resume is not offered when it cannot possibly succeed", () => {
  /** The OAuth stub row: connected to Drive, no folder ever picked. */
  const stubRow = watchConfig({
    folderId: "",
    folderName: "",
    isActive: false,
    rawFolderId: null,
    readyFolderId: null,
  });

  it("the OAuth stub row (folderId '') disables Resume and says why", async () => {
    const button = await openPanel(stubRow);

    expect(button).toBeDisabled();
    expect(
      screen.getByText(/no Drive folder is saved for this UGC deal/i),
    ).toBeInTheDocument();
  });

  it("no PATCH is sent for a click on the blocked Resume", async () => {
    await openPanel(stubRow);
    const patchCalls = () =>
      (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => (c[1] as RequestInit | undefined)?.method === "PATCH",
      );
    const before = patchCalls().length;

    fireEvent.click(screen.getByRole("button", { name: /Resume/ }));

    expect(patchCalls().length).toBe(before);
  });

  it("PAUSE is never blocked — deactivating a folder-less row is the escape hatch", async () => {
    patchResponder = () => jsonRes(200, watchConfig({ folderId: "", isActive: false }));
    const button = await openPanel(watchConfig({ folderId: "", isActive: true }));

    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Auto-post paused."));
  });

  it("a configured row keeps a working Resume — no false positive", async () => {
    const button = await openPanel(watchConfig({ isActive: false }));
    expect(button).not.toBeDisabled();
    expect(
      screen.queryByText(/no Drive folder is saved for this UGC deal/i),
    ).not.toBeInTheDocument();
  });
});

describe("driveWatchHasNoUsableFolder mirrors the server's BOUNDARY predicate", () => {
  it("blank folderId with no RAW/READY is unusable", () => {
    expect(
      driveWatchHasNoUsableFolder({ folderId: "", rawFolderId: null, readyFolderId: null }),
    ).toBe(true);
  });

  it("whitespace-only folderId is unusable too (the server trims)", () => {
    expect(
      driveWatchHasNoUsableFolder({ folderId: "   ", rawFolderId: null, readyFolderId: null }),
    ).toBe(true);
  });

  it("a READY folder covers a blank legacy folderId — the ULTRA two-folder shape", () => {
    expect(
      driveWatchHasNoUsableFolder({
        folderId: "",
        rawFolderId: "raw-id",
        readyFolderId: "ready-id",
      }),
    ).toBe(false);
  });

  it("a real folderId is usable", () => {
    expect(
      driveWatchHasNoUsableFolder({ folderId: "abc", rawFolderId: null, readyFolderId: null }),
    ).toBe(false);
  });

  it("no config at all is not 'unusable' — there is no toggle to gate", () => {
    expect(driveWatchHasNoUsableFolder(null)).toBe(false);
  });
});
