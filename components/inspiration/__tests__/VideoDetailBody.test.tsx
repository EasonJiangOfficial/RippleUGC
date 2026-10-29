// @vitest-environment jsdom
/**
 * VideoDetailBody — the `insights` slot and `playUrl` (owner, 2026-10-24, on
 * the coach post slideout: "just use that but wihtout the add to planner
 * thing"). With `insights` the caller owns the right column: no
 * `VideoInsightsPanel`, so no inspiration insights fetch, and the player
 * probes the caller's `playUrl`. Without it, the inspiration composition is
 * unchanged.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";

const fetchMock = vi.fn();
const urls = () => fetchMock.mock.calls.map(([u]) => String(u));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: string) => {
    if (String(input).includes("/insights")) {
      return { ok: false, status: 500, json: async () => ({ error: "nope" }) };
    }
    return { ok: true, status: 200, json: async () => ({ state: "playable", url: "https://cdn.example.com/v.mp4" }) };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("<VideoDetailBody /> — insights slot", () => {
  it("renders the caller's insights node, issues no insights fetch, and probes playUrl", async () => {
    render(
      <VideoDetailBody
        id="p1"
        platform="FACEBOOK"
        posterUrl={null}
        playUrl="/api/org/members/c1/posts/p1/play?orgKind=community"
        insights={<div data-testid="my-insights">Coach metrics</div>}
      />,
    );
    expect(screen.getByTestId("my-insights")).toHaveTextContent("Coach metrics");
    await screen.findByTestId("inline-video-player");
    expect(urls()).toEqual(["/api/org/members/c1/posts/p1/play?orgKind=community&probe=1"]);
    expect(screen.queryByTestId("insights-section-performance")).not.toBeInTheDocument();
  });

  it("a player slot replaces the inline player outright: nothing probes", async () => {
    render(
      <VideoDetailBody
        id="p1"
        platform="YOUTUBE"
        posterUrl={null}
        playUrl="/api/org/members/c1/posts/p1/play?orgKind=community"
        player={<div data-testid="my-player" />}
        insights={<div />}
      />,
    );
    expect(screen.getByTestId("my-player")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("without insights the inspiration panel and route are unchanged", async () => {
    render(<VideoDetailBody id="v1" source="TREND_VIDEO" platform="TIKTOK" posterUrl={null} />);
    await waitFor(() =>
      expect(urls()).toEqual(
        expect.arrayContaining([
          "/api/inspiration/video/v1/insights?source=TREND_VIDEO",
          "/api/inspiration/video/v1/play?source=TREND_VIDEO&probe=1",
        ]),
      ),
    );
  });
});
