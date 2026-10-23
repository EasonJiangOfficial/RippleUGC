// @vitest-environment jsdom
/**
 * THE JOB SLIDE-OUT, AND THE CARD THAT OPENS IT.
 *
 * Owner, on the open-jobs list: *"make this ui better, there's not enough
 * visual hierarchy and there should be kinda like a slideout similar to what's
 * on the creator side that allows the editor to watch the reference video, and
 * a place to upload the final video"*. Then, on the active-jobs list: *"there's
 * not enough visual hierarchy in these cards or emphasis on certain parts, also
 * AGAIN the editor should be able to see what the reference video looks
 * like"* — and *"and play it"*.
 *
 * Five contracts, each of which FAILS against the pre-change board:
 *
 *   1. A card shows a thumbnail + a title, and the raw reference id appears
 *      NOWHERE in editor-facing output. (Before: `Reference: f06qrx…` was
 *      rendered verbatim, in monospace, on both card states.)
 *   2. Opening a card opens the slide-out with the reference video present.
 *      (Before: there was no slide-out.)
 *   3. The upload affordance is absent on an unclaimed job and on one claimed
 *      by another editor, and present on the editor's own claimed job.
 *   4. An editor at the six-job cap gets a DISABLED claim with a stated reason.
 *   5. A lost claim race renders neutrally, not as an error.
 *
 * ⚠️ (1) is asserted over the board's WHOLE rendered text, not over one node.
 * A test that only checked the reference line would keep passing if the id
 * reappeared in a title attribute, an aria-label, or a fifth card state.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import {
  EditorClaimedJobsPanel,
  EditorMarketplaceBoard,
  readReference,
  urgencyOf,
  type DeliverOptions,
  type EditorMarketplaceQueueDto,
  type EditorRequestDto,
} from "@/components/editor/EditorMarketplaceBoard";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

// `VideoDetailBody`'s children fetch on their own (insights + the player's
// media probe). Neither is under test; an unstubbed relative-URL fetch in jsdom
// rejects outside any assertion, which is the teardown-error class that exits 1
// with zero failed tests.
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 500 })),
  );
});
afterEach(() => vi.unstubAllGlobals());

const NOW = new Date("2026-07-31T09:00:00Z");
const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

/** The id the owner actually saw printed on his card. */
const RAW_ID = "f06qrxz7qjahi990i9bp70ks";

/** The creator's own brief, carried on the JOB payload — not on /insights. */
const JOB_CAPTION = "shoot the bag reveal in one take, no cuts before the hook";

/** Everything `VideoInsightsPanel` can render, for the creator-side half. */
const CREATOR_INSIGHTS = {
  viewCount: 250_000,
  likeCount: 12_000,
  commentCount: 430,
  viewsPerHour: 8200,
  engagementRate: 0.0497,
  rank: { position: 74, of: 89 },
  caption: "gym bag reveal, two second hook #fyp",
  hashtags: ["#fyp"],
  postedAt: "2026-07-20T12:00:00.000Z",
  creatorHandle: "nova",
  followerCount: 500_000,
  transcript: "This is the hook.",
};

function job(over: Partial<EditorRequestDto> = {}): EditorRequestDto {
  return {
    id: "j1",
    creatorUserId: "u_creator",
    creatorName: "Eason Jiang",
    brandId: null,
    title: "Open job #1",
    caption: null,
    notes: null,
    referenceVideoId: RAW_ID,
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: {
      title: "Gym bag reveal, 2-second hook",
      thumbnailUrl: "https://cdn.example.com/ref/thumb.jpg",
      videoUrl: null,
      postUrl: "https://www.tiktok.com/@nova/video/7412998877",
      platform: "TIKTOK",
      createdAt: "2026-07-30T09:00:00.000Z",
    },
    assetCount: 0,
    status: "AVAILABLE",
    cancelReason: null,
    cancelledAt: null,
    claimedAt: null,
    claimDeadlineAt: at(20 * HOUR),
    deliveryDeadlineAt: null,
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    mine: false,
    reclaimCount: 0,
    createdAt: at(-4 * HOUR),
    scheduledAt: null,
    ...over,
  };
}

function queue(over: Partial<EditorMarketplaceQueueDto> = {}): EditorMarketplaceQueueDto {
  return {
    available: [],
    claimed: [],
    delivered: [],
    lapsed: [],
    scope: { globalScope: true, active: true, actingBrandId: null },
    capacity: { activeClaims: 1, maxActiveClaims: 6, atCapacity: false },
    ...over,
  };
}

function renderBoard(props: Partial<Parameters<typeof EditorMarketplaceBoard>[0]> = {}) {
  return render(
    <EditorMarketplaceBoard queue={queue()} now={NOW} {...props} />,
  );
}

/**
 * ⚠️ CLAIMED ROWS NO LONGER LIVE ON /editor/marketplace. Owner: *"que shows
 * both of them"* — the editor's work in flight moved to /editor/queue, where
 * `EditorClaimedJobsPanel` renders it beside (never merged into) the assigned
 * Drive pool. The card, the slide-out and the upload are the SAME components;
 * only the page they sit on changed, so every contract below is asserted
 * against the panel instead of the board.
 */
function renderClaimedPanel(
  props: Partial<Parameters<typeof EditorClaimedJobsPanel>[0]> = {},
) {
  return render(
    <EditorClaimedJobsPanel
      rows={[job({ status: "CLAIMED", mine: true })]}
      capacity={{ activeClaims: 1, maxActiveClaims: 6, atCapacity: false }}
      now={NOW}
      {...props}
    />,
  );
}

// SPEC CHANGE 2026-10-23: editor-side pay labels move to dollars.
it("uses today's quote only for open work and recorded pay for old claims", () => {
  const open = renderBoard({ queue: queue({ available: [job({ videoCount: 3 })] }) });
  expect(screen.getByTestId("editor-output-pay-summary").textContent).toContain("For Ripple-paid work: $10.50");
  open.unmount();

  const claimed = renderClaimedPanel({ rows: [job({ status: "CLAIMED", mine: true, videoCount: 3, recordedEditorPayCents: 900, claimedAt: at(-HOUR) })] });
  expect(screen.getByTestId("editor-output-pay-summary").textContent).toContain("3 finished videos");
  expect(screen.getByTestId("editor-output-pay-summary").textContent).toContain("$9.00 earned");
  expect(screen.getByTestId("editor-output-pay-summary").textContent).not.toContain("$10.50");
  claimed.unmount();

  const history = renderBoard({ queue: queue({ lapsed: [job({ status: "CANCELLED", mine: true, videoCount: 3, recordedEditorPayCents: 900, cancelReason: "DELIVERY_TIMEOUT" })] }) });
  expect(history.container.textContent).not.toContain("For Ripple-paid work");
  expect(history.container.textContent).not.toContain(" earned");
  history.unmount();

  const delivered = renderClaimedPanel({ rows: [job({ status: "DELIVERED", mine: true, videoCount: 3, recordedEditorPayCents: 900, hasDelivery: true })] });
  expect(delivered.container.textContent).toContain("$9.00 earned");
  expect(delivered.container.textContent).not.toContain("$10.50");
});

it("groups downloaded ingredients by finished output while preserving the legacy flat list", async () => {
  const assets = [
    { id: "a1", kind: "VIDEO", filename: "first.mp4", contentType: "video/mp4", sizeBytes: 100, url: "https://example.com/first", unavailableReason: null, outputIndex: 0 },
    { id: "a2", kind: "VIDEO", filename: "second.mp4", contentType: "video/mp4", sizeBytes: 200, url: "https://example.com/second", unavailableReason: null, outputIndex: 1 },
  ];
  const onLoadAssets = vi.fn(async () => ({ editRequestId: "j1", assets, expiresInSeconds: 300 }));
  renderClaimedPanel({ rows: [job({ status: "CLAIMED", mine: true, assetCount: 2, videoCount: 2 })], onLoadAssets });
  fireEvent.click(screen.getByText("Open job #1"));
  await screen.findByText("first.mp4");
  const downloadList = screen.getByTestId("editor-assets");
  expect(downloadList.textContent).toContain("Finished video 1");
  expect(downloadList.textContent).toContain("Finished video 2");
  expect(screen.getAllByTestId("editor-asset-row")).toHaveLength(2);
});

// ═══════════════════════════════════════════════════════════════════════════
describe("1 — a raw storage id is never shown to a human", () => {
  it("renders a thumbnail and the reference's TITLE on an open job", () => {
    renderBoard({ queue: queue({ available: [job()] }) });

    expect(screen.getByTestId("editor-job-thumb")).toBeTruthy();
    expect(screen.getByTestId("editor-request-reference").textContent).toContain(
      "Gym bag reveal, 2-second hook",
    );
  });

  it("renders a thumbnail and a title on an ACTIVE job too — the same card", () => {
    renderClaimedPanel({
      rows: [
        job({
          id: "j2",
          title: "In progress #2",
          status: "CLAIMED",
          mine: true,
          claimedAt: at(-6 * HOUR),
          deliveryDeadlineAt: at(35 * HOUR),
        }),
      ],
    });

    expect(screen.getByTestId("editor-job-thumb")).toBeTruthy();
    expect(screen.getByTestId("editor-request-reference").textContent).toContain(
      "Gym bag reveal, 2-second hook",
    );
  });

  it("the id appears NOWHERE in the board's rendered text, on any card state", () => {
    const { container } = renderBoard({
      queue: queue({
        available: [job()],
        delivered: [
          job({ id: "j3", status: "DELIVERED", mine: true, hasDelivery: true }),
        ],
        lapsed: [
          job({ id: "j4", status: "CANCELLED", cancelReason: "CLAIM_TIMEOUT" }),
        ],
      }),
    });

    expect(container.textContent).not.toContain(RAW_ID);
    // Nor smuggled into an attribute a screen reader would read out.
    expect(container.innerHTML).not.toContain(`>${RAW_ID}<`);
    expect(
      container.querySelector(`[aria-label*="${RAW_ID}"]`),
    ).toBeNull();
  });

  it("degrades to an honest title when the creator's snapshot is missing", () => {
    // No snapshot and no type: batch-edit-assign writes a bare URL here. The
    // card must still not print an id — and must not invent a title either.
    const view = readReference(
      job({
        referenceVideoId: "https://www.instagram.com/reel/C8xQwErtYuI/",
        referenceVideoType: null,
        referenceVideoSnapshot: null,
      }),
    );
    expect(view.title).toBe("Reference video");
    expect(view.playable).toBe(false);
    expect(view.externalHref).toBe("https://www.instagram.com/reel/C8xQwErtYuI/");

    // And a NON-url id yields no href at all rather than a broken link.
    expect(
      readReference(
        job({ referenceVideoType: null, referenceVideoSnapshot: null }),
      ).externalHref,
    ).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("2 — opening a card opens the slide-out, with the JOB in it", () => {
  /**
   * ⚠️ CONTRACT (2) WAS INVERTED ON PURPOSE, 2026-08-27. It used to read
   * "opening a card opens the slide-out with the reference video present".
   * Owner, verbatim: *"on the slideout move some of the stuff at the bottom to
   * the area that was cleared out, remove all refernce post videos, it doesnt
   * matter"*. So the shared body is now ABSENT here — and the paired
   * assertion, that it is still whole for a CREATOR, is the test directly
   * below. Both halves, or this is just a deletion nobody is guarding.
   *
   * ⚠️ AMENDED, and the amendment is the whole point of this test now. Owner,
   * later the same day: *"it should still show the refernce video preview
   * though just not the info"*. Removing the shared body had taken the PLAYER
   * out along with the text they were objecting to, and an editor has to be
   * able to watch what they are cutting against.
   *
   * So the rule this file pins is a PAIR, not an absence: the bare
   * `inline-video-player` IS mounted, and the shared `video-detail-body` — the
   * thing that drags POST DETAILS, the duplicated caption and hashtags, "Open
   * the original" and the insights columns along with it — is NOT. Asserting
   * only one half would let the next refactor satisfy the letter of this test
   * by restoring the whole body again.
   */
  it("mounts the bare player but NOT the shared inspiration body", () => {
    renderBoard({
      queue: queue({ available: [job({ caption: JOB_CAPTION })] }),
    });
    expect(screen.queryByTestId("editor-job-slideout")).toBeNull();

    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    const slideout = screen.getByTestId("editor-job-slideout");
    expect(slideout).toBeTruthy();
    // THE PAIR. The player is here...
    // Prefix match, not `getByTestId("inline-video-player")`: the player mounts
    // in its `probing` state and only becomes the bare `inline-video-player`
    // once the media probe resolves, so the exact id is not there on the first
    // synchronous render. What this asserts is that a player MOUNTED at all,
    // which is the thing the owner asked for and the thing a regression would
    // remove.
    expect(
      slideout.querySelector('[data-testid^="inline-video-player"]'),
    ).toBeTruthy();
    // ...and the shared body that would drag the info back with it is not.
    expect(screen.queryByTestId("video-detail-body")).toBeNull();
    expect(screen.queryByTestId("insights-section-post-details")).toBeNull();
    expect(screen.queryByTestId("insights-section-performance")).toBeNull();
    // "Open the original" belonged to the reference block's subtitle.
    expect(slideout.textContent ?? "").not.toMatch(/open the original/i);
    // The brief the editor DOES need is untouched — it comes off the job
    // payload, never off the insights response.
    expect(screen.getByTestId("editor-job-caption").textContent).toContain(
      JOB_CAPTION,
    );
  });

  it("the SHARED body is untouched for a creator consumer — video, POST DETAILS and the numbers all still render", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/insights")
          ? new Response(JSON.stringify(CREATOR_INSIGHTS), { status: 200 })
          : new Response("{}", { status: 500 }),
      ),
    );

    render(
      <VideoDetailBody
        id="vid_1"
        source="TREND_VIDEO"
        platform="INSTAGRAM"
        posterUrl={null}
        title="Reference"
      />,
    );

    expect(screen.getByTestId("video-detail-body")).toBeTruthy();
    const details = await screen.findByTestId("insights-section-post-details");
    expect(details.textContent).toContain("@nova");
    // The half the editor opted out of, before it was removed outright.
    expect(screen.getByTestId("insights-section-performance")).toBeTruthy();
  });

  it("the WHOLE CARD is the target, on both card states", () => {
    // Owner: *"when I click on these cards in the marketplace it should open up
    // the slideout"* — the card, not a thumbnail or a chevron.
    const { unmount } = renderBoard({ queue: queue({ available: [job()] }) });
    fireEvent.click(screen.getByTestId("editor-pool-row"));
    expect(screen.getByTestId("editor-job-slideout")).toBeTruthy();
    unmount();

    renderClaimedPanel();
    fireEvent.click(screen.getByTestId("editor-claimed-row"));
    expect(screen.getByTestId("editor-job-slideout")).toBeTruthy();
  });

  it("⚠️ CLAIMING DOES NOT ALSO OPEN THE PANEL", async () => {
    // A claim button inside a clickable card fires both handlers unless it
    // stops propagation — one press, two outcomes, one of them unasked for.
    const onClaim = vi.fn(async () => ({ ok: true, status: 200 }));
    renderBoard({ queue: queue({ available: [job()] }), onClaim });

    fireEvent.click(screen.getByTestId("editor-claim-button"));

    await waitFor(() => expect(onClaim).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("editor-job-slideout")).toBeNull();
  });

  it("the reference TITLE also opens it, and Escape closes it", () => {
    renderBoard({ queue: queue({ available: [job()] }) });

    fireEvent.click(screen.getByTestId("editor-request-reference"));
    expect(screen.getByTestId("editor-job-slideout")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("editor-job-slideout")).toBeNull();
  });

  it("a link-only reference renders NO fallback block either — the whole reference half is gone, playable or not", () => {
    // This used to assert the `editor-reference-unplayable` degradation card.
    // That card existed only to explain why the VIDEO would not play; with no
    // video offered at all there is nothing to explain, so it goes with it.
    renderBoard({
      queue: queue({
        available: [
          job({
            referenceVideoId: "https://www.instagram.com/reel/C8xQwErtYuI/",
            referenceVideoType: null,
            referenceVideoSnapshot: null,
          }),
        ],
      }),
    });

    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    expect(screen.queryByTestId("video-detail-body")).toBeNull();
    expect(screen.queryByTestId("editor-reference-unplayable")).toBeNull();
    const slideout = screen.getByTestId("editor-job-slideout");
    expect(slideout.textContent ?? "").not.toMatch(/no video on ripple/i);
    // The raw permalink must not leak into the panel now that the honest
    // "open the original" affordance that carried it is gone.
    expect(
      slideout.querySelector('a[href*="instagram.com/reel"]'),
    ).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("3 — only the claiming editor is offered the upload", () => {
  it("is ABSENT on an unclaimed job", () => {
    renderBoard({
      queue: queue({ available: [job()] }),
      onDeliver: vi.fn(),
    });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    expect(screen.getByTestId("editor-job-slideout")).toBeTruthy();
    expect(screen.queryByTestId("editor-deliver-form")).toBeNull();
    expect(screen.queryByTestId("editor-deliver-file")).toBeNull();
  });

  it("is ABSENT on a job claimed by ANOTHER editor", () => {
    // `mine: false` on a CLAIMED row. The status alone is not the gate — a row
    // claimed by someone else is CLAIMED too.
    renderClaimedPanel({
      rows: [job({ status: "CLAIMED", mine: false, claimedAt: at(-HOUR) })],
      onDeliver: vi.fn(),
    });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    expect(screen.getByTestId("editor-job-slideout")).toBeTruthy();
    expect(screen.queryByTestId("editor-deliver-form")).toBeNull();
  });

  it("is ABSENT once the job is DELIVERED — `mine` alone is not the gate", () => {
    // A delivered row is `mine` too. Both halves of `mine && CLAIMED` are load
    // bearing, and this is the half a `mine`-only check would get wrong.
    renderClaimedPanel({
      rows: [job({ status: "DELIVERED", mine: true, hasDelivery: true })],
      onDeliver: vi.fn(),
    });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    expect(screen.getByTestId("editor-job-slideout")).toBeTruthy();
    expect(screen.queryByTestId("editor-deliver-form")).toBeNull();
  });

  it("is PRESENT on the editor's own claimed job, and uploads through the one path", async () => {
    const onDeliver = vi.fn(
      async (
        _id: string,
        _files: Array<File | null>,
        _note: string | null,
        _options?: DeliverOptions,
      ) => ({ ok: true, status: 200 }),
    );
    renderClaimedPanel({
      rows: [
        job({
          status: "CLAIMED",
          mine: true,
          claimedAt: at(-6 * HOUR),
          deliveryDeadlineAt: at(35 * HOUR),
        }),
      ],
      onDeliver,
    });
    fireEvent.click(screen.getByTestId("editor-open-deliver"));

    // A real drop target, not the browser's default "Choose File | no file
    // selected" — that native control was the owner's complaint.
    expect(screen.getByTestId("editor-deliver-dropzone")).toBeTruthy();

    const file = new File(["cut"], "final.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByTestId("editor-deliver-file"), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByTestId("editor-deliver-button"));

    await waitFor(() => expect(onDeliver).toHaveBeenCalledTimes(1));
    // The 4th argument is the progress + cancel handle. Its presence is what
    // proves the PUT is observable at all — a bare `fetch` cannot report
    // request-body progress in any shipping browser.
    const options = onDeliver.mock.calls[0][3];
    expect(typeof options?.onProgress).toBe("function");
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a non-video drop instead of starting a doomed transfer", () => {
    renderClaimedPanel({ onDeliver: vi.fn() });
    fireEvent.click(screen.getByTestId("editor-open-deliver"));

    fireEvent.drop(screen.getByTestId("editor-deliver-dropzone"), {
      dataTransfer: {
        files: [new File(["x"], "project.zip", { type: "application/zip" })],
      },
    });

    expect(
      (screen.getByTestId("editor-deliver-button") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId("editor-deliver-dropzone").textContent).not.toContain(
      "project.zip",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("4 — an editor at the six-job cap is told, not merely refused", () => {
  it("disables the slide-out's claim and states the reason", () => {
    renderBoard({
      queue: queue({
        available: [job()],
        capacity: { activeClaims: 6, maxActiveClaims: 6, atCapacity: true },
      }),
      onClaim: vi.fn(),
    });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    const button = screen.getByTestId(
      "editor-slideout-claim-button",
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("data-disabled-reason")).toBe("AT_CAPACITY");
    // A limit you only discover by being refused reads as a bug — the reason
    // is on screen next to the disabled control, not only in a title attribute.
    expect(screen.getAllByTestId("editor-claim-capped")[0].textContent).toMatch(
      /deliver one to claim this/i,
    );
  });

  it("leaves it live when there is headroom", () => {
    renderBoard({ queue: queue({ available: [job()] }), onClaim: vi.fn() });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    expect(
      (screen.getByTestId("editor-slideout-claim-button") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("5 — losing the race is a normal outcome, not a failure", () => {
  it("renders neutrally in the slide-out, with the failure channel empty", async () => {
    const onClaim = vi.fn(async () => ({ ok: false, status: 409 }));
    renderBoard({ queue: queue({ available: [job()] }), onClaim });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    fireEvent.click(screen.getByTestId("editor-slideout-claim-button"));

    await waitFor(() =>
      expect(screen.getAllByTestId("editor-claim-lost").length).toBeGreaterThan(0),
    );
    expect(screen.getAllByTestId("editor-claim-lost")[0].textContent).toMatch(
      /another editor claimed this one first/i,
    );
    // THE contract: no error styling, and nothing in the failure channel.
    expect(screen.queryByTestId("editor-row-error")).toBeNull();
    expect(
      screen.getAllByTestId("editor-claim-lost")[0].className,
    ).not.toContain("color-danger");
  });

  it("a genuine failure still reaches the failure channel", async () => {
    const onClaim = vi.fn(async () => ({
      ok: false,
      status: 500,
      error: "Something went wrong.",
    }));
    renderBoard({ queue: queue({ available: [job()] }), onClaim });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    fireEvent.click(screen.getByTestId("editor-slideout-claim-button"));

    await waitFor(() =>
      expect(screen.getAllByTestId("editor-row-error").length).toBeGreaterThan(0),
    );
    expect(screen.queryByTestId("editor-claim-lost")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE DEADLINE ESCALATES. Owner: a job with 23h left and one with 40m left
 * *"currently look identical"* — they did, because there was one 4-hour
 * threshold and it only changed a colour.
 */
describe("the deadline reads as time pressure", () => {
  it("bands by how much time is actually left", () => {
    // The old single `normal` band SPLIT into `unknown` + `ok` when the
    // countdown gained its green/amber/red ladder (components/editor/
    // JobCountdown.tsx). NO THRESHOLD MOVED — the <=1h and <4h boundaries below
    // are the same instants they always were; only the healthy band's NAME
    // changed, and "no clock at all" stopped sharing it.
    expect(urgencyOf(23 * HOUR)).toBe("ok");
    expect(urgencyOf(3 * HOUR)).toBe("warn");
    expect(urgencyOf(40 * 60 * 1000)).toBe("danger");
    expect(urgencyOf(-HOUR)).toBe("danger");
    // ⚠️ AN ABSENT CLOCK IS NEVER GREEN. "Claim window unknown" is not "plenty
    // of time", and painting it in the healthy colour is a claim we cannot
    // support. This is the whole reason the band had to split rather than
    // simply gain a colour, so it is asserted both ways.
    expect(urgencyOf(null)).toBe("unknown");
    expect(urgencyOf(null)).not.toBe("ok");
  });

  it("a 40-minute job and a 23-hour job do NOT render identically", () => {
    renderBoard({
      queue: queue({
        available: [
          job({ id: "calm", claimDeadlineAt: at(23 * HOUR) }),
          job({ id: "urgent", claimDeadlineAt: at(40 * 60 * 1000) }),
        ],
      }),
    });

    const [calm, urgent] = screen.getAllByTestId("editor-claim-deadline");
    expect(calm.getAttribute("data-urgency")).toBe("ok");
    expect(urgent.getAttribute("data-urgency")).toBe("danger");
    // Not a colour swap alone — a colour-only alarm is invisible to a
    // colour-blind editor. The escalation is carried by the FILL and the icon
    // swap (Clock -> AlertTriangle), which is why the two class strings differ.
    expect(calm.className).not.toBe(urgent.className);
    // ⚠️ BUT NOT BY SIZE. Owner: the countdown was *"too small"*. The healthy
    // state used to render at `text-micro` muted grey — the smallest type on
    // the card — and only the urgent one was stepped up. Both bands now sit at
    // `text-body-sm font-semibold`, so the calm state can never shrink back to
    // the size that produced the report.
    expect(calm.className).toContain("font-semibold");
    expect(urgent.className).toContain("font-semibold");
    expect(calm.className).toContain("text-body-sm");
    expect(urgent.className).toContain("text-body-sm");
    expect(calm.className).not.toContain("text-micro");
  });

  it("uses the SAME countdown on an active job's delivery clock", () => {
    renderClaimedPanel({
      rows: [
        job({
          status: "CLAIMED",
          mine: true,
          deliveryDeadlineAt: at(40 * 60 * 1000),
        }),
      ],
    });

    expect(
      screen.getByTestId("editor-delivery-deadline").getAttribute("data-urgency"),
    ).toBe("danger");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * 6 — THE WHOLE REFERENCE HALF IS GONE, AND SO IS ITS ROUND TRIP.
 *
 * This block used to assert that only the PERFORMANCE numbers were hidden
 * (owner: *"why si the reference video performance here, it doesnt matter for
 * the editor"*), while the caption, hashtags, handle and date stayed because
 * they "ARE the brief". The owner then cut the rest of it too, verbatim: *"on
 * the slideout move some of the stuff at the bottom to the area that was
 * cleared out, remove all refernce post videos, it doesnt matter"*.
 *
 * So the assertion moves from "hides two sections" to "never asks". The
 * caption survives because it was never the insights payload's to give: it is
 * `request.caption`, off the job.
 *
 * ⚠️ THE PAIRED HALF — that a CREATOR consumer still gets the player, POST
 * DETAILS and the performance numbers — is asserted in block 2 above and in
 * components/inspiration/__tests__/VideoInsightsPanel.test.tsx. Without it
 * this file only proves something was deleted.
 */
describe("6 — the editor slide-out never fetches video insights at all", () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes("/insights")
      ? new Response(JSON.stringify(CREATOR_INSIGHTS), { status: 200 })
      : new Response("{}", { status: 500 }),
  );

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("issues no /insights request when a job opens, so there is no error surface either", async () => {
    renderBoard({ queue: queue({ available: [job()] }) });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    await waitFor(() =>
      expect(screen.getByTestId("editor-job-slideout")).toBeTruthy(),
    );

    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes("/insights")),
    ).toHaveLength(0);
    expect(
      screen.queryByTestId("insights-section-post-details"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-section-performance"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("insights-section-why-trending"),
    ).not.toBeInTheDocument();
  });

  it("shows no reference figure, hashtag or handle anywhere in the panel — even with a 200 waiting to be asked for", async () => {
    renderBoard({
      queue: queue({ available: [job({ caption: JOB_CAPTION })] }),
    });
    fireEvent.click(screen.getByTestId("editor-job-thumb"));

    const text = (await screen.findByTestId("editor-job-slideout")).textContent ?? "";
    expect(text).not.toMatch(/engagement rate/i);
    expect(text).not.toMatch(/Ranks #74 of 89/);
    expect(text).not.toMatch(/velocity/i);
    expect(text).not.toContain("250K");
    expect(text).not.toContain("12K");
    expect(text).not.toContain("#fyp");
    expect(text).not.toContain("@nova");
    // The creator's OWN caption, off the job payload, is what remains.
    expect(text).toContain(JOB_CAPTION);
  });
});


describe("dynamic creator notes", () => {
  it("translates a non-English brief into the selected English UI while retaining its original", async () => {
    const original = "  शुरुआत तेज़ रखें।\n00:04  ";
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/api/editor/note-translation")) return Response.json({ original, translatedText: "  Keep the opening quick.\n00:04  ", sourceLanguage: "hi", targetLocale: "en" });
      return new Response("{}", { status: 500 });
    }));
    renderBoard({ queue: queue({ available: [job({ notes: original })] }) });
    expect(await screen.findByText(/Keep the opening quick/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /View original/i }));
    expect(screen.getByTestId("editor-pool-notes").textContent).toContain(original);
  });
});
