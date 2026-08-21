// @vitest-environment jsdom
/**
 * `remainingPostsToday` on the client gate (components/posts/SendClipsAccess.tsx).
 *
 * It is the ONE number a batch can be priced against on main, and it has two
 * deliberate asymmetries this file pins:
 *
 *   • `null` means UNCAPPED, and it also covers an unreadable payload — the
 *     `autoEditingEnabled` precedent, so a stale deploy that omits the key does
 *     not refuse every batch. Failing closed on the WHOLE gate is a different
 *     question, answered by `status: "loading"`.
 *   • `0` is NOT `null`. A used-up day must reach the gate as a refusal, so
 *     every path that can turn 0 into "no answer" is a real defect.
 *
 * Both fetch paths are covered because the diff touched both: the provider
 * (one request shared by N planner rows) and the standalone hook (the post
 * detail page, where no provider is mounted).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import {
  SendClipsAccessProvider,
  useSendClipsAccess,
  type SendClipsAccessState,
} from "@/components/posts/SendClipsAccess";
import { evaluateBatchHandoff } from "@/lib/planner/batch-handoff";

const fetchMock = vi.fn();

/** Renders the hook's answer for `remainingPostsToday` as readable text. */
function Probe({ brandId }: { brandId?: string | null }) {
  const state: SendClipsAccessState = useSendClipsAccess(brandId);
  return (
    <div>
      <span data-testid="status">{state.status}</span>
      <span data-testid="remaining">
        {state.remainingPostsToday === null
          ? "null"
          : String(state.remainingPostsToday)}
      </span>
    </div>
  );
}

/** One `/api/creator/editors` response body. */
function respondWith(body: unknown, ok = true) {
  fetchMock.mockResolvedValue({ ok, json: async () => body });
}

const SEND_CLIPS = { allowed: true, hasAssignedEditor: true, editorName: "Maya" };

async function remainingAfterFetch(body: unknown, ok = true): Promise<string> {
  respondWith(body, ok);
  render(<Probe />);
  await waitFor(() =>
    expect(screen.getByTestId("status")).toHaveTextContent("ready"),
  );
  return screen.getByTestId("remaining").textContent ?? "";
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the standalone hook (no provider mounted)", () => {
  it("reads the server's quote", async () => {
    expect(
      await remainingAfterFetch({ sendClips: SEND_CLIPS, remainingPostsToday: 5 }),
    ).toBe("5");
  });

  it("⛳ a used-up day arrives as 0, never as null", async () => {
    // 0 is falsy. Any `raw || null` shortcut here silently hands a creator with
    // no posts left an uncapped batch.
    expect(
      await remainingAfterFetch({ sendClips: SEND_CLIPS, remainingPostsToday: 0 }),
    ).toBe("0");
  });

  it("an uncapped plan is null", async () => {
    expect(
      await remainingAfterFetch({
        sendClips: SEND_CLIPS,
        remainingPostsToday: null,
      }),
    ).toBe("null");
  });

  it("⛳ a negative quote is floored at 0, not passed through", async () => {
    expect(
      await remainingAfterFetch({
        sendClips: SEND_CLIPS,
        remainingPostsToday: -4,
      }),
    ).toBe("0");
  });

  it("a fractional quote truncates DOWN — 2.7 posts left is 2", async () => {
    expect(
      await remainingAfterFetch({
        sendClips: SEND_CLIPS,
        remainingPostsToday: 2.7,
      }),
    ).toBe("2");
  });

  it("a non-number reads as uncapped rather than as a number-ish string", async () => {
    expect(
      await remainingAfterFetch({
        sendClips: SEND_CLIPS,
        remainingPostsToday: "3",
      }),
    ).toBe("null");
  });

  it("NaN reads as uncapped", async () => {
    expect(
      await remainingAfterFetch({
        sendClips: SEND_CLIPS,
        remainingPostsToday: Number.NaN,
      }),
    ).toBe("null");
  });

  it("Infinity reads as uncapped rather than as an enormous allowance", async () => {
    expect(
      await remainingAfterFetch({
        sendClips: SEND_CLIPS,
        remainingPostsToday: Number.POSITIVE_INFINITY,
      }),
    ).toBe("null");
  });

  it("a stale deploy that omits the key does not refuse every batch", async () => {
    expect(await remainingAfterFetch({ sendClips: SEND_CLIPS })).toBe("null");
  });

  it("a non-OK response reads as uncapped, not as a crash", async () => {
    expect(await remainingAfterFetch(null, false)).toBe("null");
  });

  it("a thrown fetch still settles the state, uncapped", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    render(<Probe />);
    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("ready"),
    );
    expect(screen.getByTestId("remaining")).toHaveTextContent("null");
  });

  it("⛳ the WHOLE gate still fails closed while the fetch is in flight", async () => {
    // Uncapped-on-unreadable is only safe because "loading" is a null gate.
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<Probe />);
    expect(screen.getByTestId("status")).toHaveTextContent("loading");
    expect(screen.getByTestId("remaining")).toHaveTextContent("null");
  });
});

describe("the provider path (one fetch shared by N planner rows)", () => {
  it("parses the quote the same way the standalone hook does", async () => {
    respondWith({ sendClips: SEND_CLIPS, remainingPostsToday: 0 });
    render(
      <SendClipsAccessProvider>
        <Probe brandId="b1" />
      </SendClipsAccessProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("ready"),
    );
    expect(screen.getByTestId("remaining")).toHaveTextContent("0");
  });

  it("floors and truncates the same way", async () => {
    respondWith({ sendClips: SEND_CLIPS, remainingPostsToday: -1 });
    render(
      <SendClipsAccessProvider>
        <Probe brandId="b1" />
      </SendClipsAccessProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("remaining")).toHaveTextContent("0"),
    );
  });

  it("a failed shared fetch reads as uncapped, and only asks once for N rows", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    render(
      <SendClipsAccessProvider>
        <Probe brandId="b1" />
        <Probe brandId="b1" />
        <Probe brandId="b1" />
      </SendClipsAccessProvider>,
    );
    await waitFor(() =>
      expect(screen.getAllByTestId("status")[0]).toHaveTextContent("ready"),
    );
    for (const node of screen.getAllByTestId("remaining")) {
      expect(node).toHaveTextContent("null");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("the client state feeds the gate without a translation layer", () => {
  it("⛳ SendClipsAccessState IS a BatchHandoffGate, and refuses the batch", async () => {
    // The number shown before the press and the number proved after it must
    // come from one function fed one shape.
    respondWith({ sendClips: SEND_CLIPS, remainingPostsToday: 2 });
    let seen: SendClipsAccessState | null = null;
    function Capture() {
      seen = useSendClipsAccess();
      return <span data-testid="status">{seen.status}</span>;
    }
    render(<Capture />);
    await waitFor(() =>
      expect(screen.getByTestId("status")).toHaveTextContent("ready"),
    );

    const state = seen as unknown as SendClipsAccessState;
    const videos = [1, 2, 3, 4, 5].map((n) => ({
      id: `v${n}`,
      materialPaths: [`p${n}`],
    }));
    const material = videos.map((v) => ({
      storagePath: v.materialPaths[0]!,
      filename: "clip.mp4",
      kind: "VIDEO" as const,
      sizeBytes: 1024,
    }));
    const offer = evaluateBatchHandoff(state, videos, material);
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
    expect(offer.offered && offer.shortfallPosts).toBe(3);
  });
});
