/**
 * Fixture probe answers for the InlineVideoPlayer harness surface — one per
 * shell the component can render without real video bytes. Plain data; nothing
 * here queries anything.
 */
import type { HarnessPlayerCase } from "@/e2e/visual/harness-components/InlineVideoPlayerStates";

export const HARNESS_PLAYER_CASES: readonly HarnessPlayerCase[] = [
  {
    id: "preparing-tiktok",
    label: "preparing (TikTok mirror in progress)",
    platform: "TIKTOK",
    postUrl: "https://www.tiktok.com/@creator/video/123456",
    probe: { state: "preparing", reason: "tiktok-mirror-pending" },
  },
  {
    id: "preparing-generic",
    label: "preparing (generic reason)",
    platform: "INSTAGRAM",
    probe: { state: "preparing", reason: "something-else" },
  },
  {
    id: "failed-tiktok",
    label: "unavailable — mirror failed (Retry + fallback)",
    platform: "TIKTOK",
    postUrl: "https://www.tiktok.com/@creator/video/123456",
    probe: { state: "unavailable", reason: "tiktok-mirror-failed" },
  },
  {
    id: "unsupported-youtube",
    label: "unsupported — no Retry offered",
    platform: "YOUTUBE",
    postUrl: "https://www.youtube.com/watch?v=abc",
    probe: { state: "unsupported", reason: "no-playable-media-for-YOUTUBE" },
  },
];
