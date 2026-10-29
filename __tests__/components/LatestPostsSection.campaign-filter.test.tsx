// @vitest-environment jsdom
/**
 * LatestPostsSection campaign filter — selecting a campaign re-fetches page 0
 * with `campaignId` on the fetcher args (owner 2026-07-28).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        (_t, tag: string) =>
        ({
          children,
          ...rest
        }: {
          children?: React.ReactNode;
          [k: string]: unknown;
        }) => {
          const {
            initial: _i,
            animate: _a,
            transition: _tr,
            whileHover: _wh,
            whileTap: _wt,
            exit: _e,
            ...dom
          } = rest as Record<string, unknown>;
          return React.createElement(tag, dom, children);
        },
    },
  ),
}));

vi.mock("@/components/shadcn/ripple-loader", () => ({
  RippleLoader: () => null,
}));

import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";

describe("LatestPostsSection · campaign filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hides the campaign select when campaignOptions is empty", async () => {
    const fetchLatestPosts = vi.fn<FetchLatestPosts>(async () => ({
      posts: [],
      nextOffset: null,
      total: 0,
    }));
    render(
      <LatestPostsSection
        fetchLatestPosts={fetchLatestPosts}
        campaignOptions={[]}
      />,
    );
    await waitFor(() => expect(fetchLatestPosts).toHaveBeenCalled());
    expect(
      screen.queryByLabelText("Latest posts UGC deal filter"),
    ).not.toBeInTheDocument();
  });

  it("re-fetches with campaignId when a campaign is selected", async () => {
    const fetchLatestPosts = vi.fn<FetchLatestPosts>(async () => ({
      posts: [],
      nextOffset: null,
      total: 0,
    }));
    render(
      <LatestPostsSection
        fetchLatestPosts={fetchLatestPosts}
        campaignOptions={[
          { id: "camp-a", name: "Summer Drop" },
          { id: "camp-b", name: "Fall Push" },
        ]}
      />,
    );
    await waitFor(() => expect(fetchLatestPosts).toHaveBeenCalledTimes(1));
    expect(fetchLatestPosts.mock.calls[0][0].campaignId).toBeUndefined();

    // The shared filter is the app's Radix Select: open it, pick the option.
    fireEvent.click(screen.getByLabelText("Latest posts UGC deal filter"));
    fireEvent.click(await screen.findByRole("option", { name: "Summer Drop" }));

    await waitFor(() => expect(fetchLatestPosts).toHaveBeenCalledTimes(2));
    expect(fetchLatestPosts.mock.calls[1][0]).toMatchObject({
      offset: 0,
      campaignId: "camp-a",
    });
  });
});
