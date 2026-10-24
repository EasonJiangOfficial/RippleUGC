// @vitest-environment jsdom
/**
 * CreatorPostSlideout — every state the creator-page spec names for the post
 * slideout (owner 2026-10-23: "a slideout of all the metrics on the post along
 * with a feedback field, if I enter feedback for a post it shuold notify the
 * creator in their channel"), against contracts A (detail GET) and B (feedback
 * POST) with `fetch` stubbed. No Discord is reachable from here.
 */
import React, { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within, cleanup } from "@testing-library/react";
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

beforeEach(() => {
  detailRes = () => ok(detail());
  postRes = (b) =>
    ok(
      { feedback: feedbackRow("new", { body: b.body }), discord: { status: "SENT" } },
      201,
    );
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), "http://x");
    if (init?.method === "POST") return postRes(JSON.parse(String(init.body)));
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

  it("Watch on <Platform> links the video; no link reads 'No public link'", async () => {
    const dialog = await openReady();
    expect(within(dialog).getByRole("link", { name: /Watch on TikTok/ })).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@ana/video/1",
    );
    cleanup();
    detailRes = () => ok(detail({ post: { videoUrl: null } }));
    const d2 = await openReady();
    expect(within(d2).queryByRole("link", { name: /Watch on/ })).not.toBeInTheDocument();
    expect(d2).toHaveTextContent("No public link");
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
    expect(within(dialog).getByRole("link", { name: /Watch on Instagram/ })).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/abc/",
    );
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
