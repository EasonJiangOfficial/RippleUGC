/**
 * Fixtures for the /editor/queue visual harness.
 *
 * Every field is spelled out rather than spread from a partial, because the
 * point of this harness is a COLOUR-CONTRAST verification: the row must render
 * its rugc-code badge, its "Reference video" link, its "Footage ready" badge and
 * its revision note all at once, in one frame, so a reviewer can see each one
 * against its own background. A fixture that leaves `referenceVideo` null would
 * silently drop the exact element the capture exists to prove.
 *
 * All timestamps are FIXED instants, never `Date.now()` — a capture that moves
 * between runs produces diffs for reasons unrelated to the code.
 */
import type { EditorPoolQueue, EditorPoolRow } from "@/lib/editor/pool-queue";

/** Frozen clock for every fixture below. */
export const NOW = new Date("2026-07-31T12:00:00.000Z");

const ROW_BASE: Omit<EditorPoolRow, "id" | "scheduledPostId" | "rugcCode"> = {
  status: "OPEN",
  creator: { id: "creator-1", name: "Maya Okonkwo" },
  campaign: {
    id: "campaign-1",
    name: "Summer drop teasers",
    brandName: "Northwind",
  },
  script:
    "Hook on the unboxing, cut to the first wear at 0:04, hold the logo for a beat, then the walk-away shot.",
  caption: "new drop, same energy",
  referenceVideo: {
    title: "Reference — competitor unboxing",
    thumbnailUrl: null,
    videoUrl: "https://www.tiktok.com/@example/video/1234567890",
    platform: "TIKTOK",
  },
  revisionNote: null,
  editRevisionCount: 0,
  claimedAt: null,
  createdAt: "2026-07-30T09:15:00.000Z",
  footageReadyAt: "2026-07-31T08:40:00.000Z",
  boardHref: "/editor/creators/creator-1",
};

/**
 * The row that carries EVERY coloured affordance at once — this is the one the
 * contrast check is actually read from.
 */
export const AVAILABLE_ROW: EditorPoolRow = {
  ...ROW_BASE,
  id: "task-available-1",
  scheduledPostId: "post-1",
  rugcCode: "RUGC-4821",
};

/** A second available row with NO footage yet and no reference video. */
export const AVAILABLE_ROW_BARE: EditorPoolRow = {
  ...ROW_BASE,
  id: "task-available-2",
  scheduledPostId: "post-2",
  rugcCode: "RUGC-4822",
  creator: { id: "creator-2", name: "Devon Reyes" },
  campaign: { id: "campaign-2", name: "Always-on UGC", brandName: null },
  script: null,
  referenceVideo: null,
  footageReadyAt: null,
};

/** A claimed row mid-revision — exercises the amber revision-note panel. */
export const CLAIMED_ROW: EditorPoolRow = {
  ...ROW_BASE,
  id: "task-claimed-1",
  scheduledPostId: "post-3",
  rugcCode: "RUGC-4790",
  creator: { id: "creator-3", name: "Sam Petrov" },
  revisionNote:
    "Trim the intro to under two seconds and drop the second logo hold.",
  editRevisionCount: 2,
  claimedAt: "2026-07-31T10:05:00.000Z",
};

/** Both sections full — the state the contrast review is done against. */
export const POPULATED_QUEUE: EditorPoolQueue = {
  available: [AVAILABLE_ROW, AVAILABLE_ROW_BARE],
  claimed: [CLAIMED_ROW],
};

/** The true first-visit state for an editor with nothing to do. */
export const EMPTY_QUEUE: EditorPoolQueue = { available: [], claimed: [] };
