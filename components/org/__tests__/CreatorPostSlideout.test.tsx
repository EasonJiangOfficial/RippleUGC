// @vitest-environment jsdom
/**
 * CreatorPostSlideout — every state the creator-page spec names for the post
 * slideout (owner 2026-10-23: "a slideout of all the metrics on the post along
 * with a feedback field, if I enter feedback for a post it shuold notify the
 * creator in their channel"), against contracts A (detail GET) and B (feedback
 * POST) with `fetch` stubbed. No Discord is reachable from here.
 *
 * Owner, 2026-10-24: "I should be able to play these videos on ripple, why is
 * this a differnet slideout component I swear theres already a slideout
 * component that shows this for isnpraitoni posts, just use that but wihtout
 * the add to planner thing". The body is now `VideoDetailBody` with the player
 * probing GET .../play (stubbed here, default playable) and no planner UI.
 */
import React, { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within, cleanup, act } from "@testing-library/react";
import type { PostDetailPayload, PostFeedbackPayload } from "@/lib/org/post-detail";
import {
  CreatorPostSlideout,
  deliveryMessage,
  relativeAgo,
} from "@/components/org/CreatorPostSlideout";

type Res = { ok: boolean; status: number; json: () => Promise<unknown> };
const ok = (body: unknown, status = 200): Res => ({ ok: true, status, json: async () => body });
const fail = (status: number, body: unknown = { error: "nope" }): Res => ({
  ok: false,
  status,
  json: async () => body,
});

function feedbackRow(id: string, over: Partial<PostFeedbackPayload> = {}): PostFeedbackPayload {
  return {
    id,
    body: `Note ${id}`,
    authorName: "Coach Kim",
    createdAt: new Date(Date.now() - 3_600_000).toISOString(),
    discordStatus: "SENT",
    ...over,
  };
}

function detail(over: {
  post?: Partial<PostDetailPayload["post"]>;
  metrics?: Partial<PostDetailPayload["post"]["metrics"]>;
  rest?: Partial<Omit<PostDetailPayload, "post">>;
} = {}): PostDetailPayload {
  return {
    post: {
      postId: "p1",
      platform: "TIKTOK",
      platformPostId: "ext1",
      username: "ana",
      caption: "Morning routine",
      thumbnailUrl: null,
      videoUrl: "https://www.tiktok.com/@ana/video/1",
      mediaType: "VIDEO",
      postedAt: "2026-10-03T15:00:00.000Z",
      viewsSyncedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      importedPost: false,
      ...over.post,
      metrics: {
        views: 12345,
        likes: 678,
        comments: 90,
        shares: 12,
        saves: null,
        engagementRate: 0.0622,
        ...over.metrics,
      },
    },
    combined: null,
    copies: [],
    history: [],
    feedback: [],
    discord: { connected: true, channelMapped: true },
    ...over.rest,
  };
}

const fetchMock = vi.fn();
let detailRes: (postId: string) => Res | Promise<Res>;
let postRes: (body: { body: string; clientKey: string }) => Res | Promise<Res>;
let playRes: (postId: string) => Res | Promise<Res>;
const CLIP_URL = "https://media.example.com/videos/clip-p1.mp4?X-Amz-Signature=abc";

beforeEach(() => {
  detailRes = () => ok(detail());
  playRes = () => ok({ state: "playable", reason: "source-clip", url: CLIP_URL });
  postRes = (b) =>
    ok(
      { feedback: feedbackRow("new", { body: b.body }), discord: { status: "SENT" } },
      201,
    );
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    if (init?.method === "POST") return postRes(JSON.parse(String(init.body)));
    const play = /\/posts\/([^/]+)\/play$/.exec(url.pathname);
    if (play) return playRes(play[1]);
    const id = url.pathname.split("/").pop()!;
    return detailRes(id);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Harness({
  readOnly = false,
  orgKind = "community" as const,
  ids = ["p1", "p2"],
}: {
  readOnly?: boolean;
  orgKind?: "community" | "brand";
  ids?: string[];
}) {
  const [postId, setPostId] = useState<string | null>(ids[0]);
  return (
    <CreatorPostSlideout
      creatorId="c1"
      orgKind={orgKind}
      postId={postId}
      pageIds={ids}
      onNavigate={setPostId}
      onClose={() => setPostId(null)}
      readOnly={readOnly}
      creatorName="Ana Lopez"
    />
  );
}

async function openReady(props: React.ComponentProps<typeof Harness> = {}) {
  render(<Harness {...props} />);
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("Views");
  return dialog;
}

const postCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
const playCalls = () => fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes("/play"));
const postBody = (i: number) =>
  JSON.parse(String(postCalls()[i][1].body)) as { body: string; clientKey: string };

function type(dialog: HTMLElement, text: string) {
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Feedback" }), {
    target: { value: text },
  });
}

describe("<CreatorPostSlideout /> — load states", () => {
  it("fetches contract A for the open post and org kind", async () => {
    await openReady({ orgKind: "brand" });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/org/members/c1/posts/p1?orgKind=brand");
  });

  it("shows a skeleton while loading", async () => {
    detailRes = () => new Promise<Res>(() => {});
    render(<Harness />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Loading post")).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByRole("heading", { name: "Video" })).toBeInTheDocument();
  });

  it("an error offers Retry, which refetches", async () => {
    let calls = 0;
    detailRes = () => (++calls === 1 ? fail(500) : ok(detail()));
    render(<Harness />);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Couldn't load this post.")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    expect(await within(dialog).findByRole("heading", { name: "Morning routine" })).toBeInTheDocument();
  });

  it("a 404 reads as a post that is gone", async () => {
    detailRes = () => fail(404);
    render(<Harness />);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("This post is no longer available")).toBeInTheDocument();
  });

  it("titles the sheet with the caption, else 'Video'", async () => {
    detailRes = () => ok(detail({ post: { caption: "  " } }));
    const dialog = await openReady();
    expect(within(dialog).getByRole("heading", { name: "Video" })).toBeInTheDocument();
  });
});

describe("<CreatorPostSlideout /> — metrics", () => {
  const cell = (dialog: HTMLElement, label: string) =>
    within(dialog).getByText(label, { selector: "dt" }).nextElementSibling as HTMLElement;

  it("shows every stored metric, engagement rate and posted date, never watch time or reach", async () => {
    const dialog = await openReady();
    expect(cell(dialog, "Views")).toHaveTextContent("12,345");
    expect(cell(dialog, "Likes")).toHaveTextContent("678");
    expect(cell(dialog, "Comments")).toHaveTextContent("90");
    expect(cell(dialog, "Shares")).toHaveTextContent("12");
    expect(cell(dialog, "Saves")).toHaveTextContent("Not reported");
    expect(cell(dialog, "Engagement")).toHaveTextContent("6.2%");
    expect(dialog).toHaveTextContent("Posted Oct 3, 2026");
    expect(dialog).toHaveTextContent(/Synced 2 hours ago/);
    expect(dialog.textContent).not.toMatch(/watch time|reach/i);
  });

  it("YouTube: shares and saves read Not reported", async () => {
    detailRes = () =>
      ok(detail({ post: { platform: "YOUTUBE" }, metrics: { shares: null, saves: null } }));
    const dialog = await openReady();
    expect(cell(dialog, "Shares")).toHaveTextContent("Not reported");
    expect(cell(dialog, "Saves")).toHaveTextContent("Not reported");
  });

  it("never synced with 0 views reads 'Metrics not synced yet'", async () => {
    detailRes = () =>
      ok(detail({ post: { viewsSyncedAt: null }, metrics: { views: 0, likes: 0, comments: 0 } }));
    const dialog = await openReady();
    expect(dialog).toHaveTextContent("Metrics not synced yet");
    expect(cell(dialog, "Views")).toHaveTextContent("—");
  });

  it("labels an imported post", async () => {
    detailRes = () => ok(detail({ post: { importedPost: true } }));
    const dialog = await openReady();
    expect(dialog).toHaveTextContent("Imported from TikTok");
  });

  // MOVED to the 2026-10-24 ruling (was "Watch on <Platform> links the video;
  // no link reads 'No public link'"): the video plays here, so no Watch-on
  // escape hatch sits beside a working player. The facts line cites the post
  // with a plain "View on <Platform>" link; no URL means no link and no
  // invented text.
  it("a working player shows no Watch-on link; the facts line cites 'View on TikTok'; no videoUrl, no link", async () => {
    const dialog = await openReady();
    await within(dialog).findByTestId("inline-video-player");
    expect(within(dialog).queryByRole("link", { name: /Watch on|Open on/ })).not.toBeInTheDocument();
    const facts = within(dialog).getByText(/^Posted Oct 3, 2026/).parentElement as HTMLElement;
    expect(within(facts).getByRole("link", { name: /View on TikTok/ })).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@ana/video/1",
    );
    cleanup();
    detailRes = () => ok(detail({ post: { videoUrl: null } }));
    const d2 = await openReady();
    await within(d2).findByTestId("inline-video-player");
    expect(within(d2).queryByRole("link", { name: /View on|Watch on|Open on/ })).not.toBeInTheDocument();
    expect(d2).not.toHaveTextContent("No public link");
  });

  it("lists each per-platform copy with its own metrics and link", async () => {
    detailRes = () =>
      ok(
        detail({
          rest: {
            copies: [
              {
                postId: "p9",
                platform: "INSTAGRAM",
                username: "ana.ig",
                videoUrl: "https://www.instagram.com/reel/abc/",
                metrics: { views: 4200, likes: 300, comments: 7, shares: 1, saves: 2 },
              },
            ],
          },
        }),
      );
    const dialog = await openReady();
    expect(dialog).toHaveTextContent("@ana.ig");
    expect(dialog).toHaveTextContent("4.2K views · 300 likes · 7 comments");
    // MOVED to the 2026-10-24 ruling: each copy's link reads "View on <Platform>".
    expect(within(dialog).getByRole("link", { name: /View on Instagram/ })).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/abc/",
    );
  });

  // Owner 2026-10-28: "each block should be data from all the different
  // platforms the video was posted on". Performance reads the VIDEO's best
  // platform per count (owner 2026-11-03: never the sum); "By platform" lists
  // every copy, the opened one too.
  it("Performance shows the video's best-platform figures; 'By platform' lists the opened platform too", async () => {
    detailRes = () =>
      ok(
        detail({
          rest: {
            combined: { views: 16545, likes: 978, comments: 97, shares: 13, saves: 2, engagementRate: 0.065 },
            copies: [
              {
                postId: "p9",
                platform: "INSTAGRAM",
                username: "ana.ig",
                videoUrl: "https://www.instagram.com/reel/abc/",
                metrics: { views: 4200, likes: 300, comments: 7, shares: 1, saves: 2 },
              },
            ],
          },
        }),
      );
    const dialog = await openReady();
    const cell = (label: string) =>
      within(dialog).getByText(label, { selector: "dt" }).nextElementSibling as HTMLElement;
    expect(cell("Views")).toHaveTextContent("16,545");
    expect(cell("Saves")).toHaveTextContent("2");
    expect(cell("Engagement")).toHaveTextContent("6.5%");
    const byPlatform = within(dialog).getByTestId("post-by-platform");
    expect(within(byPlatform).getByText("By platform")).toBeInTheDocument();
    const rows = within(byPlatform).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    // Display order: Instagram, then the opened TikTok copy with its own counts.
    expect(rows[0]).toHaveTextContent("@ana.ig");
    expect(rows[1]).toHaveTextContent("@ana");
    expect(rows[1]).toHaveTextContent("12.3K views · 678 likes · 90 comments");
    // The opened copy is cited once, in the facts line, not again here.
    expect(within(rows[1]).queryByRole("link")).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("Also posted on");
  });

  it("a single-platform video has no 'By platform' and shows its own counts", async () => {
    const dialog = await openReady();
    expect(within(dialog).queryByTestId("post-by-platform")).not.toBeInTheDocument();
    expect(within(dialog).getByText("Views", { selector: "dt" }).nextElementSibling).toHaveTextContent("12,345");
  });

  it("draws the views sparkline only from two or more snapshots", async () => {
    const series = (n: number) => [
      {
        id: "p1",
        platform: "TIKTOK",
        username: "ana",
        points: Array.from({ length: n }, (_, i) => ({
          capturedAt: new Date(Date.UTC(2026, 9, 3 + i)).toISOString(),
          views: 1000 + i * 2000,
        })),
      },
    ];
    detailRes = () => ok(detail({ rest: { history: series(3) } }));
    const dialog = await openReady();
    const spark = within(dialog).getByTestId("views-sparkline");
    expect(spark).toHaveTextContent("+4.0K");
    expect(spark.querySelector("polyline")?.getAttribute("points")?.split(" ")).toHaveLength(3);
    cleanup();
    detailRes = () => ok(detail({ rest: { history: series(1) } }));
    const d2 = await openReady();
    expect(within(d2).queryByTestId("views-sparkline")).not.toBeInTheDocument();
  });
});

describe("<CreatorPostSlideout /> — feedback history", () => {
  it("lists feedback newest first with each delivery badge", async () => {
    detailRes = () =>
      ok(
        detail({
          rest: {
            feedback: [
              feedbackRow("f5", { discordStatus: "SENT" }),
              feedbackRow("f4", { discordStatus: "NO_CHANNEL" }),
              feedbackRow("f3", { discordStatus: "NOT_CONNECTED" }),
              feedbackRow("f2", { discordStatus: "FAILED" }),
              feedbackRow("f1", { discordStatus: null, authorName: null }),
            ],
          },
        }),
      );
    const dialog = await openReady();
    const items = within(within(dialog).getByRole("list", { name: "Feedback history" })).getAllByRole(
      "listitem",
    );
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^Coach Kim·.*Sent.*Note f5$/),
      expect.stringMatching(/Not sent: no channel.*Note f4$/),
      expect.stringMatching(/Not sent: Discord not connected.*Note f3$/),
      expect.stringMatching(/Send failed.*Note f2$/),
      expect.stringMatching(/^Team·.*Pending.*Note f1$/),
    ]);
  });
});

describe("<CreatorPostSlideout /> — composer", () => {
  it("is absent under readOnly (View as), history still shown", async () => {
    detailRes = () =>
      ok(detail({ rest: { feedback: [feedbackRow("f1")], discord: { connected: true, channelMapped: false } } }));
    const dialog = await openReady({ readOnly: true });
    expect(within(dialog).queryByRole("textbox", { name: "Feedback" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("No Discord channel for this creator.");
    expect(dialog).toHaveTextContent("Note f1");
  });

  it("says up front when the creator has no Discord channel, linking Alerts", async () => {
    detailRes = () => ok(detail({ rest: { discord: { connected: true, channelMapped: false } } }));
    const dialog = await openReady({ orgKind: "brand" });
    expect(dialog).toHaveTextContent("No Discord channel for this creator.");
    expect(within(dialog).getByRole("link", { name: "Map one" })).toHaveAttribute("href", "/brand/alerts");
  });

  it("no unmapped line when the channel is mapped", async () => {
    const dialog = await openReady();
    expect(dialog).not.toHaveTextContent("No Discord channel");
  });

  it("Send is disabled for an empty draft and while sending", async () => {
    let release!: (r: Res) => void;
    postRes = () => new Promise<Res>((r) => (release = r));
    const dialog = await openReady();
    const send = () => within(dialog).getByRole("button", { name: /^Send/ });
    expect(send()).toBeDisabled();
    type(dialog, "  ");
    expect(send()).toBeDisabled();
    type(dialog, "Hook is slow");
    expect(send()).toBeEnabled();
    fireEvent.click(send());
    await waitFor(() => expect(send()).toHaveTextContent("Sending…"));
    expect(send()).toBeDisabled();
    fireEvent.click(send());
    expect(postCalls()).toHaveLength(1);
    release(ok({ feedback: feedbackRow("new"), discord: { status: "SENT" } }, 201));
    await within(dialog).findByRole("status");
  });

  it("one clientKey per submit: a failed send retries with the same key, a success rotates it", async () => {
    let n = 0;
    postRes = (b) =>
      ++n === 1
        ? fail(500, { error: "Server hiccup" })
        : ok({ feedback: feedbackRow(`new${n}`, { body: b.body }), discord: { status: "SENT" } }, 201);
    const dialog = await openReady();

    type(dialog, "First note");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Server hiccup");
    expect(within(dialog).getByRole("textbox", { name: "Feedback" })).toHaveValue("First note");

    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await within(dialog).findByRole("status");
    expect(postBody(1).clientKey).toBe(postBody(0).clientKey);
    expect(postBody(0).clientKey.length).toBeGreaterThanOrEqual(8);
    expect(postBody(0).clientKey.length).toBeLessThanOrEqual(64);
    expect(postBody(1).body).toBe("First note");

    type(dialog, "Second note");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(postCalls()).toHaveLength(3));
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "Feedback" })).toHaveValue(""),
    );
    expect(postBody(2).clientKey).not.toBe(postBody(1).clientKey);
  });

  it("posts the trimmed body to contract B and puts the new row on top of the history", async () => {
    detailRes = () => ok(detail({ rest: { feedback: [feedbackRow("old")] } }));
    const dialog = await openReady({ orgKind: "brand" });
    type(dialog, "  Lead with the result  ");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await within(dialog).findByRole("status");
    expect(postCalls()[0][0]).toBe("/api/org/members/c1/posts/p1/feedback?orgKind=brand");
    expect(postBody(0).body).toBe("Lead with the result");
    const items = within(within(dialog).getByRole("list", { name: "Feedback history" })).getAllByRole(
      "listitem",
    );
    expect(items[0]).toHaveTextContent("Lead with the result");
    expect(items[1]).toHaveTextContent("Note old");
  });

  it.each([
    [{ status: "SENT" }, "Sent to Ana Lopez's Discord channel."],
    [{ status: "NO_CHANNEL" }, "Saved. Not sent: no Discord channel."],
    [{ status: "NOT_CONNECTED" }, "Saved. Discord isn't connected."],
    [
      { status: "FAILED", error: "The bot lacks permission to post in that channel" },
      "Saved. Discord send failed: The bot lacks permission to post in that channel",
    ],
    [{ status: "PENDING" }, "Saved."],
  ] as const)("shows the delivery result for %o", async (discord, message) => {
    postRes = () => ok({ feedback: feedbackRow("new"), discord }, 201);
    const dialog = await openReady();
    type(dialog, "Nice pacing");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(await within(dialog).findByRole("status")).toHaveTextContent(message);
  });

  it("deliveryMessage falls back when the creator has no name", () => {
    expect(deliveryMessage({ status: "SENT" }, null)).toBe("Sent to the creator's Discord channel.");
  });

  it("a row written under a minute ago reads 'just now', not '0 seconds ago'", () => {
    expect(relativeAgo(new Date().toISOString())).toBe("just now");
    expect(relativeAgo(new Date(Date.now() - 3 * 3_600_000).toISOString())).toBe("3 hours ago");
  });

  it("arrow keys inside the textarea move the caret, not the post", async () => {
    const dialog = await openReady();
    fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "Feedback" }), { key: "ArrowRight" });
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/posts/p2"))).toHaveLength(0);
  });

  it("a different post starts an empty composer with a fresh key", async () => {
    detailRes = (id) => ok(detail({ post: { postId: id, caption: `Clip ${id}` } }));
    const dialog = await openReady();
    type(dialog, "Draft for p1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Next video" }));
    await within(dialog).findByRole("heading", { name: "Clip p2" });
    expect(within(dialog).getByRole("textbox", { name: "Feedback" })).toHaveValue("");
  });

  it("shows the counter only within 200 characters of the cap", async () => {
    const dialog = await openReady();
    type(dialog, "x".repeat(1799));
    expect(dialog).not.toHaveTextContent("/2000");
    type(dialog, "x".repeat(1800));
    expect(dialog).toHaveTextContent("1800/2000");
  });
});

describe("<CreatorPostSlideout /> — plays on Ripple (owner, 2026-10-24)", () => {
  it("mounts the shared VideoDetailBody and probes the org play route for the open post", async () => {
    const dialog = await openReady();
    expect(within(dialog).getByTestId("video-detail-body")).toBeInTheDocument();
    await within(dialog).findByTestId("inline-video-player");
    expect(playCalls()[0]).toBe("/api/org/members/c1/posts/p1/play?orgKind=community&probe=1");
  });

  it("the brand twin probes with orgKind=brand", async () => {
    const dialog = await openReady({ orgKind: "brand" });
    await within(dialog).findByTestId("inline-video-player");
    expect(playCalls()[0]).toBe("/api/org/members/c1/posts/p1/play?orgKind=brand&probe=1");
  });

  // Owner 2026-10-29 ("it doesn't allow me to play the video"): a first play
  // waits on a mirror job, so the coach player keeps polling `preparing` for
  // ~3 minutes (41 probes over 178.9s) where inspiration gives up at 57.9s.
  it("keeps polling a preparing answer past the inspiration ceiling, then stops at ~3 minutes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      playRes = () => ok({ state: "preparing", reason: "tiktok-mirror-pending" });
      const dialog = await openReady();
      await within(dialog).findByTestId("inline-video-player-preparing");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(70_000);
      });
      expect(within(dialog).getByTestId("inline-video-player-preparing")).toBeInTheDocument();
      expect(playCalls().length).toBeGreaterThanOrEqual(19);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(within(dialog).getByTestId("inline-video-player-unavailable")).toHaveTextContent(
        "We couldn't finish preparing this video in time.",
      );
      expect(playCalls()).toHaveLength(41);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a playable probe mounts a <video> pointed at the probe's url", async () => {
    const dialog = await openReady();
    const video = await within(dialog).findByTestId("inline-video-player");
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute("src", CLIP_URL);
  });

  it("an unavailable probe shows the poster, Retry and 'Open on TikTok'", async () => {
    playRes = () => ok({ state: "unavailable", reason: "no-source-video" });
    detailRes = () => ok(detail({ post: { thumbnailUrl: "/api/thumbnail?id=p1&type=PLATFORM_POST" } }));
    const dialog = await openReady();
    const shell = await within(dialog).findByTestId("inline-video-player-unavailable");
    expect(shell.querySelector("img")).toHaveAttribute("src", "/api/thumbnail?id=p1&type=PLATFORM_POST");
    expect(within(shell).getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(within(shell).getByRole("link", { name: /Open on TikTok/ })).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@ana/video/1",
    );
  });

  it("an unsupported probe hides Retry", async () => {
    playRes = () => ok({ state: "unsupported", reason: "no-playable-media-for-FACEBOOK" });
    detailRes = () =>
      ok(detail({ post: { platform: "FACEBOOK", videoUrl: "https://www.facebook.com/reel/1" } }));
    const dialog = await openReady();
    const shell = await within(dialog).findByTestId("inline-video-player-unavailable");
    expect(shell).toHaveTextContent("Facebook playback isn't available on RippleUGC yet.");
    expect(within(shell).queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(within(shell).getByRole("link", { name: /Open on Facebook/ })).toBeInTheDocument();
  });

  it("YouTube plays through the youtube-nocookie iframe and never probes", async () => {
    detailRes = () =>
      ok(
        detail({
          post: { platform: "YOUTUBE", videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
          metrics: { shares: null, saves: null },
        }),
      );
    const dialog = await openReady();
    const frame = dialog.querySelector("iframe");
    expect(frame).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    await new Promise((r) => setTimeout(r, 20));
    expect(playCalls()).toHaveLength(0);
    expect(within(dialog).queryByTestId("inline-video-player-probing")).not.toBeInTheDocument();
  });

  it.each(["IMAGE", "CAROUSEL"])("a %s post shows its poster and never probes", async (mediaType) => {
    detailRes = () => ok(detail({ post: { mediaType } }));
    const dialog = await openReady();
    expect(within(dialog).getByTestId("post-still-poster")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(playCalls()).toHaveLength(0);
  });

  it("carries no planner UI and never calls an inspiration route", async () => {
    const dialog = await openReady();
    await within(dialog).findByTestId("inline-video-player");
    // Portaled: assert on the whole document, not the render container.
    expect(document.body.textContent).not.toMatch(/Add to Auto Poster|UGC Deal|Get script|Attach|Unlink/);
    expect(
      screen.queryByRole("button", { name: /Add to Auto Poster|UGC Deal|Get script|Attach|Unlink/ }),
    ).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/inspiration/"))).toBe(false);
  });

  it("←/→ on a focused <video> seeks natively; it does not change post", async () => {
    const dialog = await openReady();
    const video = await within(dialog).findByTestId("inline-video-player");
    fireEvent.keyDown(video, { key: "ArrowRight" });
    expect(within(dialog).getByText(/1 of 2/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([u]) => /\/posts\/p2\?/.test(String(u)))).toHaveLength(0);
    // The control: the same key on the sheet itself does navigate.
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    await within(dialog).findByText(/2 of 2/);
  });

  it("a modifier with an arrow does not navigate", async () => {
    const dialog = await openReady();
    for (const mod of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) {
      fireEvent.keyDown(dialog, { key: "ArrowRight", [mod]: true });
    }
    expect(within(dialog).getByText(/1 of 2/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([u]) => /\/posts\/p2\?/.test(String(u)))).toHaveLength(0);
  });

  it("hides the 'i of N' counter with one post", async () => {
    const dialog = await openReady({ ids: ["p1"] });
    expect(dialog).not.toHaveTextContent(/of 1/);
    expect(within(dialog).getByRole("button", { name: "Next video" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Previous video" })).toBeDisabled();
  });

  it("a null engagement rate reads —", async () => {
    detailRes = () => ok(detail({ metrics: { engagementRate: null } }));
    const dialog = await openReady();
    const dd = within(dialog).getByText("Engagement", { selector: "dt" }).nextElementSibling as HTMLElement;
    expect(dd).toHaveTextContent("—");
  });

  it("readOnly keeps the player and the history, and drops the composer", async () => {
    detailRes = () =>
      ok(detail({ rest: { feedback: [feedbackRow("f1")], discord: { connected: true, channelMapped: false } } }));
    const dialog = await openReady({ readOnly: true });
    expect(await within(dialog).findByTestId("inline-video-player")).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox", { name: "Feedback" })).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("No Discord channel for this creator.");
    expect(dialog).toHaveTextContent("Note f1");
  });

  it("navigating to another post rotates the clientKey even when the last send failed", async () => {
    detailRes = (id) => ok(detail({ post: { postId: id, caption: `Clip ${id}` } }));
    postRes = () => fail(500, { error: "Server hiccup" });
    const dialog = await openReady();
    type(dialog, "For p1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await within(dialog).findByRole("alert");
    fireEvent.click(within(dialog).getByRole("button", { name: "Next video" }));
    await within(dialog).findByRole("heading", { name: "Clip p2" });
    type(dialog, "For p2");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(postCalls()).toHaveLength(2));
    expect(postCalls()[1][0]).toBe("/api/org/members/c1/posts/p2/feedback?orgKind=community");
    expect(postBody(1).clientKey).not.toBe(postBody(0).clientKey);
  });

  it("a send that lands after navigating writes nothing into the new post", async () => {
    detailRes = (id) => ok(detail({ post: { postId: id, caption: `Clip ${id}` } }));
    let release!: (r: Res) => void;
    postRes = () => new Promise<Res>((r) => (release = r));
    const dialog = await openReady();
    type(dialog, "Late note for p1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(postCalls()).toHaveLength(1));
    fireEvent.click(within(dialog).getByRole("button", { name: "Next video" }));
    await within(dialog).findByRole("heading", { name: "Clip p2" });
    release(ok({ feedback: feedbackRow("late", { body: "Late note for p1" }), discord: { status: "SENT" } }, 201));
    await new Promise((r) => setTimeout(r, 20));
    expect(dialog).not.toHaveTextContent("Late note for p1");
    expect(dialog).not.toHaveTextContent("Sent to Ana Lopez's Discord channel.");
    expect(within(dialog).getByText("No feedback yet.")).toBeInTheDocument();
  });

  it("the player re-probes for the post it moved to", async () => {
    detailRes = (id) => ok(detail({ post: { postId: id, caption: `Clip ${id}` } }));
    const dialog = await openReady();
    await within(dialog).findByTestId("inline-video-player");
    fireEvent.click(within(dialog).getByRole("button", { name: "Next video" }));
    await within(dialog).findByRole("heading", { name: "Clip p2" });
    await waitFor(() =>
      expect(playCalls()).toContain("/api/org/members/c1/posts/p2/play?orgKind=community&probe=1"),
    );
    // Never a probe for p1 issued under p2's body (one probe per post opened).
    expect(playCalls().filter((u) => u.includes("/posts/p1/"))).toHaveLength(1);
  });
});
