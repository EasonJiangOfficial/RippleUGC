"use client";

/**
 * Visual harness for the REAL `components/posts/composer/BatchPlanPanel.tsx`
 * — imported, not copied, so this can never drift from the shipped component.
 *
 * The panel drives itself off TWO transports: `GET /api/posts/batch-plan`
 * (the day-cap allowance) and the run itself (`uploadVideoFile` +
 * `POST /api/posts/batch-plan`). The allowance is a PROP on purpose, so a
 * screenshot can pin the cap warning without a session.
 *
 * The stub is installed DURING RENDER (not in an effect), for the same reason
 * `InlineVideoPlayerStates` does it: React runs a parent's render body before
 * any child's effect.
 *
 * ⚠️ NOTHING HERE UPLOADS. The `results` world replaces the panel's uploader
 * through its `runDeps` seam (the real one talks XHR to a presigned S3 URL,
 * which an in-page `fetch` stub cannot reach); the earlier worlds never press
 * the button at all.
 */
import { useState } from "react";

import { BatchPlanPanel } from "@/components/posts/composer/BatchPlanPanel";
import type { AutoEditGatePayload } from "@/components/discord/useAutoEditGate";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";
import { PREMIUM_RAIL_CREDIT_COST } from "@/lib/plan/premium-rail";

export type BatchHarnessWorld =
  /** Nothing staged — the source screen, upload selected, TOGGLE OFF. */
  | "source"
  /** ① Source with the auto-edit toggle ON: the material uploader. */
  | "materialOn"
  /** ① Source, toggle ON, material uploaded and waiting to be organised. */
  | "materialStaged"
  /** ② Organise — nothing sorted yet, no videos: the empty organiser. */
  | "organiseEmpty"
  /** ② Organise — an unassigned pile, TWO videos, and a very long filename. */
  | "organise"
  /** The Drive tab, so the peer source is visible too. */
  | "drive"
  /** The plan screen with a comfortable balance: premium mark affordable. */
  | "plan"
  /** The plan screen with a 1-post balance and a 20-row premium batch. */
  | "premiumShortfall"
  /** The plan screen where the day cap will truncate the batch. */
  | "capped"
  /** ③ Results — a MIXED batch: some planned, an upload dead, a cap deferral. */
  | "results"
  /** ② Plan — 5 clips all marked for the editors, total quoted, link still wanted. */
  | "editAssign"
  /** ② Plan — 4 clips marked on a one-edit balance (blocked, with the total). */
  | "editShortfall"
  /** ② Plan — the Discord gate is closed: the shared notice, and NO control. */
  | "discordNudge";

interface World {
  readonly label: string;
  readonly balanceCredits: number;
  readonly railAvailable: boolean;
  readonly allowance: { limit: number | null; remaining: number | null } | null;
  readonly files: number;
  readonly premium: boolean;
  readonly drive: boolean;
  /** Press "Plan N videos" too, so the results screen renders. */
  readonly run?: boolean;
  /** Editing gate. `undefined` ⇒ the panel fetches; `null` ⇒ unknown (hidden). */
  readonly editGate?: {
    planEligible: boolean;
    creditMetered: boolean;
    balanceCredits: number;
    requiredCredits: number;
    accountStatus: "ACTIVE" | "FROZEN" | null;
    trialEditsRemaining: number | null;
    /** Included edits left this month (the new gate field); `null` = no allowance. */
    monthlyEditsRemaining?: number | null;
  } | null;
  readonly autoEditGate?: AutoEditGatePayload | null;
  /**
   * ⛳ FLIP THE AUTO-EDIT TOGGLE ON SCREEN ①, then upload `materialNames` as
   * MATERIAL rather than staging them as videos. This is the 2026-08-12 fork —
   * the two branches of screen ① are different products, so each needs its own
   * screenshot.
   */
  readonly autoEdit?: boolean;
  readonly materialNames?: readonly string[];
  /** Videos to create on the organiser, then round-robin the material into. */
  readonly organiseInto?: number;
  /** Stop ON the organiser instead of continuing to the plan screen. */
  readonly stopOnOrganiser?: boolean;
  /** Leave this many files in the pile, so the half-sorted state is visible. */
  readonly leaveUnassigned?: number;
}

/** 4 credits an edit, the rate-table figure the real gate carries. */
const EDIT_CREDITS = 4;

/**
 * The material tray for every auto-edit world. Three kinds, so all three
 * glyphs render, and ONE deliberately punishing filename — 74 characters, the
 * shape a phone actually produces. Truncation is the only thing keeping the
 * per-file select on the card at 390px, so it has to be looked at.
 */
const MATERIAL = [
  "b-roll-hook.mp4",
  "kitchen-counter-wide-shot-take-4-final-FINAL-v2-with-the-good-lighting.mp4",
  "product-flatlay.jpg",
  "voiceover-take-2.mp3",
  "closing-shot.mp4",
] as const;

const DISCORD_OPEN: AutoEditGatePayload = {
  allowed: true,
  reason: "member",
  message: "You're in the Ripple Discord. Auto-editing is available.",
  joinUrl: "https://discord.gg/ripple",
  actionLabel: "Open Discord",
  userActionable: false,
};

function editingGate(balanceCredits: number, monthlyEditsRemaining: number | null = null) {
  return {
    planEligible: true,
    creditMetered: true,
    balanceCredits,
    requiredCredits: EDIT_CREDITS,
    accountStatus: "ACTIVE" as const,
    trialEditsRemaining: null,
    monthlyEditsRemaining,
  };
}

const WORLDS: Record<BatchHarnessWorld, World> = {
  source: {
    label:
      "① Source — auto-edit OFF (the default): the toggle, and the video-only staging screen",
    balanceCredits: 1000,
    railAvailable: true,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    // ⚠️ THE GATE IS SUPPLIED SO THE **OFF** STATE IS VISIBLE AT ALL. Without
    // it the panel fetches `/api/editing/requests`, gets a 401 with no session,
    // fails closed and hides the toggle — which would make this a screenshot of
    // an ineligible creator, not of the default. The off state of the control
    // that forks the whole flow is exactly what needs looking at.
    editGate: editingGate(1000),
    autoEditGate: DISCORD_OPEN,
  },
  materialOn: {
    label: "① Source — auto-edit ON: the material uploader, nothing uploaded",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    editGate: editingGate(1000),
    autoEditGate: DISCORD_OPEN,
    autoEdit: true,
  },
  materialStaged: {
    label: "① Source — auto-edit ON: five files uploaded, ready to organise",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    editGate: editingGate(1000),
    autoEditGate: DISCORD_OPEN,
    autoEdit: true,
    materialNames: MATERIAL,
  },
  organiseEmpty: {
    label: "② Organise — everything unassigned, no videos yet (the empty state)",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    editGate: editingGate(1000),
    autoEditGate: DISCORD_OPEN,
    autoEdit: true,
    materialNames: MATERIAL,
    organiseInto: 0,
    stopOnOrganiser: true,
  },
  organise: {
    // The long name is the point: it is the one input a creator supplies that
    // this layout cannot control, and a card that cannot hold it is broken at
    // 390px long before it is broken at 1440.
    label: "② Organise — an unassigned pile, TWO videos, and a 74-char filename",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    editGate: editingGate(1000),
    autoEditGate: DISCORD_OPEN,
    autoEdit: true,
    materialNames: MATERIAL,
    organiseInto: 2,
    // Two left in the pile: the half-sorted state is the one a creator is
    // actually looking at, and a screenshot of an empty pile proves nothing
    // about how a full one wraps.
    leaveUnassigned: 2,
    stopOnOrganiser: true,
  },
  drive: {
    label: "① Source — the Drive folder tab",
    balanceCredits: 1000,
    railAvailable: true,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: true,
  },
  plan: {
    label: "② Plan — 6 staged, premium affordable",
    balanceCredits: 1000,
    railAvailable: true,
    allowance: { limit: 60, remaining: 60 },
    files: 6,
    premium: true,
    drive: false,
  },
  premiumShortfall: {
    label: "② Plan — 20 premium rows on a 1-post balance (blocked, with the total)",
    balanceCredits: PREMIUM_RAIL_CREDIT_COST,
    railAvailable: true,
    allowance: { limit: 60, remaining: 60 },
    files: 20,
    premium: true,
    drive: false,
  },
  results: {
    label:
      "③ Results — 6 sent, one upload dead, one deferred by the day cap, four planned",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 40, remaining: 40 },
    files: 6,
    premium: false,
    drive: false,
    run: true,
  },
  editAssign: {
    label:
      "③ Plan — 3 organised videos going to the editors (12 credits, reference still wanted)",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    editGate: editingGate(1000),
    autoEditGate: DISCORD_OPEN,
    autoEdit: true,
    materialNames: MATERIAL,
    organiseInto: 3,
  },
  editShortfall: {
    label:
      "③ Plan — 3 videos on a ONE-edit balance (refused, with the real total)",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    editGate: editingGate(EDIT_CREDITS),
    autoEditGate: DISCORD_OPEN,
    autoEdit: true,
    materialNames: MATERIAL,
    organiseInto: 3,
  },
  discordNudge: {
    // ⛳ WAS `editGateClosed`, AND IT NO LONGER CLOSES ANYTHING. Owner,
    // 2026-08-29: *"auto editing shoudlnt need discord connection"*, superseding
    // their 2026-08-14 *"for autoediting the user must be in the discord
    // server"*. The notice stays on screen ① as an OPTIONAL nudge; the toggle
    // beside it is live, so this world exists to prove exactly that.
    label: "① Source — no Discord link: an optional nudge, toggle still live",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 60, remaining: 60 },
    files: 0,
    premium: false,
    drive: false,
    editGate: editingGate(1000),
    autoEditGate: {
      allowed: false,
      reason: "not_in_guild",
      message:
        "Optional: join the Ripple Discord with the account you connected and we'll open a private channel with the editor cutting your videos. Auto-editing works either way.",
      joinUrl: "https://discord.gg/ripple",
      actionLabel: "Join the Discord",
      userActionable: true,
    },
  },
  capped: {
    label: "② Plan — 8 staged, only 3 of today's allowance left",
    balanceCredits: 1000,
    railAvailable: false,
    allowance: { limit: 40, remaining: 3 },
    files: 8,
    premium: false,
    drive: false,
  },
};

let presignSeq = 0;

function installStubFetch(world: World) {
  presignSeq = 0;
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/posts/batch-plan") && init?.method === "POST") {
      // A MIXED answer: the batch's normal case, and the only screen where the
      // per-item report and the scoped retry can be judged at all.
      const sent = JSON.parse(String(init.body)) as { items: { ref: string }[] };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          outcomes: sent.items.map((i, ix) =>
            ix === 1
              ? {
                  ref: i.ref,
                  status: "failed",
                  phase: "plan",
                  code: "DAY_CAP_REACHED",
                  message:
                    "Daily post limit reached (40/day). This one wasn't planned. Try again tomorrow.",
                }
              : { ref: i.ref, status: "planned", postId: `post-${ix}` },
          ),
        }),
      } as unknown as Response;
    }
    // ⛳ THE INGREDIENT HANDSHAKE. Material is uploaded at STAGING time on the
    // auto-edit path, so the organiser cannot be reached at all without this —
    // and the key the panel keeps is the one this returns, which is what the
    // organiser then assigns. A stub echoing the client's filename would show
    // a screen the product cannot produce.
    if (url.includes("/api/editing/requests/upload-url")) {
      if (init?.method === "DELETE") {
        return { ok: true, status: 200, json: async () => ({ deleted: 1 }) } as unknown as Response;
      }
      const body = JSON.parse(String(init?.body)) as { filename: string };
      presignSeq += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          uploadUrl: `https://harness.invalid/put/${presignSeq}`,
          storagePath: `edit-requests/harness/key${presignSeq}/${body.filename}`,
          filename: body.filename,
          kind: body.filename.endsWith(".jpg")
            ? "IMAGE"
            : body.filename.endsWith(".mp3")
              ? "AUDIO"
              : "VIDEO",
          contentType: "video/mp4",
        }),
      } as unknown as Response;
    }
    if (url.startsWith("https://harness.invalid/put/")) {
      return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    }
    if (url.includes("/api/videos/from-drive-folder")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          files: Array.from({ length: 4 }, (_, i) => ({
            id: `driveid${i}00000000`,
            name: `ready-cut-${i + 1}.mp4`,
          })),
        }),
      } as unknown as Response;
    }
    return real(input, init);
  }) as typeof fetch;
}

/**
 * Drive the panel to the state under review by acting on it, not by reaching
 * into it: files go through the real `<input type="file">`, the tab through
 * the real tab button. Anything else would be screenshotting a state the panel
 * cannot actually be in.
 */
/** Poll for a node rather than guessing a frame count — React's commit is not
 *  on a fixed schedule and a missed step silently screenshots the wrong world. */
function whenPresent(selector: string, then: (el: HTMLElement) => void): void {
  let tries = 0;
  const tick = () => {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) {
      then(el);
      return;
    }
    if ((tries += 1) < 120) setTimeout(tick, 25);
    else fail(`whenPresent: "${selector}" never appeared`);
  };
  setTimeout(tick, 25);
}

/**
 * A seeding step that did not happen. Logged (the capture run prints console
 * errors) AND painted over the page, so the screenshot of a wrong world can
 * never pass for the world it is named after.
 */
function fail(message: string): void {
  console.error(`[batch-plan harness] ${message}`);
  const banner = document.createElement("div");
  banner.setAttribute("data-harness-error", "");
  banner.textContent = `HARNESS SEED FAILED: ${message}`;
  banner.style.cssText =
    "position:fixed;inset:0 0 auto 0;z-index:100000;padding:12px;background:#b00020;color:#fff;font:600 14px/1.4 monospace";
  document.body.prepend(banner);
}

/**
 * Click a checkbox and KEEP CLICKING UNTIL IT STICKS.
 *
 * ⚠️ NOT BELT-AND-BRACES — a plain one-shot click on this control is silently
 * lost. `whenPresent` fires as soon as the node exists, which under `next dev`
 * can be before React has finished hydrating and attached its delegated
 * listener: the DOM checkbox flips, React re-renders from its own (unchanged)
 * state, and the box comes back up empty. The screenshot then shows the OFF
 * branch of a world named "ON", which is worse than no screenshot.
 *
 * Verifying the outcome instead of the attempt is the only honest fix, and it
 * costs one poll.
 */
function clickUntilChecked(selector: string, then: () => void): void {
  let tries = 0;
  const tick = () => {
    const el = document.querySelector<HTMLInputElement>(selector);
    if (el?.checked) {
      then();
      return;
    }
    el?.click();
    if ((tries += 1) < 60) setTimeout(tick, 50);
  };
  setTimeout(tick, 50);
}

/** Drop `names` into a file input as a real `change`, the way a picker does. */
function feed(input: HTMLInputElement, names: readonly string[]) {
  const dt = new DataTransfer();
  for (const name of names) {
    const type = name.endsWith(".jpg")
      ? "image/jpeg"
      : name.endsWith(".mp3")
        ? "audio/mpeg"
        : "video/mp4";
    dt.items.add(new File([new Uint8Array([0])], name, { type }));
  }
  input.files = dt.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * Pick from the app's dropdown (owner 2026-10-29: the native `<select>`s became
 * the Radix `SelectField`) by opening the trigger and clicking the option whose
 * text is `label`. A synthetic `click()` carries no pointer type, which Radix
 * treats as touch: it opens the menu on click and selects an option on click.
 * The outcome is checked, not the attempt: a trigger click lost before
 * hydration is retried, and a missing or disabled option, or a pick that does
 * not close the menu, fails the world (see `fail`).
 */
function choose(trigger: HTMLElement, label: string, then?: () => void) {
  let tries = 0;
  const pick = () => {
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    if (options.length === 0) {
      if ((tries += 1) > 40) return fail(`choose: the menu never opened for "${label}"`);
      trigger.click();
      setTimeout(pick, 50);
      return;
    }
    const option = options.find((o) => o.textContent?.trim() === label);
    if (!option) return fail(`choose: no option "${label}"`);
    if (option.hasAttribute("data-disabled")) return fail(`choose: option "${label}" is disabled`);
    option.click();
    let waits = 0;
    const closed = () => {
      if (!document.querySelector('[role="option"]')) return then?.();
      if ((waits += 1) > 40) return fail(`choose: picking "${label}" did not take`);
      setTimeout(closed, 25);
    };
    closed();
  };
  trigger.click();
  setTimeout(pick, 50);
}

function seed(world: World) {
  if (world.drive) {
    whenPresent('[role="tab"] + [role="tab"]', (el) => el.click());
    return;
  }

  // ⛳ THE AUTO-EDIT BRANCH. Driven through the REAL toggle, the REAL material
  // input and the REAL per-file selects — the organiser's two rules are exactly
  // what a hand-fed fixture would let slip past.
  if (world.autoEdit) {
    clickUntilChecked('[data-testid="batch-auto-edit-toggle"]', () => {
      const names = world.materialNames ?? [];
      if (names.length === 0) return;
      whenPresent('[data-testid="batch-material-input"]', (el) => {
        feed(el as HTMLInputElement, names);
        if (world.organiseInto === undefined) return;
        whenPresent("[data-batch-continue]", (btn) => {
          btn.click();
          for (let i = 0; i < world.organiseInto!; i += 1) {
            whenPresent('[data-testid="batch-organise-new-video"]', (b) => b.click());
          }
          if (world.organiseInto! > 0) {
            // Round-robin the pile into the videos, one at a time — each
            // assignment re-renders the pile, so the next select has to be
            // re-found rather than captured.
            const target = names.length - (world.leaveUnassigned ?? 0);
            const assignNext = (i: number) => {
              if (i >= target) return;
              whenPresent('[data-testid^="batch-assign-"]', (trigger) => {
                choose(trigger, `Video ${(i % world.organiseInto!) + 1}`, () =>
                  assignNext(i + 1),
                );
              });
            };
            assignNext(0);
          }
          if (!world.stopOnOrganiser) {
            whenPresent("[data-batch-organised]", (b) => b.click());
          }
        });
      });
    });
    return;
  }

  if (world.files === 0) return;

  whenPresent('[data-testid="batch-file-input"]', (el) => {
    const input = el as HTMLInputElement;
    const dt = new DataTransfer();
    for (let i = 0; i < world.files; i += 1) {
      dt.items.add(
        new File([new Uint8Array([0])], `raw-clip-${i + 1}.mp4`, {
          type: "video/mp4",
        }),
      );
    }
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    whenPresent("[data-batch-continue]", (btn) => {
      btn.click();
      // The per-row editor mark used to be ticked here. It no longer exists —
      // the decision moved to the toggle on screen ①, which the `autoEdit`
      // branch above drives. The per-batch rail toggle is gone too: the
      // campaign owns the rail.
    });
    if (!world.run) return;
    whenPresent("[data-batch-run]", (btn) => btn.click());
  });
}

/**
 * A fake uploader: the SECOND file's transfer dies, everything else mints a
 * videoId. That is the batch's normal case at N>1 and the only reason the
 * results screen exists.
 */
const HARNESS_RUN_DEPS: Partial<BatchRunDeps> = {
  uploadVideo: async (file) => {
    if (file.name === "raw-clip-2.mp4") {
      throw new Error("Upload failed: connection reset");
    }
    return { videoId: `vid-${file.name}` };
  },
};

export function BatchPlanHarness({ world }: { readonly world: BatchHarnessWorld }) {
  const w = WORLDS[world];

  useState(() => {
    if (typeof window !== "undefined") {
      // ⚠️ ONCE PER PAGE LOAD. React dev DOUBLE-INVOKES a `useState`
      // initializer, and the auto-edit worlds UPLOAD from here — a second run
      // staged every file twice, so the organiser screenshot showed ten files
      // with five duplicate names. Harmless for the worlds that only click a
      // tab; not harmless for one that performs I/O.
      const marked = window as unknown as { __batchHarnessSeeded?: boolean };
      if (marked.__batchHarnessSeeded) return null;
      marked.__batchHarnessSeeded = true;
      installStubFetch(w);
      seed(w);
    }
    return null;
  });

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl">
        <h1 className="text-lg font-semibold text-themed">
          Harness: Batch plan vids
        </h1>
        <p className="mt-1 text-control text-themed-dim">{w.label}</p>
        <BatchPlanPanel
          campaigns={[
            { id: "c1", name: "Glow Skincare" },
            { id: "c2", name: "Northbound Coffee" },
          ]}
          allowance={w.allowance}
          editGate={w.editGate}
          autoEditGate={w.autoEditGate}
          runDeps={w.run ? HARNESS_RUN_DEPS : undefined}
          onBack={() => {}}
          onPlanned={() => {}}
        />
      </div>
    </div>
  );
}
