"use client";

import { EditingJobsList } from "@/components/editing/EditingJobsList";
import { EditorClaimedJobsPanel } from "@/components/editor/EditorMarketplaceBoard";
import {
  CLAIMED_ONLY_QUEUE,
  MY_CLAIMED,
  NOW,
  POPULATED_QUEUE,
} from "@/e2e/visual/fixtures/editor-marketplace";
import type { EditingJobRow } from "@/lib/editing/jobs-list";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** Money-free fixture so a card click can open the shared SlideoutPanel. */
function detailFor(id: string, headline: string) {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "EDITING",
    description: headline,
    script: `Script notes for ${headline}.`,
    scheduledAt: "2026-09-01T10:00:00.000Z",
    campaignId: null,
    sortOrder: null,
    editorState: "NOT_STARTED" as const,
    video: null,
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
  };
}

/**
 * One fixture set, drawn TWICE with the viewer flipped. That is the point of
 * the page: the same nine jobs must re-order, re-badge and re-tint themselves
 * for the other side of the handshake, and any divergence is visible side by
 * side rather than across two screenshots taken an hour apart.
 */
const ROWS: EditingJobRow[] = [
  {
    id: "1",
    state: "DELIVERED",
    counterpartName: "Northwind Coffee",
    counterpartImage: null,
    headline: "Morning pour over, tight cuts on the grind shot",
    clipCount: 6,
    refCount: 2,
    submittedAt: ago(4 * DAY),
    editStartedAt: ago(3 * DAY),
    editorDeliveredAt: ago(3 * DAY + 9 * HOUR),
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: false,
    href: "#",
    detail: detailFor("1", "Morning pour over, tight cuts on the grind shot"),
  },
  {
    id: "2",
    state: "AWAITING_EDITOR",
    counterpartName: "Halcyon Skincare",
    counterpartImage: null,
    headline: "Three shade test, keep the unboxing at the top",
    clipCount: 4,
    refCount: 1,
    submittedAt: ago(2 * DAY),
    editStartedAt: null,
    editorDeliveredAt: null,
    editClaimDueAt: ago(DAY + 5 * HOUR),
    editDeliveryDueAt: null,
    paused: false,
    href: "#",
  },
  {
    id: "3",
    state: "EDITOR_WORKING",
    counterpartName: "Field & Fern",
    counterpartImage: null,
    headline: "Trail set up, needs the drone shot cut in around eight seconds",
    clipCount: 11,
    refCount: 3,
    submittedAt: ago(2 * DAY),
    editStartedAt: ago(DAY + 12 * HOUR),
    editorDeliveredAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: true,
    href: "#",
  },
  {
    id: "4",
    state: "EDITOR_WORKING",
    counterpartName: "Kestrel Audio",
    counterpartImage: null,
    headline: "Studio walkthrough",
    clipCount: 8,
    refCount: 0,
    submittedAt: ago(3 * DAY),
    editStartedAt: ago(2 * DAY),
    editorDeliveredAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: ago(7 * HOUR),
    paused: false,
    href: "#",
  },
  {
    id: "5",
    state: "REVISING",
    counterpartName: "Marlow Denim",
    counterpartImage: null,
    headline: "Second pass, the fit shots run long",
    clipCount: 5,
    refCount: 4,
    submittedAt: ago(6 * DAY),
    editStartedAt: ago(6 * HOUR),
    editorDeliveredAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: false,
    href: "#",
  },
  {
    id: "6",
    state: "READY_TO_SEND",
    counterpartName: "Otto Pet Co",
    counterpartImage: null,
    headline: "Puppy first walk, clips are in but nothing has gone out",
    clipCount: 3,
    refCount: 1,
    submittedAt: ago(HOUR),
    editStartedAt: null,
    editorDeliveredAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: false,
    href: "#",
  },
  {
    id: "7",
    state: "IN_USE",
    counterpartName: "Bright Lane Fitness",
    counterpartImage: null,
    headline: "Five minute warm up",
    clipCount: 9,
    refCount: 2,
    submittedAt: ago(12 * DAY),
    editStartedAt: ago(11 * DAY),
    editorDeliveredAt: ago(10 * DAY),
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: false,
    href: "#",
  },
  {
    id: "8",
    state: "EDITOR_FINISHED",
    counterpartName: "Sable Home",
    counterpartImage: null,
    headline: "Shelf styling, published back in June",
    clipCount: 7,
    refCount: 5,
    submittedAt: ago(40 * DAY),
    editStartedAt: ago(39 * DAY),
    editorDeliveredAt: ago(38 * DAY),
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: false,
    href: "#",
  },
  {
    id: "9",
    state: "AWAITING_EDITOR",
    counterpartName: null,
    counterpartImage: null,
    headline: "A draft with no campaign on it yet",
    clipCount: 1,
    refCount: 0,
    submittedAt: ago(3 * HOUR),
    editStartedAt: null,
    editorDeliveredAt: null,
    editClaimDueAt: null,
    editDeliveryDueAt: null,
    paused: false,
    href: "#",
  },
];

/**
 * ═══ THE 40-JOB QUEUE ══════════════════════════════════════════════════════
 * Owner, 2026-08-27: *"im just imaginging more and more jobs it'll just be a
 * bigg que stacked on top of eachother"*. Nine rows cannot show whether a
 * redesign survives a real backlog, so this generates one — with the deadlines
 * staggered across every band of `components/editor/JobCountdown` (green above
 * 4h, amber 1–4h, red at or under 1h, and rows with no clock at all) so the
 * colour-coded countdown is looked at rather than assumed.
 *
 * ⚠️ The clocks are relative to load time and therefore NOT byte-stable across
 * captures. Deliberate: this page is for eyes, and a frozen clock would paint
 * every row the same colour.
 */
const CLIENTS = [
  "Northwind Coffee", "Halcyon Skincare", "Field & Fern", "Kestrel Audio",
  "Marlow Denim", "Otto Pet Co", "Bright Lane Fitness", "Sable Home",
  "Cobalt Cycles", "Juniper Bakehouse", "Meridian Optics", "Alder & Ash",
];
const HEADLINES = [
  "Morning pour over, tight cuts on the grind shot",
  "Three shade test, keep the unboxing at the top",
  "Trail set up, needs the drone shot cut in around eight seconds",
  "Studio walkthrough",
  "Second pass, the fit shots run long",
  "Shelf styling, hold the wide for a beat longer",
];
/** The deals the editor rows are for (planner colours). */
const BRANDS = [
  { name: "Higgsfield", color: "#84cc16" },
  { name: "Invo", color: "#3b82f6" },
  { name: "Orthagonal", color: "#2563eb" },
  { name: "Tab", color: "#a855f7" },
];
const IN_FLIGHT = ["AWAITING_EDITOR", "EDITOR_WORKING", "REVISING"] as const;
/** Minutes of runway, cycled: red, amber, green, none. */
const RUNWAY: Array<number | null> = [25, 45, 150, 220, 400, 1500, null, 8];

const LONG_ROWS: EditingJobRow[] = Array.from({ length: 40 }, (_, i) => {
  const state = IN_FLIGHT[i % IN_FLIGHT.length];
  const mins = RUNWAY[i % RUNWAY.length];
  const due = mins === null ? null : new Date(Date.now() + mins * 60_000).toISOString();
  const headline = HEADLINES[i % HEADLINES.length];
  return {
    id: `L${i}`,
    state,
    counterpartName: CLIENTS[i % CLIENTS.length],
    counterpartImage: null,
    brandName: BRANDS[i % BRANDS.length].name,
    brandColor: BRANDS[i % BRANDS.length].color,
    headline,
    clipCount: (i % 9) + 1,
    refCount: i % 4,
    submittedAt: ago((i % 7) * DAY + HOUR),
    editStartedAt: state === "AWAITING_EDITOR" ? null : ago(6 * HOUR),
    editorDeliveredAt: null,
    // AWAITING_EDITOR runs against the CLAIM clock; a started job against the
    // DELIVERY clock. Same split the row itself makes.
    editClaimDueAt: state === "AWAITING_EDITOR" ? due : null,
    editDeliveryDueAt: state === "AWAITING_EDITOR" ? null : due,
    paused: i % 11 === 5,
    href: "#",
    detail: detailFor(`L${i}`, headline),
  };
});

function Section({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-10">
      <h2 className="text-body-sm font-medium text-themed">{title}</h2>
      <p className="mt-1 max-w-prose text-caption text-themed-muted">{note}</p>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * ═══ THE CREATOR'S MATERIAL, IN ITS THREE HONEST STATES ════════════════════
 * `?case=assets&state=many|none|failed`, one row per load so the slideout that
 * holds the panel can be opened and captured without three overlays stacking.
 *
 * It exists because the owner judged this panel BY EYE — it used to show only
 * `THE CREATOR'S MATERIAL · 4 FILES` and a `Get files` button, and the list it
 * already knew how to draw stayed hidden until pressed. `many` is the exact
 * four-file shape from their screenshot; `failed` is the row that could not be
 * signed and must SAY so rather than offer a dead link; `none` is the empty
 * job. All three are reachable without seeding an account.
 */
const HARNESS_BUNDLE = {
  editRequestId: "r4",
  expiresInSeconds: 300,
  assets: [
    {
      id: "a1",
      kind: "VIDEO",
      filename: "grind-shot-4k.mp4",
      contentType: "video/mp4",
      sizeBytes: 812_000_000,
      url: "https://signed.example/grind-shot-4k.mp4",
      unavailableReason: null,
    },
    {
      id: "a2",
      kind: "VIDEO",
      filename: "pour-over-b-roll.mov",
      contentType: "video/quicktime",
      sizeBytes: 44_500_000,
      url: "https://signed.example/pour-over-b-roll.mov",
      unavailableReason: null,
    },
    {
      id: "a3",
      kind: "IMAGE",
      filename: "packaging-flatlay.jpg",
      contentType: "image/jpeg",
      sizeBytes: 3_200_000,
      url: "https://signed.example/packaging-flatlay.jpg",
      unavailableReason: null,
    },
    {
      id: "a4",
      kind: "AUDIO",
      filename: "whoosh-transition.wav",
      contentType: "audio/wav",
      sizeBytes: 240_000,
      url: "https://signed.example/whoosh-transition.wav",
      unavailableReason: null,
    },
  ],
} as const;

function assetsCaseFor(state: string) {
  if (state === "none") {
    return {
      row: { ...MY_CLAIMED[0]!, assetCount: 0 },
      onLoadAssets: undefined,
    };
  }
  if (state === "failed") {
    return {
      row: { ...MY_CLAIMED[0]!, assetCount: 4 },
      onLoadAssets: async () => ({
        ...HARNESS_BUNDLE,
        assets: [
          HARNESS_BUNDLE.assets[0]!,
          {
            ...HARNESS_BUNDLE.assets[1]!,
            url: null,
            unavailableReason: "SIGN_FAILED" as const,
          },
          HARNESS_BUNDLE.assets[2]!,
          {
            ...HARNESS_BUNDLE.assets[3]!,
            url: null,
            unavailableReason: "BAD_PATH" as const,
          },
        ],
      }),
    };
  }
  return {
    row: { ...MY_CLAIMED[0]!, assetCount: 4 },
    onLoadAssets: async () => HARNESS_BUNDLE,
  };
}

export function EditingJobsHarness({
  variant = "compare",
  state,
  dark = false,
}: {
  variant?: string;
  /** `?state=` — which of the asset panel's three states to draw. */
  state?: string;
  dark?: boolean;
}) {
  if (variant === "assets") {
    const { row, onLoadAssets } = assetsCaseFor(state ?? "many");
    return (
      <div className={dark ? "dark" : undefined}>
        <div className="mx-auto w-full max-w-5xl bg-[var(--background)] px-4 py-8">
          <p className="mb-4 font-mono text-micro uppercase text-themed-muted">
            DEMO DATA · case=assets · state={state ?? "many"} ·{" "}
            {dark ? "dark" : "light"}
          </p>
          <EditorClaimedJobsPanel
            rows={[row]}
            onLoadAssets={onLoadAssets as never}
            now={NOW}
          />
        </div>
      </div>
    );
  }

  if (variant === "long" || variant === "empty") {
    return (
      <div className={dark ? "dark" : undefined}>
        {/* The shell's own frame, so a capture is evidence about the real
            page width and not about a list floating in a narrow box. */}
        <div className="mx-auto w-full max-w-[1600px] bg-[var(--background)] px-4 py-8 2xl:px-20">
          <p className="font-mono text-micro uppercase text-themed-dim">
            DEMO DATA · case={variant} · {dark ? "dark" : "light"}
          </p>
          <h1 className="mt-2 text-heading-3 text-themed">
            {variant === "long" ? "Jobs — a 40-job queue" : "Jobs — nothing in flight"}
          </h1>
          <div className="mt-4">
            <EditingJobsList
              viewer="EDITOR"
              rows={variant === "long" ? LONG_ROWS : []}
              emptyTitle="No jobs yet"
              emptyBody="Client work you are assigned lands here."
              assetsEndpoint={(postId) =>
                `/api/editor/posts/${encodeURIComponent(postId)}/edit-assets`
              }
            />
          </div>

          {/* ⚠️ THE MARKETPLACE HALF, ON THE SAME FIXED CLOCK the component
              tests use (`NOW`), so a screenshot of "23h to deliver" is
              reproducible. `empty` shows the single-card queue from the owner's
              screenshot; `long` shows the panel carrying every clock state at
              once (ahead, tighter-than-SLA, passed). */}
          <div className="mt-10">
            <EditorClaimedJobsPanel
              rows={variant === "long" ? MY_CLAIMED : [CLAIMED_ONLY_QUEUE.claimed[0]]}
              capacity={POPULATED_QUEUE.capacity}
              now={NOW}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={dark ? "dark" : undefined}>
    <div className="mx-auto w-full max-w-7xl bg-[var(--background)] px-4 py-8">
      <h1 className="text-heading-3 text-themed">Editing jobs list</h1>
      <p className="mt-1.5 max-w-prose text-body-sm text-themed-muted">
        One component, both audiences, plus the three states a list spends most
        of its life in on a new account.
      </p>

      <Section
        title="Creator view"
        note="Waiting on you means the creator. The delivered cut is the row they have to act on, so it takes the amber tint and the top of the default order. Green is now only ever a settled badge, and settled rows carry no tint."
      >
        <EditingJobsList
          viewer="CREATOR"
          rows={ROWS}
          emptyTitle="Nothing is with your editor right now"
          emptyBody="Send your clips above and every job shows up here."
        />
      </Section>

      <Section
        title="Editor view"
        note="The same nine rows. Waiting on you now means the editor, so the overdue start climbs to the top and the delivered cut drops out of their pile entirely."
      >
        <EditingJobsList
          viewer="EDITOR"
          rows={ROWS}
          emptyTitle="No jobs yet"
          emptyBody="Client work you are assigned lands here."
        />
      </Section>

      <Section title="Loading" note="Before the first fetch answers.">
        <EditingJobsList
          viewer="EDITOR"
          rows={[]}
          loading
          emptyTitle=""
          emptyBody=""
        />
      </Section>

      <Section title="Empty" note="A real answer with nothing in it.">
        <EditingJobsList
          viewer="EDITOR"
          rows={[]}
          emptyTitle="No jobs yet"
          emptyBody="Client work you are assigned lands here."
        />
      </Section>

      <Section title="Error" note="The fetch failed and the retry is offered.">
        <EditingJobsList
          viewer="EDITOR"
          rows={[]}
          error="The server answered 500."
          onRetry={() => {}}
          emptyTitle=""
          emptyBody=""
        />
      </Section>
    </div>
    </div>
  );
}
