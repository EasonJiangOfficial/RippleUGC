// @vitest-environment jsdom
/**
 * RE-HOMED GUARD — the per-platform @handle CHIP: profile link + platform tint.
 *
 * This file used to live at
 * `components/leaderboard/__tests__/account-handle-link.test.tsx` and pointed
 * at `AccountHandle` in `components/leaderboard/shared.tsx`. That component is
 * gone (2026-08): the owner asked for the @handle list to come off the
 * leaderboard ("I only wanted the usernames removed"), leaving the leaderboard
 * with no handle chips at all, and the leaderboard was its only consumer.
 *
 * The behaviour it guarded did NOT go away — it lives in the surviving chip on
 * the brand dashboard's Top Creators list (`AccountHandle` /
 * `accountChipParts` in `app/brand/dashboard/BrandTopCreatorsSection.tsx`), so
 * the guard moved here rather than being deleted. Two things are pinned:
 *
 *  1. LINK INTEGRITY — a resolvable handle is an anchor to that public profile
 *     in a new tab with `rel="noopener"`, and an UNRESOLVABLE one renders a
 *     plain chip, never an anchor with an empty href.
 *
 *  2. THE PLATFORM TINT, INCLUDING THE FACEBOOK FALL-THROUGH. This is the
 *     re-homed half of the leaderboard's
 *     "renders a FACEBOOK handle chip in FB blue (no YouTube fall-through)"
 *     test. FACEBOOK once had no branch of its own in a 3-way platform
 *     ternary and fell through to the YouTube arm, painting FB chips in the
 *     YouTube hue. Nothing else in the suite watched the tint, so without this
 *     re-home that bug would have become catchable only by eye.
 *
 * NOT re-homed, deliberately: the old file's fourth case, "clicking the handle
 * does NOT trigger the surrounding row's onSelect". That `stopPropagation`
 * existed because the leaderboard nested the chip inside a clickable row
 * BUTTON. No surviving surface does that — the Top Creators row is a plain
 * <li> — so the assertion has no live behaviour left to protect. It must come
 * back with any future clickable ancestor.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";

vi.mock("framer-motion", () => {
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
            whileHover,
            whileTap,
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
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { BrandTopCreators } from "@/app/brand/dashboard/BrandTopCreatorsSection";
import type { FetchTopCreators } from "@/app/brand/dashboard/BrandTopCreatorsSection";
import type {
  TopCreator,
  TopCreatorsPage,
} from "@/lib/community/dashboard-types";

function pageWith(accounts: TopCreator["accounts"]): TopCreatorsPage {
  return {
    creators: [
      {
        creatorId: "c1",
        name: "Jane Doe",
        email: "jane@example.com",
        image: null,
        views: 1_000,
        videos: 2,
        accounts,
      },
    ],
    nextOffset: null,
    total: 1,
    range: "all",
  };
}

async function renderRow(accounts: TopCreator["accounts"]) {
  const fetcher = vi.fn<FetchTopCreators>(async () => pageWith(accounts));
  render(<BrandTopCreators fetchTopCreators={fetcher} />);
  const li = (await screen.findByLabelText("rank 1")).closest("li")!;
  await waitFor(() => expect(fetcher).toHaveBeenCalled());
  return { li, row: within(li) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("account handle chip — clickable profile link", () => {
  it("links an Instagram handle to the IG profile in a new tab", async () => {
    const { row } = await renderRow([
      { platform: "INSTAGRAM", username: "jane" },
    ]);
    const link = row.getByRole("link", { name: /open @jane on instagram/i });
    expect(link).toHaveAttribute("href", "https://www.instagram.com/jane/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(link).toHaveTextContent("@jane");
  });

  it("links a TikTok handle to the @-prefixed TikTok profile", async () => {
    const { row } = await renderRow([{ platform: "TIKTOK", username: "joe" }]);
    expect(row.getByRole("link", { name: /open @joe on tiktok/i })).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@joe",
    );
  });

  it("renders a NON-link chip when the username can't resolve a URL", async () => {
    const { li, row } = await renderRow([
      { platform: "INSTAGRAM", username: "" },
    ]);
    expect(row.queryByRole("link")).toBeNull();
    // …and no anchor was left behind with an empty/undefined href.
    for (const a of Array.from(li.querySelectorAll("a"))) {
      expect(a.getAttribute("href")).toBeTruthy();
    }
  });
});

describe("account handle chip — platform tint (re-homed FB fall-through guard)", () => {
  /** The chip element that OWNS the tint classes (anchor or plain span). */
  function chipOf(row: ReturnType<typeof within>, handle: string) {
    return row.getByText(handle).parentElement!;
  }

  it("paints a FACEBOOK chip in FB blue, never the YouTube tint", async () => {
    const { row } = await renderRow([
      { platform: "FACEBOOK", username: "alice.fb" },
    ]);
    const cls = chipOf(row, "@alice.fb").className;
    expect(cls).toContain("chart-facebook");
    // The YouTube arm this used to fall through to.
    expect(cls).not.toContain("color-danger");
    expect(cls).not.toContain("chart-youtube");
    expect(cls).not.toContain("text-red");
  });

  it("gives each platform its OWN tint — no two chips share one class", async () => {
    const { row } = await renderRow([
      { platform: "INSTAGRAM", username: "a_ig" },
      { platform: "TIKTOK", username: "a_tt" },
      { platform: "YOUTUBE", username: "a_yt" },
      { platform: "FACEBOOK", username: "a_fb" },
    ]);
    const tints = ["@a_ig", "@a_tt", "@a_yt", "@a_fb"].map((h) => {
      const cls = chipOf(row, h).className;
      // Only the colour part matters here; the rest of the chip chrome is
      // identical on every platform by design.
      return cls
        .split(/\s+/)
        .filter((c: string) => c.startsWith("text-"))
        .sort()
        .join(" ");
    });
    expect(new Set(tints).size).toBe(4);
  });

  it("renders the platform GLYPH beside the handle, not text alone", async () => {
    const { row } = await renderRow([
      { platform: "FACEBOOK", username: "alice.fb" },
    ]);
    expect(chipOf(row, "@alice.fb").querySelectorAll("svg").length).toBe(1);
  });
});
