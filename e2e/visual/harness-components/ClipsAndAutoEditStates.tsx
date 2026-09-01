"use client";

/**
 * Visual harness for the 2026-08-18 clips / auto-editing work.
 *
 * Five owner reports, four of which are only judgeable by eye:
 *
 *   ?state=clips-vs-final    — the composer's video step, now TWO headed areas
 *                              instead of one unlabelled upload with a
 *                              hand-off button dangling under it.
 *   ?state=plan-clips-step   — the Plan path's new `clips` step.
 *   ?state=plan-batch-pool   — the SAME step, in a BATCH, for a creator whose
 *                              destination is Ripple's editor pool rather than
 *                              a named assignment. See {@link POOL_ONLY}.
 *   ?state=auto-editing-off  — the same two surfaces with the creator's own
 *                              auto-editing switch OFF: the clips area and the
 *                              clips step are both gone.
 *   ?state=settings          — the Creators tab of Settings → "What people
 *                              see" (Recorded calls now has a toggle) and the
 *                              auto-editing card itself.
 *   ?state=editor-delivery   — what the creator sees when their editor sends
 *                              the finished cut back.
 *
 * REAL components, imported not copied (fidelity level 3, e2e/visual/README).
 * `window.fetch` is stubbed for the handful of endpoints the trees touch;
 * nothing here reaches a database.
 */
import { useSearchParams } from "next/navigation";
import { ToastProvider } from "@/lib/toast-context";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { NewVideoComposer } from "@/components/posts/composer/NewVideoComposer";
import { RawClipsArea } from "@/components/posts/RawClipsArea";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { AutoEditingCard } from "@/components/settings/AutoEditingCard";
import { SidebarItemsSettingsCard } from "@/components/settings/SidebarItemsSettingsCard";
import { BRAND_CREATOR_HIDEABLE_NAV_ITEMS } from "@/lib/org/hideable-nav-items";

type StateKey =
  | "clips-vs-final"
  | "plan-clips-step"
  | "plan-batch-pool"
  | "auto-editing-off"
  | "settings"
  | "editor-delivery";

const EDITOR = {
  allowed: true,
  hasAssignedEditor: true,
  editorName: "Priya Raman",
  label: "Send clips to Priya Raman",
};

/**
 * ⛳ THE CASE NO HARNESS MODELLED, AND THE ONE THE OWNER WAS STANDING IN.
 *
 * Owner, 2026-08-27: *"on v2 though it doesnt matter if you have an assigned
 * editor vs not, you as the creator should be able to submit videos to either
 * your assigned editor or to Ripple editors"*. That ruling made `allowed` an OR
 * — an assignment OR a pool-eligible plan — and `stepsForPath` reads `allowed`,
 * so THIS creator walks the Plan flow's clips step.
 *
 * `EDITOR` above cannot show what they see, because every gate on that step
 * that names a destination reads `hasAssignedEditor`, not `allowed`. With the
 * only fixture setting both to true, the batch clips step was never once looked
 * at in the state where it has no named editor to promise.
 */
const POOL_ONLY = {
  allowed: true,
  hasAssignedEditor: false,
  editorName: null,
  label: "Send clips to Ripple editors",
  editors: [],
  defaultEditorUserId: null,
  poolEligible: true,
};

/** `safeJson` reads the body with `res.text()`, so the stub must provide it. */
function jsonResponse(body: unknown): Response {
  const text = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => text,
  } as unknown as Response;
}

function installFetchStub(autoEditing: boolean, pool = false) {
  if (typeof window === "undefined") return;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String(input);
    if (url.includes("/api/creator/editors")) {
      return jsonResponse({
        orgs: [],
        sendClips: pool ? POOL_ONLY : EDITOR,
        autoEditing: { enabled: autoEditing },
      });
    }
    // ⛳ A METERED BALANCE, so the 2026-08-27 cost notes actually render.
    // Every figure on those surfaces is READ from this payload
    // (`postCostCredits` = priceCredits("PREMIUM_POST", 1), `editCostCredits`
    // = priceCredits("EDIT", 1)), which is exactly the point: a harness that
    // stubs `{}` here renders no price and proves nothing about the copy.
    if (url.includes("/api/credits/balance")) {
      return jsonResponse({
        metered: true,
        plan: "PRO",
        balanceCredits: 38,
        monthlyAllotmentCredits: 60,
        postCostCredits: 0.5,
        editCostCredits: 4,
        accountStatus: "ACTIVE",
        currentCycleKey: "2026-08",
        lowBalance: false,
      });
    }
    if (url.includes("/api/brand/settings")) {
      return jsonResponse({
        hiddenNavItems: [],
        hiddenMemberBlocks: [],
        roadmapEnabled: true,
        todosAndWeeklyGoalsEnabled: true,
        opportunitiesEnabled: true,
      });
    }
    return jsonResponse({});
  }) as typeof window.fetch;
}

import type { ComposerCampaign } from "@/components/posts/composer/NewVideoComposer";

/**
 * THREE deals, because one deal proves nothing about the picker.
 *
 * The single flow's deal step and (since 2026-08-27) the batch flow's deal
 * dropdown both render `DealOptionRow`, whose whole job is to separate these
 * three by sight: a plain deal, a LIVE boost, and a PENDING one. The pending
 * row is the load-bearing fixture — `isPartnerRailCampaign` must mark it even
 * though `fulfilment` is still NORMAL, and a harness with no pending deal is
 * exactly how that regression ships unseen.
 */
const CAMPAIGNS: ReadonlyArray<ComposerCampaign> = [
  {
    id: "camp-1",
    name: "Summer drops",
    defaultHashtags: "#grwm #fyp",
    color: "#6366f1",
    fulfilment: "NORMAL",
    connectedAccounts: [
      {
        id: "acc-1",
        platform: "TIKTOK",
        username: "ripple.demo",
        tokenExpiresAt: null,
      },
    ],
  },
  {
    id: "camp-2",
    name: "Autumn capsule",
    defaultHashtags: "#autumn",
    color: "#0f9d58",
    // BOOSTED, so posts here are premium and are charged per platform.
    fulfilment: "BOOSTED",
    connectedAccounts: [
      {
        id: "acc-2",
        platform: "TIKTOK",
        username: "autumn.demo",
        tokenExpiresAt: null,
      },
      {
        id: "acc-3",
        platform: "INSTAGRAM",
        username: "autumn.ig",
        tokenExpiresAt: null,
      },
    ],
  },
  {
    id: "camp-3",
    name: "Winter teaser",
    color: "#d93025",
    // ⛳ WAS THE "PENDING BOOST" FIXTURE, retired 2026-08-31 with the state
    // itself (owner: *"what is pending boost ... that shoudlnt be a thing"*).
    // Kept as a plain NORMAL deal: the harness still needs a third deal with
    // no mark, which is now the only thing a NORMAL deal can look like.
    fulfilment: "NORMAL",
    connectedAccounts: [
      {
        id: "acc-4",
        platform: "YOUTUBE",
        username: "winter.demo",
        tokenExpiresAt: null,
      },
    ],
  },
];

function Sample({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-themed surface-secondary p-4">
      <p className="mb-3 text-xs font-medium uppercase tracking-wider text-themed-muted">
        {label}
      </p>
      {children}
    </section>
  );
}

export function ClipsAndAutoEditStates() {
  const params = useSearchParams();
  const key = (params.get("state") ?? "clips-vs-final") as StateKey;
  installFetchStub(key !== "auto-editing-off", key === "plan-batch-pool");

  return (
    <ToastProvider>
      <SendClipsAccessProvider>
        <main
          className="mx-auto max-w-3xl space-y-5 p-6"
          data-testid="clips-autoedit-harness"
        >
          {(key === "clips-vs-final" ||
            key === "plan-clips-step" ||
            key === "plan-batch-pool" ||
            key === "auto-editing-off") && (
            <Sample
              label={
                key === "plan-batch-pool"
                  ? "Composer — walk Plan · several · to the clips step, POOL-ONLY (no assigned editor)"
                  : key === "plan-clips-step"
                    ? "Composer — walk Plan to reach the clips step"
                    : "Composer — walk Post to reach the video step"
              }
            >
              <NewVideoComposer
                campaigns={CAMPAIGNS}
                onCreated={() => {}}
                onConnectAccounts={() => {}}
              />
            </Sample>
          )}

          {key === "settings" && (
            <>
              <Sample label='Settings → "What people see" → Creators'>
                <SidebarItemsSettingsCard
                  endpoint="/api/brand/settings"
                  items={BRAND_CREATOR_HIDEABLE_NAV_ITEMS}
                  embedded
                  matchCreatorSidebar
                />
              </Sample>
              <Sample label="Creator settings — auto editing, ON">
                <AutoEditingCard autoEditingEnabled />
              </Sample>
              <Sample label="Creator settings — auto editing, OFF">
                <AutoEditingCard autoEditingEnabled={false} />
              </Sample>
            </>
          )}

          {key === "editor-delivery" && (
            <>
              <Sample label="The editor sent the finished video back">
                <EditorDeliveryCard
                  postId="harness-post-1"
                  editedVideo={{ id: "vid-cut", filename: "summer-drop-final.mp4" }}
                  editedVideoUrl={null}
                  currentVideoId="vid-raw"
                />
              </Sample>
              <Sample label="…and once the creator pressed Use this video">
                <EditorDeliveryCard
                  postId="harness-post-2"
                  editedVideo={{ id: "vid-cut", filename: "summer-drop-final.mp4" }}
                  editedVideoUrl={null}
                  currentVideoId="vid-cut"
                />
              </Sample>
              <Sample label="Planner slide-out — the raw clips area below it">
                <RawClipsArea>
                  <SendClipsToEditorButton
                    postId="harness-post-3"
                    creativePhase="NOT_STARTED"
                    hasVideo
                    size="panel"
                  />
                </RawClipsArea>
              </Sample>
            </>
          )}
        </main>
      </SendClipsAccessProvider>
    </ToastProvider>
  );
}
