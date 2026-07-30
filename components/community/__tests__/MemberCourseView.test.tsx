// @vitest-environment jsdom
/**
 * MemberCourseView · multi-format lesson rendering + explicit completion
 * (owner 2026-07-24).
 *
 * MULTI-FORMAT: a lesson may carry ANY combination of video, PDF, and text.
 * The main pane (LessonPlayer) must render every present format together —
 * never a switcher — reading order video → PDF → text → resources → Finish.
 *
 * EXPLICIT COMPLETION (D2/D3): nothing auto-completes from watch progress.
 * The Finish button is gated purely on the server-computed `canFinish` from
 * the member payload / progress response — if the lesson has a video AT ALL,
 * the video gate governs regardless of what else it also contains (the
 * anti-gaming case: video+text still gates on the video). A PDF/text-only
 * lesson is finishable immediately.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { MemberCourseView, LessonFinishButton } from "@/components/community/MemberCourseView";

const searchParams: { lesson: string | null } = { lesson: null };
vi.mock("next/navigation", () => ({
  useSearchParams: () => ({ get: (k: string) => (k === "lesson" ? searchParams.lesson : null) }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  searchParams.lesson = null;
});

function lesson(over: Record<string, unknown> = {}) {
  return {
    id: "lesson-1",
    title: "Ripple Setup Guide",
    description: null,
    textContent: null,
    durationSec: null,
    resources: null,
    sortOrder: 0,
    hasVideo: false,
    hasPdf: false,
    hasText: false,
    videoUrl: null,
    pdfUrl: null,
    finished: false,
    canFinish: false,
    lastPositionSec: 0,
    maxPositionSec: 0,
    ...over,
  };
}
/** waitFor resolves as soon as the callback doesn't THROW — a null return is
 *  not an error to it, so query helpers must throw until the element exists. */
function findEl<T extends Element>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector<T>(selector);
    if (!el) throw new Error(`not yet rendered: ${selector}`);
    return el;
  });
}

function courseTree(lessons: ReturnType<typeof lesson>[]) {
  return [
    {
      id: "course-1",
      title: "Onboarding",
      summary: null,
      modules: [{ id: "mod-1", title: "Getting Started", summary: null, lessons }],
    },
  ];
}

describe("MemberCourseView — rendering all present formats together (headline requirement)", () => {
  it("renders video, PDF, and text together for a lesson with all three — not a switcher", async () => {
    const full = lesson({
      hasVideo: true,
      hasPdf: true,
      hasText: true,
      textContent: "Written body here",
      canFinish: false, // has video → D2 gates regardless of the other two
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([full]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/video.mp4", asset: "video" }),
        } as Response;
      }
      if (url.includes("/play?asset=pdf")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/doc.pdf", asset: "pdf" }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    await screen.findByText(full.title);
    const video = await findEl<HTMLVideoElement>("video");
    expect(video.src).toContain("video.mp4");
    const iframe = await findEl<HTMLIFrameElement>("iframe");
    expect(iframe.src).toContain("doc.pdf");
    expect(screen.getByText("Written body here")).toBeTruthy();
  });
});

describe("MemberCourseView — Finish gating (D2: video governs whenever present)", () => {
  it("Finish renders DISABLED (grayed out, non-clickable) while canFinish is false, and becomes ENABLED once a progress ping reports canFinish:true (video+text still gates on the video)", async () => {
    const l = lesson({
      hasVideo: true,
      hasText: true,
      textContent: "some notes",
      durationSec: 120,
      canFinish: false,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/video.mp4", asset: "video" }),
        } as Response;
      }
      if (url.includes("/progress") && method === "POST") {
        return {
          ok: true,
          json: async () => ({
            finished: false,
            lastPositionSec: 120,
            maxPositionSec: 120,
            canFinish: true,
          }),
        } as Response;
      }
      if (url.includes("/finish") && method === "POST") {
        throw new Error("Finish must never be POSTed while the button is disabled");
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    // findByText (not getByText) — the main pane only shows this message once
    // the auto-select-first-lesson effect has actually flipped `active`,
    // which happens a tick after the title first appears in the sidebar.
    expect(await screen.findByText(/Watch to the end of the video/i)).toBeTruthy();
    // ALWAYS rendered now (owner 2026-07-26) — never absent, just disabled.
    const lockedBtn = screen.getByRole("button", { name: /finish/i });
    expect(lockedBtn).toHaveAttribute("aria-disabled", "true");
    // Clicking the disabled button must not reach the network at all — the
    // /finish throw above would fail the test if it somehow did.
    fireEvent.click(lockedBtn);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/finish"))).toBe(
      false,
    );

    const video = await findEl<HTMLVideoElement>("video");
    Object.defineProperty(video, "duration", { value: 120, configurable: true });
    fireEvent.ended(video);

    await waitFor(() => {
      const btn = screen.getByRole("button", { name: /finish/i });
      expect(btn).not.toHaveAttribute("aria-disabled");
    });
  });

  it("a PDF-only lesson shows Finish immediately", async () => {
    const l = lesson({ hasPdf: true, canFinish: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
        }
        if (url.includes("/play?asset=pdf")) {
          return {
            ok: true,
            json: async () => ({ url: "https://cdn.example/doc.pdf", asset: "pdf" }),
          } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    expect(await screen.findByRole("button", { name: /finish/i })).toBeTruthy();
  });

  it("a text-only lesson shows Finish immediately", async () => {
    const l = lesson({ hasText: true, textContent: "All the words", canFinish: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    expect(await screen.findByRole("button", { name: /finish/i })).toBeTruthy();
  });

  it("handles the 409 video_not_finished race gracefully — re-disables Finish and shows an inline message", async () => {
    // Client believes canFinish is true (stale/optimistic), but the server's
    // high-water mark disagrees when Finish is actually pressed.
    const l = lesson({ hasVideo: true, canFinish: true, durationSec: 120 });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return {
          ok: true,
          json: async () => ({ url: "https://cdn.example/video.mp4", asset: "video" }),
        } as Response;
      }
      if (url.includes("/finish") && method === "POST") {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            error: "Watch to the end of the video before marking this lesson finished.",
            code: "video_not_finished",
            durationSec: 120,
            maxPositionSec: 30,
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    const finishBtn = await screen.findByRole("button", { name: /finish/i });
    fireEvent.click(finishBtn);

    await waitFor(() =>
      expect(screen.getByText(/Keep watching to the end of the video/i)).toBeTruthy(),
    );
    // Re-disabled, not removed — the button is never simply absent.
    expect(screen.getByRole("button", { name: /finish/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

describe("MemberCourseView — Finish reachability + single-submit guard (round-2 UX fixes)", () => {
  /**
   * Coordinator escalation: on an all-three-formats lesson the Finish button
   * used to sit ~1,900px below the video that unlocked it — the member
   * finishes the video and sees nothing happen. Fix: the Finish control lives
   * in a sticky footer (always reachable near the player, wherever the member
   * has scrolled) AND receives focus on the false→true `canFinish` edge, so
   * the unlock is perceptible immediately rather than a silent state flip.
   * Hard constraint: exactly ONE Finish control/handler — never a second
   * competing one that could double-submit.
   */
  it("moves focus to the single Finish button the instant canFinish flips true (perceptible unlock), and does NOT steal focus on initial mount when already finishable", async () => {
    // PDF-only lesson: canFinish is true from the very first render — no
    // "unlock" transition occurs, so focus must NOT jump to it on mount.
    const immediate = lesson({ id: "lesson-1", hasPdf: true, canFinish: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([immediate]) }) } as Response;
        }
        if (url.includes("/play?asset=pdf")) {
          return { ok: true, json: async () => ({ url: "https://cdn.example/doc.pdf", asset: "pdf" }) } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    const finishBtn = await screen.findByRole("button", { name: /finish/i });
    expect(document.activeElement).not.toBe(finishBtn);
  });

  it("focuses Finish on the false→true edge (video-end unlock)", async () => {
    const l = lesson({ hasVideo: true, hasPdf: true, hasText: true, textContent: "notes", canFinish: false, durationSec: 120 });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
      }
      if (url.includes("/play?asset=video")) {
        return { ok: true, json: async () => ({ url: "https://cdn.example/video.mp4", asset: "video" }) } as Response;
      }
      if (url.includes("/play?asset=pdf")) {
        return { ok: true, json: async () => ({ url: "https://cdn.example/doc.pdf", asset: "pdf" }) } as Response;
      }
      if (url.includes("/progress") && method === "POST") {
        return {
          ok: true,
          json: async () => ({ finished: false, lastPositionSec: 120, maxPositionSec: 120, canFinish: true }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    // Before the unlock: the (disabled) Finish button exists, but nothing has
    // programmatically focused it yet — the effect only fires on the
    // false→true edge, never on mount.
    await screen.findByText(/Watch to the end of the video/i);
    expect(screen.getByRole("button", { name: /finish/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(document.activeElement).toBe(document.body);

    const video = await findEl<HTMLVideoElement>("video");
    Object.defineProperty(video, "duration", { value: 120, configurable: true });
    fireEvent.ended(video);

    const finishBtn = await screen.findByRole("button", { name: /finish/i });
    await waitFor(() => expect(document.activeElement).toBe(finishBtn));
  });

  it("guards against double-submit — rapid repeat clicks while a Finish request is in flight send exactly ONE POST, via ONE control/handler", async () => {
    const l = lesson({ hasPdf: true, canFinish: true });
    let finishCalls = 0;
    let resolveFinish: (() => void) | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/community/member/course")) {
        return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
      }
      if (url.includes("/play?asset=pdf")) {
        return { ok: true, json: async () => ({ url: "https://cdn.example/doc.pdf", asset: "pdf" }) } as Response;
      }
      if (url.includes("/finish") && method === "POST") {
        finishCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveFinish = () =>
            resolve({
              ok: true,
              json: async () => ({ finished: true, alreadyFinished: false, completedSteps: [] }),
            } as Response);
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<MemberCourseView communityId="community-1" />);

    const btn = await screen.findByRole("button", { name: /finish/i });
    // Exactly one Finish control exists in the DOM at any time.
    expect(screen.getAllByRole("button", { name: /finish/i })).toHaveLength(1);

    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);

    expect(finishCalls).toBe(1);
    resolveFinish?.();
    await waitFor(() => expect(screen.queryByRole("button", { name: /finish/i })).toBeNull());
  });
});

describe("MemberCourseView — ?lesson= deep-link (the roadmap tab depends on this)", () => {
  it("still honors the ?lesson=<id> deep-link selection once lessons load", async () => {
    searchParams.lesson = "lesson-2";
    const a = lesson({ id: "lesson-1", title: "First", hasText: true, textContent: "aaa", canFinish: true });
    const b = lesson({ id: "lesson-2", title: "Second", hasText: true, textContent: "bbb", canFinish: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([a, b]) }) } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    await waitFor(() => expect(screen.getByText("bbb")).toBeTruthy());
  });
});

/**
 * Regression coverage for the agent-worktree fixes to the "Library resources"
 * (attached OrgResource) block — a review found that making this block stop
 * rendering entirely (or reverting to a bare LinkIcon-only link) leaves the
 * rest of the suite green, so these assertions pin the heading, the per-kind
 * label, the truncation fix (fix 1), and the unavailable signal (fix 4).
 */
describe("MemberCourseView — Library resources attachments (#1166 follow-up)", () => {
  const LONG_TITLE =
    "Q3 brand partnership onboarding checklist and creator style guide addendum " +
    "covering caption tone, hashtag policy, disclosure requirements, aspect " +
    "ratios, and the approved colour tokens for every placement we run";

  it("renders the heading + per-kind label for every attachment, truncates a long title instead of overflowing, and flags a signing failure as Unavailable", async () => {
    const l = lesson({
      hasText: true,
      textContent: "body",
      canFinish: true,
      orgResources: [
        {
          id: "r-pdf",
          kind: "PDF",
          title: "Brand guidelines v4.pdf",
          url: null,
          downloadUrl: "https://example.invalid/signed/r-pdf",
        },
        {
          id: "r-long",
          kind: "PDF",
          title: `${LONG_TITLE}.pdf`,
          url: null,
          downloadUrl: "https://example.invalid/signed/r-long",
        },
        {
          id: "r-unsigned",
          kind: "VIDEO",
          title: "Archived cut (link expired).mov",
          url: null,
          downloadUrl: null,
        },
      ],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/community/member/course")) {
          return { ok: true, json: async () => ({ courses: courseTree([l]) }) } as Response;
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(<MemberCourseView communityId="community-1" />);

    expect(await screen.findByText("Library resources")).toBeTruthy();

    // Fix 3 — a distinct kind label per row (not just a generic link icon).
    // Only the two OPENABLE rows carry a kind chip ("PDF" × 2 here) — the
    // signing-failure row's trailing chip is "Unavailable" instead (asserted
    // below), not a redundant kind label; the icon still conveys its kind.
    const kindLabels = screen.getAllByText(/^(IMAGE|PDF|VIDEO|LINK)$/);
    expect(kindLabels.length).toBe(2);

    // Fix 1 — the anchor is a `flex` box constrained to the card
    // (`min-w-0 max-w-full`), never an unconstrained `inline-flex`, and the
    // title span truncates rather than silently clipping past the viewport.
    const link = screen.getByText("Brand guidelines v4.pdf").closest("a");
    expect(link).toBeTruthy();
    expect(link?.className).not.toContain("inline-flex");
    expect(link?.className).toContain("min-w-0");
    expect(link?.className).toContain("max-w-full");
    const longTitleSpan = screen.getByText(`${LONG_TITLE}.pdf`);
    expect(longTitleSpan.className).toContain("truncate");

    // Fix 4 — a signing failure (`downloadUrl: null`) must surface an
    // explicit "Unavailable" signal, not silently degrade to plain,
    // unclickable grey text with no explanation.
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Archived cut (link expired).mov").closest("a")).toBeNull();
  });
});

describe("LessonFinishButton — always rendered, disabled-with-tooltip (owner 2026-07-26)", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders disabled (aria-disabled, NOT the native disabled attribute) when canFinish is false, and a click does NOT call onFinish", () => {
    const onFinish = vi.fn();
    render(<LessonFinishButton canFinish={false} finishing={false} onFinish={onFinish} />);

    const btn = screen.getByRole("button", { name: /finish/i });
    // aria-disabled, not native `disabled` — a natively disabled button does
    // not reliably fire hover/focus events in browsers, which would silently
    // kill the tooltip below. See the component doc comment.
    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).not.toBeDisabled();

    fireEvent.click(btn);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it("the disabled button's tooltip copy is present in the DOM, wired via aria-describedby", () => {
    render(<LessonFinishButton canFinish={false} finishing={false} onFinish={() => {}} />);

    const btn = screen.getByRole("button", { name: /finish/i });
    const describedById = btn.getAttribute("aria-describedby");
    expect(describedById).toBeTruthy();

    const tooltip = document.getElementById(describedById as string);
    expect(tooltip).toBeTruthy();
    expect(tooltip).toHaveTextContent("Complete the video entirely to mark as finished.");
  });

  it("renders enabled (no aria-disabled) when canFinish is true, and a click calls onFinish", () => {
    const onFinish = vi.fn();
    render(<LessonFinishButton canFinish={true} finishing={false} onFinish={onFinish} />);

    const btn = screen.getByRole("button", { name: /finish/i });
    expect(btn).not.toHaveAttribute("aria-disabled");
    expect(btn).not.toHaveAttribute("aria-describedby");

    fireEvent.click(btn);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });
});
