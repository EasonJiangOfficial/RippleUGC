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
// ⛳ The caption step title changed 2026-08-27 (owner: *"What does the psot
// say? doesnt amek sense it should say 'choose a caption and hashtags'"*).
// These cases navigate BY that title, so they follow it; what each one
// asserts about the step is unchanged.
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

  /**
   * ⛳ RE-EXPRESSED 2026-08-26, NOT DELETED — the guarantee is unchanged, the
   * screen that keeps it is not.
   *
   * This asserted the heading "Upload your clips", which belonged to
   * `BatchPlanPanel`. That panel was UNMOUNTED from the composer in 21ca33554
   * (*"Close out the batch composer corrections"*, 2026-08-23) and bulk was
   * rebuilt as the composer's OWN `videos` step — `stepsForPath` now heads
   * every batch with it (lib/planner/composer-steps.ts). `BatchPlanPanel` is
   * today mounted by nothing but `app/review/harness/*`.
   *
   * The user-visible guarantee this file exists to pin is "answering 'Many at
   * once' actually REACHES the bulk flow, on a screen that is not the
   * single-video one". That is still true and still worth pinning, so it is
   * pinned against the screen that now keeps it. Both halves are asserted:
   * the bulk step is reached, AND the single-video first screen is not.
   */
  it("⛳ 'Many at once' lands on the batch flow's own first step", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));

    expect(
      await screen.findByRole("heading", {
        name: /Which videos are you making\?/i,
      }),
    ).toBeInTheDocument();
    // …and NOT the single-plan flow's first screen, which is the fork itself.
    expect(screen.queryByText(/You.*ll upload the video later/i)).toBeNull();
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
  /**
   * ⛳ RE-EXPRESSED 2026-08-26 — the LANDING STEP moved, the guarantee did not.
   *
   * This asserted "Add your video" (the `video` step). `reference` was added to
   * `POST_TAIL` AHEAD of `video` on 2026-08-23 on the owner's ruling (*"the
   * rerfernce video attachment should be in both posting flows"* — see the
   * `POST_TAIL` note in lib/planner/composer-steps.ts). With `campaigns={[]}`
   * the `campaign` step is dropped, so Post/"Just one" now opens on
   * `reference`, exactly as the sibling Plan case above already documents.
   *
   * What this test is really for is that picking Post and answering "Just one"
   * reaches the SINGLE-video flow rather than the bulk one, so that is what it
   * asserts: the single flow's first step is shown and the batch list step is
   * not. `video` is still pinned — as a step this flow carries, one Continue
   * on — so the guarantee "the finished-file step is still on the Post walk"
   * is not lost.
   */
  it("⛳ the Post path now asks too, and 'Just one' still reaches the single-post flow", async () => {
    const user = userEvent.setup();
    renderComposer();
    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    expect(
      await screen.findByRole("heading", { name: /How many are you posting\?/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Just one/i }));

    // 0 campaigns ⇒ the campaign step is dropped, and `reference` heads
    // POST_TAIL, so Post opens there — not on the batch list step.
    expect(
      await screen.findByRole("heading", { name: /Start from a reference/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /Which videos are you making\?/i }),
    ).toBeNull();

    // ⛳ AND THE FINISHED-VIDEO STEP IS STILL ON THIS WALK — the half of the
    // original assertion that is still true, kept, one step later.
    await user.click(screen.getByRole("button", { name: /^Continue$/ }));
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

  /**
   * ⛳ RE-EXPRESSED 2026-08-26 — the fork is REAL but it is no longer on the
   * landing screen, so it can no longer be pinned there.
   *
   * ═══ WHY THE OLD ASSERTION CANNOT BE KEPT AS WRITTEN ══════════════════════
   * It pinned two headings ("Upload your finished videos" / "Upload your
   * clips") and two subtitles ("each one becomes its own scheduled post" /
   * "…planner row") belonging to `BatchPostPanel` and `BatchPlanPanel`. Neither
   * panel is mounted by the composer any more (21ca33554, 2026-08-23): bulk was
   * rebuilt as the composer's own steps, and `stepsForPath` heads BOTH batch
   * paths with the SAME `videos` step — deliberately, per VideosStep's own
   * docblock: *"`stepsForPath` puts this step at the head of ANY batch, so the
   * one input here serves Plan and Post without a fork."*
   *
   * So "Plan's bulk and Post's bulk land on differently-worded screens" is a
   * guarantee that genuinely NO LONGER EXISTS, and asserting it would pin copy
   * the product deleted on purpose.
   *
   * ═══ WHAT REPLACES IT, BECAUSE THE FORK ITSELF SURVIVED ═══════════════════
   * The thing those two panels' copy was *standing in for* is the actual
   * product fork, and it moved one step downstream into the flow's SHAPE:
   * `POST_TAIL` carries `video` (the finished file) and `PLAN_TAIL` does not.
   * A Post batch is asked for finished cuts; a Plan batch never is. That is the
   * same "opposite ends of the product" fact the describe block's docblock
   * names, and it is now pinned where it lives — from BOTH sides, so folding
   * the two paths into each other still fails.
   */
  it("⛳ the batch fork survived the panel rebuild — Post's bulk asks for the finished file", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Post.*I have the video/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));

    // Both batch paths now share this first step — asserted, not assumed, so
    // that a future re-fork of the landing screen is a visible change here.
    expect(
      await screen.findByRole("heading", {
        name: /Which videos are you making\?/i,
      }),
    ).toBeInTheDocument();

    // ⛳ THE FORK: `video` is in POST_TAIL only. Two Continues (videos →
    // reference → video) reach it on the Post side.
    await user.click(screen.getByRole("button", { name: /^Continue$/ }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/ }));
    expect(
      await screen.findByRole("heading", { name: /Add each video.s file/i }),
    ).toBeInTheDocument();
  });

  it("⛳ …and Plan's bulk is never asked for one — the two forks stay distinguishable", async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole("button", { name: /Plan.*I need to plan it/i }));
    await user.click(screen.getByRole("button", { name: /Many at once/i }));

    expect(
      await screen.findByRole("heading", {
        name: /Which videos are you making\?/i,
      }),
    ).toBeInTheDocument();

    // The SAME two Continues that reach "Add each video's file" on Post land on
    // the caption step here, because PLAN_TAIL has no `video` step. (`clips` is
    // editor-only and this creator has none, so it is filtered out too.)
    await user.click(screen.getByRole("button", { name: /^Continue$/ }));
    await user.click(await screen.findByRole("button", { name: /^Continue$/ }));
    expect(
      await screen.findByRole("heading", { name: /Choose a caption and hashtags/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /Add each video.s file/i }),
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
