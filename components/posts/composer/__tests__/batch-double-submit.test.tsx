// @vitest-environment jsdom
/**
 * ⛳ A DOUBLE SUBMIT MUST NOT DOUBLE THE PLANNER ROWS.
 *
 * The retired "Videos I already have" card minted its rows through
 * `POST /api/posts/batch-plan`, which claims `(userId, flow, batchRunId, ref)`
 * in the SAME transaction as the row. The merge onto "Many at once" swapped
 * that for `POST /api/posts/draft` + a PATCH per row, and `draft` mints a row
 * every time it is asked. So the batch lost the one property that made a second
 * press safe.
 *
 * The failure it protects against is concrete: fifty finished cuts, a slow
 * request, a dropped connection, a second press — and dozens of duplicate rows
 * a creator has to delete by hand.
 *
 * ⚠️ THIS FILE TESTS THE PROPERTY, NOT THE BUTTON. An in-flight guard on the
 * control does not survive a dropped connection, so the fake server below is
 * the real contract: `batch-plan` returns the ORIGINAL row for a claim it has
 * already seen, `draft` cannot, and the assertion is the SERVER'S row count.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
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
vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: vi.fn(async () => ({
    assetId: "a1",
    kind: "VIDEO",
    filename: "f",
    sizeBytes: 1,
  })),
  deleteEditAsset: vi.fn(),
  isUploadCancelled: () => false,
}));

const access = {
  status: "ready" as const,
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Mia",
  label: "Send clips to Mia",
  editors: [],
  defaultEditorUserId: null,
  autoEditingEnabled: true,
  remainingPostsToday: null as number | null,
};
vi.mock("@/components/posts/SendClipsAccess", () => ({
  useSendClipsAccess: () => access,
  SendClipsAccessProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
vi.mock("@/components/posts/ClipsHandoffPanel", () => ({
  ClipsHandoffPanel: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  useHasEditAssets: () => null,
}));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => <button type="button">Send clips</button>,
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
  TikTokPostSettings: () => <div />,
  DEFAULT_TIKTOK_SETTINGS: { privacyLevel: "PUBLIC_TO_EVERYONE" },
  isTikTokSettingsValid: () => true,
}));
vi.mock("@/components/posts/YouTubePostSettings", () => ({
  YouTubePostSettings: () => <div />,
  DEFAULT_YOUTUBE_SETTINGS: { title: "" },
  isYouTubeSettingsValid: () => true,
}));
vi.mock("@/components/posts/InstagramPostSettings", () => ({
  InstagramPostSettings: () => <div />,
  DEFAULT_INSTAGRAM_SETTINGS: {},
}));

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

// ═══════════════════════════════════════════════════════════════════════════
// THE FAKE SERVER — the two routes' REAL idempotency contract, and nothing else
// ═══════════════════════════════════════════════════════════════════════════

/** Every planner row this "server" has ever minted. The whole assertion. */
let rows: string[];
/** `${batchRunId} ${ref}` → postId. What `batch-plan` claims. */
let claims: Map<string, string>;
/**
 * ⛳ ITEMS ARE NAMED BY THEIR PLACE IN THE BATCH, NOT BY THEIR REF.
 * `nextStagedRef()` mints `batch-<clock>-<seq>` from a module-level counter, so
 * a literal ref here would be a different string in every file that ran before
 * this one. Position is the stable name.
 */
let refOrder: string[];
/** 1-based positions whose FIRST row-creating request commits, then drops. */
let dropResponseAt: Set<number>;
/** 1-based positions answered 429 once (nothing committed). */
let rateLimitAt: Set<number>;
let seen: Set<string>;

/** The item's 1-based place in the batch, assigned the first time it is seen. */
function positionOf(ref: string): number {
  if (!refOrder.includes(ref)) refOrder.push(ref);
  return refOrder.indexOf(ref) + 1;
}

function mintRow(): string {
  const id = `post-${rows.length + 1}`;
  rows.push(id);
  return id;
}

/** A committed request whose response never arrives. */
class Dropped extends Error {}

function fakeFetch(url: unknown, init?: RequestInit) {
  const target = String(url);
  const body = init?.body ? JSON.parse(String(init.body)) : {};

  const ok = (json: unknown, status = 200) =>
    Promise.resolve({
      ok: true,
      status,
      json: async () => json,
      text: async () => JSON.stringify(json),
    } as unknown as Response);

  if (target === "/api/posts/batch-plan") {
    const runId: string = body.batchRunId;
    // The route REQUIRES it; a client that forgets is a 400, not a silent
    // downgrade to a weaker identity.
    if (!runId) {
      return Promise.resolve({
        ok: false,
        status: 400,
        json: async () => ({ error: { batchRunId: ["Required"] } }),
        text: async () => "",
      } as unknown as Response);
    }
    const items: { ref: string }[] = body.items ?? [];
    const first = items[0]?.ref;
    const at = first ? positionOf(first) : 0;
    if (rateLimitAt.has(at) && !seen.has(`rl:${at}`)) {
      seen.add(`rl:${at}`);
      return Promise.resolve({
        ok: false,
        status: 429,
        json: async () => ({ error: "Too many batches." }),
        text: async () => "",
      } as unknown as Response);
    }
    const outcomes = items.map((item) => {
      const key = `${runId} ${item.ref}`;
      const claimed = claims.get(key);
      if (claimed !== undefined) {
        return { ref: item.ref, status: "planned", postId: claimed, replayed: true };
      }
      const id = mintRow();
      claims.set(key, id);
      return { ref: item.ref, status: "planned", postId: id };
    });
    if (dropResponseAt.has(at) && !seen.has(`drop:${at}`)) {
      seen.add(`drop:${at}`);
      return Promise.reject(new Dropped("network"));
    }
    return ok({ outcomes }, 201);
  }

  if (target === "/api/posts/draft") {
    // No claim of any kind. This is the regression under test.
    const id = mintRow();
    return ok({ id }, 201);
  }

  if (target === "/api/posts") return ok({ id: mintRow() }, 201);
  return ok({ ok: true });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  uploadCount = 0;
  rows = [];
  claims = new Map();
  refOrder = [];
  dropResponseAt = new Set();
  rateLimitAt = new Set();
  seen = new Set();
  access.allowed = true;
  access.hasAssignedEditor = true;
  access.editorName = "Mia";
  access.remainingPostsToday = null;
  fetchMock = vi.fn(fakeFetch);
  vi.stubGlobal("fetch", fetchMock);
});

function renderComposer() {
  return render(
    <NewVideoComposer
      campaigns={[GLOW]}
      onCreated={vi.fn()}
      onConnectAccounts={vi.fn()}
    />,
  );
}

const advance = () =>
  screen.getByRole("button", { name: /Continue|Schedule|Send/ });
const videoFile = (name: string) =>
  new File(["x"], name, { type: "video/mp4" });

/**
 * Plan → Many at once → a second planned video → submit.
 *
 * ⚠️ RETARGETED 2026-08-23. The auto-editing toggle that used to select this
 * body is gone: the material step split into `clips` and `finished`, so the
 * step you stand on says which kind of material you are adding. The idempotency
 * this file exists for is untouched by that — the claim is still
 * `(userId, flow, batchRunId, ref)` written in the row's own transaction.
 */
async function stageTwoFinishedVideos(
  user: ReturnType<typeof userEvent.setup>,
) {
  renderComposer();
  await user.click(screen.getByRole("button", { name: /^Plan/ }));
  await user.click(screen.getByRole("button", { name: /^Many at once/ }));
  // ⛳ THE LIST IS ITS OWN STEP NOW. The batch opens holding one video and
  // "+ New video" grows it — no count question, no campaign step.
  await user.click(screen.getByTestId("composer-videos-add"));
  await user.click(advance()); // videos → clips
  await user.click(advance()); // clips → reference (nothing goes to an editor)
  await user.click(advance()); // reference → caption
  await user.click(advance()); // caption → platforms
  await user.click(advance()); // platforms → schedule
  await user.click(advance()); // submit
  await waitFor(() =>
    expect(screen.getByTestId("batch-results")).toBeTruthy(),
  );
}

// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ a second press cannot double the planner rows", () => {
  it("mints its rows through the route that carries the claim", async () => {
    const user = userEvent.setup();
    await stageTwoFinishedVideos(user);

    expect(rows).toHaveLength(2);
    // The draft route has no idempotency key, so a batch must never use it.
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]) === "/api/posts/draft"),
    ).toHaveLength(0);
    const planCalls = fetchMock.mock.calls.filter(
      (c) => String(c[0]) === "/api/posts/batch-plan",
    );
    expect(planCalls).toHaveLength(2);
    // One run, ONE batchRunId, and a stable per-item ref under it.
    const runIds = new Set(
      planCalls.map((c) => JSON.parse(String((c[1] as RequestInit).body)).batchRunId),
    );
    expect(runIds.size).toBe(1);
    expect([...runIds][0]).toBeTruthy();
  });

  /**
   * ⛳ THE PROPERTY. Item one's row COMMITS and its response is lost; item two
   * is rate limited and committed nothing. The results screen offers a retry,
   * the creator takes it, and BOTH items are sent again — so the committed one
   * is submitted twice.
   *
   * Two rows exist. Two rows must still exist.
   */
  it("a committed row whose response was lost is not minted a second time", async () => {
    dropResponseAt.add(1);
    rateLimitAt.add(2);

    const user = userEvent.setup();
    await stageTwoFinishedVideos(user);

    // One row landed and was lost, one never landed at all.
    expect(rows).toHaveLength(1);

    const retry = screen.getByTestId("batch-results-retry");
    await user.click(retry);
    await waitFor(() =>
      expect(screen.getByTestId("batch-results-line").textContent).toContain(
        "2",
      ),
    );

    // ⛳ THE ASSERTION. Item two's row is new; item one's is a REPLAY of the
    // row its dropped attempt already committed. Three rows here means the
    // creator is deleting duplicates by hand.
    expect(rows).toHaveLength(2);
  });

  /**
   * The composer's retry must re-run exactly what the button COUNTED. It said
   * "Try the N that failed again"; sending N+1 is both a lie on screen and,
   * without the claim above, a duplicate.
   */
  it("the retry re-runs only the refs the button counted", async () => {
    rateLimitAt.add(1);
    dropResponseAt.add(2);

    const user = userEvent.setup();
    await stageTwoFinishedVideos(user);
    // One committed-but-unreported row; the rate-limited one committed nothing.
    expect(rows).toHaveLength(1);
    // ⚠️ `UNKNOWN_COMMIT` is not in `RETRYABLE_HANDOFF_FAILURE_CODES`, so the
    // button counts ONE, and the composer must send exactly that one.
    expect(screen.getByTestId("batch-results-retry").textContent).toContain(
      "Try the 1 that failed again",
    );

    fetchMock.mockClear();
    await user.click(screen.getByTestId("batch-results-retry"));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          (c) => String(c[0]) === "/api/posts/batch-plan",
        ),
      ).toHaveLength(1),
    );
    expect(rows).toHaveLength(2);
  });
});
