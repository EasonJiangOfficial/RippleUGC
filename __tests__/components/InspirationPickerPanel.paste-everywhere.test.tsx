// @vitest-environment jsdom
/**
 * ONE REFERENCE PICKER, AND A PASTED LINK WORKS IN IT EVERYWHERE.
 *
 * Owner, 2026-10-28: *"everywhere you're allowing the user to attach reference
 * videos, I should be able to paste in a link. Right now, I think on some pages
 * and some slideouts for attaching references, you're able to do that, but on
 * some, you aren't. … Just use one component."*
 *
 * Every attach surface opens `InspirationPickerPanel`. Its paste row sat inside
 * the grid-only branch behind `postId && !onPickOnly`, so it was missing on:
 *   - the "This UGC deal" tab, which is the DEFAULT tab whenever a deal is set
 *     (the planner slide-out on any post with a deal);
 *   - both "No UGC deal picked yet" notices;
 *   - every pick-only surface: /editing single (`postId={null}`), the /editing
 *     "Several" cards and the composer's batch rail.
 * This file pins the row on every tab and notice in both modes, that pick-only
 * makes no request (the caller replays the POST once its row exists), and that
 * attach mode still POSTs the from-url route.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/toast-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast-context")>();
  return {
    ...actual,
    useToast: () => ({
      toasts: [],
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      dismiss: vi.fn(),
    }),
    ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { render, screen, waitFor, fireEvent, act, within } from "@testing-library/react";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";

const PASTE_LABEL = "Paste a reference video link";
const TT = "https://www.tiktok.com/@x/video/1";

const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = typeof input === "string" ? input : input.toString();
  if (url.endsWith("/reference-video/from-url")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: "p1",
        referenceVideoType: "PUBLIC_CREATOR_VIDEO",
        referenceVideoId: "pcv-1",
        referenceVideoSnapshot: {
          title: "t",
          thumbnailUrl: null,
          videoUrl: null,
          postUrl: TT,
          platform: "TIKTOK",
          createdAt: "2030-06-01T00:00:00.000Z",
        },
      }),
    } as Response;
  }
  if (url.includes("/inspiration/niche-videos")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        items: [],
        nextCursor: null,
        niche: { id: "n1", name: "Fitness" },
      }),
    } as Response;
  }
  if (url.includes("/api/inspiration/videos")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ items: [], nextCursor: null }),
    } as Response;
  }
  // GET /api/campaigns/[id]/inspiration
  return {
    ok: true,
    status: 200,
    json: async () => ({ sources: [], campaignNicheId: null }),
  } as Response;
});

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function fromUrlCalls() {
  return fetchMock.mock.calls.filter(([input]) =>
    String(input).endsWith("/reference-video/from-url"),
  );
}

async function clickTab(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name }));
  });
}

/** Type a link and submit it with the row's own button. The deal tab also
 *  carries the add-account form's "Add", so the paste button READS "Add link"
 *  (visible text, not only an aria-label); `getByRole` throws if that name is
 *  not unique on the panel. */
function paste(value: string) {
  const input = screen.getByLabelText(PASTE_LABEL);
  fireEvent.change(input, { target: { value } });
  const row = input.closest("div.flex") as HTMLElement;
  const button = screen.getByRole("button", { name: "Add link" });
  expect(within(row).getByRole("button", { name: "Add link" })).toBe(button);
  expect(button.textContent?.trim()).toBe("Add link");
  expect(button.hasAttribute("aria-label")).toBe(false);
  fireEvent.click(button);
}

/** Both modes, the same mount shape the real surfaces use. */
const MODES = [
  {
    mode: "attach (planner slide-out, composer single)",
    props: { postId: "p1" as string | null, onPickOnly: undefined },
  },
  {
    mode: "pick-only (/editing single + Several, composer batch)",
    props: { postId: null as string | null, onPickOnly: vi.fn() },
  },
];

describe.each(MODES)("paste row — $mode", ({ props }) => {
  it("is on the This UGC deal (default), Niche, All and Trending tabs", async () => {
    render(
      <InspirationPickerPanel
        {...props}
        open
        onClose={() => {}}
        onPicked={() => {}}
        campaignId="c1"
      />,
    );
    // Default tab with a deal is "This UGC deal".
    expect(
      screen.getByRole("tab", { name: "This UGC deal" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getAllByLabelText(PASTE_LABEL)).toHaveLength(1);

    for (const tab of ["Niche", "All", "Trending", "This UGC deal"]) {
      await clickTab(tab);
      expect(screen.getAllByLabelText(PASTE_LABEL)).toHaveLength(1);
    }
  });

  it("is on both 'No UGC deal picked yet' notices", async () => {
    render(
      <InspirationPickerPanel
        {...props}
        open
        onClose={() => {}}
        onPicked={() => {}}
        campaignScoped
        campaignId={null}
      />,
    );
    await clickTab("This UGC deal");
    expect(screen.getByText("No UGC deal picked yet")).toBeTruthy();
    expect(screen.getAllByLabelText(PASTE_LABEL)).toHaveLength(1);

    await clickTab("Niche");
    expect(screen.getByText("No UGC deal picked yet")).toBeTruthy();
    expect(screen.getAllByLabelText(PASTE_LABEL)).toHaveLength(1);
  });

  it("is on the plain two-tab picker (no deal surface)", () => {
    render(
      <InspirationPickerPanel
        {...props}
        open
        onClose={() => {}}
        onPicked={() => {}}
      />,
    );
    expect(screen.queryByRole("tab", { name: "This UGC deal" })).toBeNull();
    expect(screen.getAllByLabelText(PASTE_LABEL)).toHaveLength(1);
  });

  it("refuses 'not-a-link' with the sentence and makes no request", async () => {
    render(
      <InspirationPickerPanel
        {...props}
        open
        onClose={() => {}}
        onPicked={() => {}}
        campaignId="c1"
      />,
    );
    paste("not-a-link");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Paste a TikTok, Instagram, or YouTube link.",
    );
    expect(fromUrlCalls()).toHaveLength(0);
    if (props.onPickOnly) expect(props.onPickOnly).not.toHaveBeenCalled();
  });
});

describe("paste row — what a submit does", () => {
  it("pick-only: hands back {kind: 'from-url'} and makes NO request", async () => {
    const onPickOnly = vi.fn();
    const onPicked = vi.fn();
    render(
      <InspirationPickerPanel
        postId={null}
        onPickOnly={onPickOnly}
        open
        onClose={() => {}}
        onPicked={onPicked}
        campaignId="c1"
      />,
    );
    const before = fetchMock.mock.calls.length;
    paste(`  ${TT}  `);
    expect(onPickOnly).toHaveBeenCalledTimes(1);
    const picked = onPickOnly.mock.calls[0][0];
    expect(picked).toMatchObject({
      kind: "from-url",
      url: TT,
      snapshot: {
        title: null,
        thumbnailUrl: null,
        videoUrl: null,
        postUrl: TT,
        platform: "TIKTOK",
      },
    });
    expect(typeof picked.snapshot.createdAt).toBe("string");
    // Not one network call of any kind from the submit.
    expect(fetchMock.mock.calls.length).toBe(before);
    expect(fromUrlCalls()).toHaveLength(0);
    expect(onPicked).not.toHaveBeenCalled();
  });

  it("attach: on the This UGC deal tab it POSTs /api/posts/p1/reference-video/from-url", async () => {
    const onPicked = vi.fn();
    render(
      <InspirationPickerPanel
        postId="p1"
        open
        onClose={() => {}}
        onPicked={onPicked}
        campaignId="c1"
      />,
    );
    paste(TT);
    await waitFor(() => expect(onPicked).toHaveBeenCalledTimes(1));
    const calls = fromUrlCalls();
    expect(calls).toHaveLength(1);
    expect(String(calls[0][0])).toBe("/api/posts/p1/reference-video/from-url");
    expect(calls[0][1]).toMatchObject({ method: "POST" });
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ url: TT });
    expect(onPicked).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "PUBLIC_CREATOR_VIDEO",
        referenceVideoId: "pcv-1",
      }),
    );
  });

  it("the old 'Or paste a link…' helper line is gone", () => {
    render(
      <InspirationPickerPanel
        postId="p1"
        open
        onClose={() => {}}
        onPicked={() => {}}
      />,
    );
    expect(screen.queryByText(/Or paste a link/i)).toBeNull();
  });
});

describe("one picker", () => {
  it("the dead ReferenceVideoCell stays deleted", () => {
    expect(
      existsSync(join(process.cwd(), "components/posts/ReferenceVideoCell.tsx")),
    ).toBe(false);
  });
});
