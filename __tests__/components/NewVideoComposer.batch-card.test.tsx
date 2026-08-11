// @vitest-environment jsdom
/**
 * The composer's fork has TWO doors, and the bulk one lives INSIDE Plan.
 *
 * ═══ THIS FILE WAS INVERTED, NOT REWRITTEN FROM SCRATCH ════════════════════
 * It used to pin a THIRD top-level card (owner, 2026-08: *"a new 'Batch plan
 * vids' card on the /posts/create Post/Plan chooser"*). The owner superseded
 * that in the same month, from a screenshot of the three-card screen:
 *
 *   *"combine batch plan vids into the plan vids flow just ask the user if
 *   theyre planning 1 vid or batching in the flow at the beggining"*
 *
 * So the third card is GONE and the question moved to the first screen inside
 * Plan. The old assertions are inverted rather than dropped — a guard that can
 * no longer fail is worse than no guard, and "no third card" is exactly as
 * worth pinning as "a third card" was.
 *
 * ⚠️ THE REGRESSION THIS FILE IS STILL REALLY ABOUT. Every composer walk test
 * and every visual capture selects its path by a card's ACCESSIBLE NAME
 * (`/Post.*I have the video/`, `/Plan.*I need to plan it/`, `/^Post/`,
 * `/^Plan/`). Those four strings are load-bearing across ~10 call sites, so
 * both screens' names are pinned here from the OTHER direction: no card on
 * either screen may answer to a selector another card already uses.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: () => null,
}));
vi.mock("@/components/ui/DateTimePicker", () => ({
  DateTimePicker: () => <div data-testid="datetime-picker" />,
}));
vi.mock("@/lib/upload/video-upload", () => ({
  uploadVideoFile: vi.fn(async () => ({ videoId: "vid-1" })),
  isUploadCancelled: () => false,
}));
vi.mock("@/components/posts/composer/use-premium-rail-gate", () => ({
  usePremiumRailGate: () => ({
    gate: null,
    loading: false,
    failed: false,
    reload: async () => {},
  }),
}));

import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })),
  );
});

function renderComposer() {
  return render(
    <NewVideoComposer campaigns={[]} onCreated={vi.fn()} onConnectAccounts={vi.fn()} />,
  );
}

describe("the top-level fork is Post or Plan, and nothing else", () => {
  it("⛳ no longer offers a third 'Batch plan vids' card", () => {
    renderComposer();
    expect(
      screen.queryByRole("button", { name: /Batch plan vids/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Post.*I have the video/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Plan.*I need to plan it/i }),
    ).toBeInTheDocument();
  });

  it("⛳ every walk-test selector still matches EXACTLY ONE card", () => {
    renderComposer();
    for (const selector of [
      /Post.*I have the video/i,
      /Plan.*I need to plan it/i,
      /^Post/,
      /^Plan/,
    ]) {
      expect(
        screen.getAllByRole("button", { name: selector }),
        `"${selector}" now matches more than one card`,
      ).toHaveLength(1);
    }
  });
});

describe("Plan asks how many BEFORE anything else", () => {
  it("shows both modes, and neither collides with a root-card selector", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    expect(
      await screen.findByRole("heading", { name: /How many are you planning\?/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Just one/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Many at once/i })).toBeInTheDocument();

    // The root cards' selectors must not match anything on THIS screen either,
    // or a walk test that lands here would click the wrong thing.
    for (const selector of [/Post.*I have the video/i, /Plan.*I need to plan it/i]) {
      expect(screen.queryAllByRole("button", { name: selector })).toHaveLength(0);
    }
  });

  it("⛳ 'Just one' lands on the single-plan flow's own first screen", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    await user.click(screen.getByRole("button", { name: /Just one/i }));

    // 0 campaigns ⇒ the campaign step is dropped, so Plan opens on `reference`.
    expect(
      await screen.findByText(/You.*ll upload the video later/i),
    ).toBeInTheDocument();
  });

  it("⛳ 'Many at once' lands on the batch panel", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));

    expect(
      await screen.findByRole("heading", { name: /Upload your clips/i }),
    ).toBeInTheDocument();
  });

  it("Back from the batch panel returns to the question, not to a dead end", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));
    await user.click(await screen.findByRole("button", { name: /^Back$/ }));

    expect(
      await screen.findByRole("heading", { name: /How many are you planning\?/i }),
    ).toBeInTheDocument();
  });

  it("Back from the question returns to the two-card chooser", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    await user.click(await screen.findByRole("button", { name: /^Back$/ }));

    expect(
      await screen.findByRole("heading", { name: /What are you making\?/i }),
    ).toBeInTheDocument();
  });

  /**
   * ⛳ INVERTED, NOT DELETED (owner, 2026-08: *"in the posting flow it should
   * also ask batch or one and creators should be able to upload multiple
   * finished videos and schedule them"*).
   *
   * This assertion used to read "the Post path is untouched and never sees the
   * question", and it was true right up until the owner asked for the same fork
   * on the Post side. What it was really guarding is that picking Post still
   * REACHES the single-post flow — so that is what it guards now, one click
   * later. Deleting it would have retired the only pin on the Post walk.
   */
  it("⛳ the Post path now asks too, and 'Just one' still reaches Add your video", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    expect(
      await screen.findByRole("heading", { name: /How many are you posting\?/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Just one/i }));
    expect(
      await screen.findByRole("heading", { name: /Add your video/i }),
    ).toBeInTheDocument();
  });
});

/**
 * ⛳ THE POST SIDE'S FORK (owner, 2026-08: *"in the posting flow it should also
 * ask batch or one and creators should be able to upload multiple finished
 * videos and schedule them"*).
 *
 * It mirrors Plan's, and the ONE thing these tests exist to stop is the two
 * being folded into each other. They are opposite ends of the product: Plan's
 * "many" mints targetless planner rows that publish nothing and cost nothing;
 * Post's "many" schedules real posts that WILL publish and WILL charge what N
 * single posts charge. Same shape, opposite consequences.
 */
describe("Post asks how many too", () => {
  it("shows both modes, and neither collides with a root-card selector", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    expect(
      await screen.findByRole("heading", { name: /How many are you posting\?/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Just one/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Many at once/i })).toBeInTheDocument();

    for (const selector of [/Post.*I have the video/i, /Plan.*I need to plan it/i]) {
      expect(screen.queryAllByRole("button", { name: selector })).toHaveLength(0);
    }
  });

  it("⛳ 'Many at once' lands on the batch POST panel, not the batch PLAN panel", async () => {
    // UPDATED 2026-08-10. The two panels used to share the heading "Where are
    // the videos?", so only the SUBTITLE distinguished them. The owner rejected
    // the shared question ("It should not be a question") and asked for copy
    // that names the material: clips on the plan side, finished videos on the
    // post side. So the HEADING now carries the distinction and the subtitle
    // reinforces it — both are asserted, because a future edit that re-merges
    // the headings would otherwise silently pass on the subtitle alone.
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));

    expect(
      await screen.findByRole("heading", { name: /Upload your finished videos/i }),
    ).toBeInTheDocument();
    // …and NOT the plan side's heading, which is the actual fork being pinned.
    expect(screen.queryByRole("heading", { name: /Upload your clips/i })).toBeNull();
    expect(
      screen.getByText(/each one becomes its own scheduled post/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/each one becomes its own planner row/i),
    ).toBeNull();
  });

  it("⛳ the two forks are distinguishable — Plan's 'many' still reaches the PLANNER panel", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));

    expect(
      await screen.findByText(/each one becomes its own planner row/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/each one becomes its own scheduled post/i),
    ).toBeNull();
  });

  it("Back from the batch post panel returns to the question", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));
    await user.click(await screen.findByRole("button", { name: /^Back$/ }));

    expect(
      await screen.findByRole("heading", { name: /How many are you posting\?/i }),
    ).toBeInTheDocument();
  });

  it("Back from the question returns to the two-card chooser", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    await user.click(await screen.findByRole("button", { name: /^Back$/ }));

    expect(
      await screen.findByRole("heading", { name: /What are you making\?/i }),
    ).toBeInTheDocument();
  });
});
