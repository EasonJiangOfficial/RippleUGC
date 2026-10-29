// @vitest-environment jsdom
/**
 * THE CAPTION, PROVEN AGAINST A REAL DATABASE.
 *
 * `batch-entry-and-organiser.test.tsx` proves the composer SENDS the caption
 * PATCH after a clip upload fails. This file proves the thing the creator
 * actually cares about: that `ScheduledPost.description` holds their words
 * afterwards. It renders the SAME component, but every `PATCH /api/posts/[id]`
 * is applied to a real row in a real Postgres with the same write the route
 * performs (`...(description !== undefined ? { description } : {})`), and then
 * reads the column back.
 *
 * ⚠️ OPT-IN. Gated on `CAPTION_DB_PROOF=1` so the default `npx vitest run`
 * never touches a database and stays the ~65s suite it is. Run it with:
 *
 *   CAPTION_DB_PROOF=1 \
 *   CAPTION_DB_PROOF_URL=postgresql://postgres:ripplelocal@localhost:5434/ripple_live_copy \
 *   NODE_OPTIONS=--no-experimental-webstorage \
 *   npx vitest run components/posts/composer/__tests__/batch-caption-db-proof.test.tsx
 *
 * ⚠️ NEVER point this at `.env.local` (production, read-only) or at
 * `ripple_dev` (the V2 database). The URL is REQUIRED and explicit for exactly
 * that reason — there is no default and no fallback to `DATABASE_URL`.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { pickOption } from "@/__tests__/helpers/select-field";
import userEvent from "@testing-library/user-event";
import { PrismaClient } from "@prisma/client";

const ENABLED = process.env.CAPTION_DB_PROOF === "1";
const URL_ = process.env.CAPTION_DB_PROOF_URL ?? "";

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
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(), error: vi.fn(), warning: vi.fn(),
    info: vi.fn(), dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => ({ videoId: "vid-1" })),
  isUploadCancelled: () => false,
}));
const uploadEditAssetFile = vi.fn(async () => ({
  assetId: "a1", kind: "VIDEO", filename: "f", sizeBytes: 1,
}));
vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: (...a: unknown[]) =>
    (uploadEditAssetFile as unknown as (...x: unknown[]) => unknown)(...a),
  deleteEditAsset: vi.fn(),
  isUploadCancelled: () => false,
}));
const access = {
  status: "ready" as const,
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Mia",
  label: "Send clips to Mia",
  editors: [{ userId: "u-mia", name: "Mia" }],
  defaultEditorUserId: "u-mia" as string | null,
  autoEditingEnabled: true,
  remainingPostsToday: null as number | null,
};
vi.mock("@/components/posts/SendClipsAccess", () => ({
  useSendClipsAccess: () => access,
  SendClipsAccessProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/posts/ClipsHandoffPanel", () => ({
  ClipsHandoffPanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useHasEditAssets: () => null,
}));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => <button type="button">Send clips</button>,
}));
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: ({
    open, onPickOnly,
  }: { open: boolean; onPickOnly?: (p: unknown) => void }) =>
    open ? (
      <button
        type="button"
        data-testid="stub-pick-reference"
        onClick={() =>
          onPickOnly?.({
            kind: "catalogue",
            type: "LIBRARY",
            referenceVideoId: "ref-1",
            snapshot: { title: "Ref" },
          })
        }
      >
        Pick
      </button>
    ) : null,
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
  connectedAccounts: [],
};

const prisma = ENABLED
  ? new PrismaClient({ datasourceUrl: URL_ })
  : (null as unknown as PrismaClient);

const CAPTION = "day 3 of my glow routine";
let userId = "";
const createdPostIds: string[] = [];

afterAll(async () => {
  if (!ENABLED) return;
  if (createdPostIds.length > 0) {
    await prisma.scheduledPost.deleteMany({ where: { id: { in: createdPostIds } } });
  }
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe.runIf(ENABLED)("the caption lands in the database", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    expect(URL_, "CAPTION_DB_PROOF_URL is required").not.toBe("");
    expect(
      URL_,
      "refusing to run against the V2 database",
    ).not.toContain("ripple_dev");

    const user = await prisma.user.create({
      data: {
        email: `caption-proof-${Date.now()}-${Math.random().toString(36).slice(2)}@example.invalid`,
        name: "Caption Proof",
      },
      select: { id: true },
    });
    userId = user.id;

    /**
     * `fetch`, but the writes are REAL.
     *
     * `POST /api/posts/batch-plan` mints the row the way the route does — with
     * `description: ""`, which is what makes the defect invisible in the data:
     * a destroyed caption and a caption never typed look identical.
     */
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const href = String(url);
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const ok = (json: unknown) => ({
          ok: true,
          status: 200,
          json: async () => json,
          text: async () => JSON.stringify(json),
        });

        if (href === "/api/posts/batch-plan") {
          const outcomes = [];
          for (const i of body.items ?? []) {
            const row = await prisma.scheduledPost.create({
              data: {
                userId,
                description: "",
                scheduledAt: new Date(i.scheduledAt),
              },
              select: { id: true },
            });
            createdPostIds.push(row.id);
            outcomes.push({ ref: i.ref, status: "planned", postId: row.id });
          }
          return ok({ outcomes });
        }

        const patch = /^\/api\/posts\/([^/?]+)$/.exec(href);
        if (patch && init?.method === "PATCH") {
          // The route's own write, verbatim: absent means "leave it alone".
          await prisma.scheduledPost.update({
            where: { id: patch[1]! },
            data: {
              ...(body.description !== undefined
                ? { description: body.description }
                : {}),
              ...(body.hashtags !== undefined ? { hashtags: body.hashtags } : {}),
            },
          });
          return ok({ id: patch[1] });
        }
        return ok({ id: "noop" });
      }),
    );
  });

  it("survives a clip that fails to upload", async () => {
    const user = userEvent.setup();
    render(
      <NewVideoComposer
        campaigns={[GLOW]}
        onCreated={vi.fn()}
        onConnectAccounts={vi.fn()}
      />,
    );
    const advance = () =>
      screen.getByRole("button", { name: /Continue|Schedule|Send/ });

    await user.click(screen.getByRole("button", { name: /^Plan/ }));
    await user.click(screen.getByRole("button", { name: /^Many at once/ }));
    await user.click(advance()); // videos -> reference
    await user.click(screen.getByTestId("composer-pick-reference-video-1"));
    await user.click(screen.getByTestId("stub-pick-reference"));
    await user.click(advance()); // reference -> clips
    fireEvent.change(screen.getByTestId("batch-organise-input"), {
      target: { files: [new File(["x"], "a.mp4", { type: "video/mp4" })] },
    });
    await pickOption(screen.getByTestId("batch-assign-staged-1"), /^Video 1$/);
    await user.click(advance()); // -> caption
    // References now seed each video caption; replace that default as a creator does.
    await user.clear(screen.getByTestId("composer-caption-video-1"));
    await user.type(screen.getByTestId("composer-caption-video-1"), CAPTION);
    await user.click(advance()); // -> platforms
    await user.click(advance()); // -> schedule

    uploadEditAssetFile.mockRejectedValueOnce(new Error("network died"));
    await user.click(advance()); // submit
    await waitFor(() => expect(screen.getByTestId("batch-results")).toBeTruthy());
    expect(uploadEditAssetFile).toHaveBeenCalledTimes(1);

    // ⛳ READ IT BACK OUT OF POSTGRES. Before the fix this is "".
    const rows = await prisma.scheduledPost.findMany({
      where: { userId },
      select: { id: true, description: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.description).toBe(CAPTION);
  });
});
